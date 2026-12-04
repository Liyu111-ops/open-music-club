import { ListeningRoomRequestError } from './room-client.ts';
import { createRoomPeer, type RoomRtcPeer } from './room-peer.ts';
import type { IncomingRoomSignal, RoomPeer, RoomSignal } from './protocol.ts';

const RETRY_MS = 8000;
const MAX_ATTEMPTS = 2;
const EARLY_ICE_LIMIT = 64;

type Options = {
  initiator: boolean;
  hostId: number;
  connectionId: string;
  createPeer(): RTCPeerConnection;
  makeId(): string;
  signal(target: string, message: RoomSignal, signal: AbortSignal): Promise<void>;
  latestFrame(): string;
  onMessage(frame: unknown): void;
  onChange(): void;
  onError(error: unknown): void;
};

export function createRoomWebRtc(options: Options) {
  const peers = new Map<string, RoomRtcPeer>();
  const attempts = new Map<string, number>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  const retired = new Set<string>();
  const earlyIce = new Map<string, RTCIceCandidateInit[]>();
  let expected = new Map<string, RoomPeer>();
  let closed = false;
  let available = true;

  function wanted(connectionId: string) {
    return !closed && expected.has(connectionId);
  }

  function remove(connectionId: string) {
    clearTimeout(retries.get(connectionId));
    retries.delete(connectionId);
    const peer = peers.get(connectionId);
    if (!peer) return;
    peers.delete(connectionId);
    if (!options.initiator) {
      retired.add(peer.negotiationId);
      if (retired.size > 8) {
        const oldest = retired.values().next().value;
        if (oldest) retired.delete(oldest);
      }
    }
    peer.close();
  }

  function retry(connectionId: string) {
    if (
      !options.initiator ||
      !available ||
      !wanted(connectionId) ||
      retries.has(connectionId) ||
      (attempts.get(connectionId) ?? 0) >= MAX_ATTEMPTS
    )
      return;
    retries.set(
      connectionId,
      setTimeout(() => {
        retries.delete(connectionId);
        if (wanted(connectionId) && !peers.has(connectionId))
          open(connectionId, options.makeId())?.start();
      }, RETRY_MS),
    );
  }

  function open(connectionId: string, negotiationId: string): RoomRtcPeer | undefined {
    if (!wanted(connectionId) || !available) return undefined;
    let rtc: RTCPeerConnection;
    try {
      rtc = options.createPeer();
    } catch {
      // 无 WebRTC 或浏览器禁用本地连接时，由 SSE 承担跟播。
      available = false;
      return undefined;
    }
    const peer = createRoomPeer({
      rtc,
      initiator: options.initiator,
      negotiationId,
      signal: (message, signal) => options.signal(connectionId, message, signal),
      onOpen() {
        if (!wanted(connectionId) || peers.get(connectionId) !== peer) return;
        if (options.initiator) peer.send(options.latestFrame());
        options.onChange();
      },
      onMessage(frame) {
        if (!options.initiator && wanted(connectionId) && peers.get(connectionId) === peer)
          options.onMessage(frame);
      },
      onLost(terminal, error) {
        if (!wanted(connectionId) || peers.get(connectionId) !== peer) return;
        if (terminal) {
          remove(connectionId);
          retry(connectionId);
        }
        if (error && !(error instanceof ListeningRoomRequestError && error.status === 409))
          options.onError(error);
        options.onChange();
      },
    });
    peers.set(connectionId, peer);
    attempts.set(connectionId, (attempts.get(connectionId) ?? 0) + 1);
    return peer;
  }

  return {
    update(roster: RoomPeer[]) {
      if (closed) return;
      const previous = expected;
      expected = new Map(
        roster
          .filter(
            ({ userId, connectionId }) =>
              connectionId !== options.connectionId &&
              (options.initiator || userId === options.hostId),
          )
          .map((entry) => [entry.connectionId, entry]),
      );
      for (const connectionId of previous.keys()) {
        if (!expected.has(connectionId)) {
          attempts.delete(connectionId);
          remove(connectionId);
          if (!options.initiator) {
            earlyIce.clear();
            retired.clear();
          }
        }
      }
      if (options.initiator) {
        for (const connectionId of expected.keys()) {
          if (!previous.has(connectionId)) open(connectionId, options.makeId())?.start();
        }
      }
      options.onChange();
    },
    receive(message: IncomingRoomSignal) {
      const from = expected.get(message.fromConnectionId);
      if (
        !from ||
        from.userId !== message.fromUserId ||
        message.targetConnectionId !== options.connectionId ||
        retired.has(message.negotiationId)
      )
        return;
      const current = peers.get(from.connectionId);
      if (current?.negotiationId === message.negotiationId) {
        current.receive(message);
        return;
      }
      if (options.initiator || !available) return;
      if (message.type === 'ice') {
        let queue = earlyIce.get(message.negotiationId);
        if (!queue && earlyIce.size < 4) {
          queue = [];
          earlyIce.set(message.negotiationId, queue);
        }
        if (queue) queue.push(...message.candidates.slice(0, EARLY_ICE_LIMIT - queue.length));
        return;
      }
      if (message.type !== 'offer') return;
      remove(from.connectionId);
      const peer = open(from.connectionId, message.negotiationId);
      const candidates = earlyIce.get(message.negotiationId);
      earlyIce.delete(message.negotiationId);
      if (!peer) return;
      if (candidates?.length)
        peer.receive({ type: 'ice', negotiationId: message.negotiationId, candidates });
      peer.receive(message);
      options.onChange();
    },
    broadcast(frame: string) {
      for (const peer of peers.values()) peer.send(frame);
    },
    hasDirect() {
      for (const peer of peers.values()) {
        if (peer.isOpen()) return true;
      }
      return false;
    },
    hasPeers: () => expected.size > 0,
    unsupported: () => !available,
    close() {
      closed = true;
      for (const connectionId of expected.keys()) remove(connectionId);
      expected.clear();
      earlyIce.clear();
      retired.clear();
      attempts.clear();
    },
  };
}
