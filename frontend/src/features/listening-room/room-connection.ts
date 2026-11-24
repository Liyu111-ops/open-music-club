import { ListeningRoomRequestError, type ListeningRoomClient } from './room-client.ts';
import { createRoomClock } from './room-clock.ts';
import { bindRoomEvents } from './room-events.ts';
import { createRoomPublisher } from './room-publisher.ts';
import { createRoomReceiver } from './room-receiver.ts';
import { createRoomWebRtc } from './room-web-rtc.ts';
import {
  parseRoomEvent,
  readPlayback,
  record,
  type RoomPlayback,
  type RoomPlaybackInput,
  type RoomReady,
  type RoomSnapshot,
} from './protocol.ts';

const FALLBACK_DELAY_MS = 4000;
const HEARTBEAT_MS = 15_000;
const CLOCK_REFRESH_MS = 300_000;
const READY_TIMEOUT_MS = 12_000;
const REQUEST_TIMEOUT_MS = 8000;
const RETRY_MS = 1500;

type Timer = ReturnType<typeof setTimeout>;
type Graph = ReturnType<typeof createRoomWebRtc>;

export type ListeningRoomConnectionState = {
  room: RoomSnapshot;
  isHost: boolean | null;
  status: 'connecting' | 'direct' | 'fallback' | 'reconnecting';
  ready: boolean;
};

type Options = {
  client: ListeningRoomClient;
  room: RoomSnapshot;
  onState(state: ListeningRoomConnectionState): void;
  onPlayback(playback: RoomPlayback | null): void;
  onClosed(reason: string): void;
  onError(error: unknown): void;
  createEventSource?: (url: string) => EventSource;
  createPeer?: () => RTCPeerConnection;
  makeId?: () => string;
  now?: () => number;
  fallbackDelayMs?: number;
};

type Lease = {
  controller: AbortController;
  source?: EventSource;
  connectionId?: string;
  graph?: Graph;
  timers: Set<Timer>;
  readyTimeout?: Timer;
  fallbackTimer?: Timer;
  fallbackWanted: boolean;
  fallbackEnabled: boolean;
  fallbackRunning: boolean;
  direct: boolean;
  hostWaitExpired: boolean;
};

export function connectListeningRoom(options: Options) {
  const { client, onPlayback, onState, onError, onClosed } = options;
  const roomId = options.room.id;
  const now = options.now ?? (() => performance.timeOrigin + performance.now());
  const fallbackDelay = options.fallbackDelayMs ?? FALLBACK_DELAY_MS;
  let state: ListeningRoomConnectionState = {
    room: options.room,
    isHost: null,
    ready: false,
    status: 'connecting',
  };
  let lease: Lease | undefined;
  let closed = false;
  let retryCount = 0;
  let reconnectTimer: Timer | undefined;
  let firstReady = true;
  const clock = createRoomClock(now);
  const publisher = createRoomPublisher(clock.at);
  const receiver = createRoomReceiver(onPlayback);

  function active(current: Lease) {
    return !closed && lease === current && !current.controller.signal.aborted;
  }

  function after(current: Lease, delay: number, action: () => void) {
    const timer = setTimeout(() => {
      current.timers.delete(timer);
      if (active(current)) action();
    }, delay);
    current.timers.add(timer);
    return timer;
  }

  function cancel(current: Lease, timer: Timer | undefined) {
    clearTimeout(timer);
    if (timer !== undefined) current.timers.delete(timer);
  }

  function update(next: Partial<ListeningRoomConnectionState>) {
    const value = { ...state, ...next };
    if (
      value.room === state.room &&
      value.ready === state.ready &&
      value.status === state.status &&
      value.isHost === state.isHost
    )
      return;
    state = value;
    onState(value);
  }

  function clearLease() {
    const current = lease;
    lease = undefined;
    publisher.unbind();
    if (!current) return;
    current.controller.abort();
    current.source?.close();
    current.graph?.close();
    for (const timer of current.timers) clearTimeout(timer);
    current.timers.clear();
  }

  function close(reason?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(reconnectTimer);
    clearLease();
    if (reason) onClosed(reason);
  }

  function reconnect(current: Lease) {
    if (!active(current)) return;
    clearLease();
    update({ ready: false, status: 'reconnecting' });
    const delay = Math.min(1000 * 2 ** retryCount, 8000);
    retryCount++;
    reconnectTimer = setTimeout(() => {
      if (!closed) open(true);
    }, delay);
  }

  function requestSignal(current: Lease) {
    return AbortSignal.any([current.controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  }

  function failed(current: Lease, error: unknown, connectionBound = false) {
    if (!active(current)) return false;
    if (error instanceof ListeningRoomRequestError) {
      if (error.status === 401) {
        close('access-revoked');
        return false;
      }
      if (error.status === 404) {
        close('room-ended');
        return false;
      }
      if (error.status === 409 && connectionBound) {
        // 旧标签可能先收到 409 再收到 SSE 终止帧，不能重新订阅并替换新标签。
        close('connection-replaced');
        return false;
      }
    }
    onError(error);
    return active(current);
  }

  function transportStatus(current: Lease) {
    if (!state.isHost)
      return current.direct ? 'direct' : current.fallbackEnabled ? 'fallback' : 'connecting';
    if (current.graph?.hasDirect()) return 'direct';
    return current.hostWaitExpired && current.graph?.hasPeers() ? 'fallback' : 'connecting';
  }

  async function syncFallback(current: Lease) {
    const id = current.connectionId;
    if (
      !id ||
      !active(current) ||
      current.fallbackRunning ||
      current.fallbackWanted === current.fallbackEnabled
    )
      return;
    current.fallbackRunning = true;
    const enabled = current.fallbackWanted;
    const generation = receiver.generation();
    try {
      await client.fallback(roomId, id, enabled, requestSignal(current));
      if (!active(current)) return;
      current.fallbackRunning = false;
      current.fallbackEnabled = enabled && generation === receiver.generation();
      update({ status: transportStatus(current) });
      void syncFallback(current);
    } catch (error) {
      if (failed(current, error, true))
        after(current, RETRY_MS, () => {
          current.fallbackRunning = false;
          void syncFallback(current);
        });
    }
  }

  function enableFallback(current: Lease) {
    if (!active(current) || state.isHost || current.direct) return;
    current.fallbackWanted = true;
    void syncFallback(current);
  }

  function graphChanged(current: Lease) {
    if (!active(current)) return;
    const direct = !!current.graph?.hasDirect();
    if (state.isHost) {
      if (direct || !current.graph?.hasPeers()) {
        cancel(current, current.fallbackTimer);
        current.fallbackTimer = undefined;
        current.hostWaitExpired = false;
      } else if (current.fallbackTimer === undefined && !current.hostWaitExpired) {
        current.fallbackTimer = after(current, fallbackDelay, () => {
          current.fallbackTimer = undefined;
          current.hostWaitExpired = true;
          update({ status: transportStatus(current) });
        });
      }
    } else if (!direct && current.direct) {
      current.direct = false;
      enableFallback(current);
    }
    update({ status: transportStatus(current) });
  }

  function onDirectFrame(current: Lease, raw: unknown) {
    if (!active(current) || state.isHost) return;
    const packet = record(parseRoomEvent(raw, 2048));
    if (packet?.type !== 'playback') return;
    const playback = readPlayback(packet.playback);
    if (
      playback === undefined ||
      receiver.older(playback) ||
      (playback && playback.anchorTimeMs > clock.serverNow() + 30_000)
    )
      return;
    current.direct = true;
    current.fallbackWanted = false;
    cancel(current, current.fallbackTimer);
    current.fallbackTimer = undefined;
    void syncFallback(current);
    update({ status: 'direct' });
    receiver.emit(playback);
  }

  async function calibrate(current: Lease) {
    await clock.calibrate(
      () => client.clock(roomId, requestSignal(current)),
      () => active(current),
      (error) => failed(current, error),
    );
    if (active(current)) after(current, CLOCK_REFRESH_MS, () => void calibrate(current));
  }

  async function heartbeat(current: Lease) {
    try {
      await client.heartbeat(roomId, requestSignal(current));
    } catch (error) {
      if (!failed(current, error)) return;
    }
    if (active(current)) after(current, HEARTBEAT_MS, () => void heartbeat(current));
  }

  function ready(current: Lease, data: RoomReady) {
    if (
      !active(current) ||
      current.connectionId ||
      data.room.id !== roomId ||
      data.room.hostId !== options.room.hostId
    )
      return;
    const self = data.peers.find(({ connectionId }) => connectionId === data.connectionId);
    if (!self) return;
    cancel(current, current.readyTimeout);
    current.connectionId = data.connectionId;
    retryCount = 0;
    clock.prime(data.serverTimeMs);
    const isHost = self.userId === data.room.hostId;
    const connectionId = data.connectionId;
    current.graph = createRoomWebRtc({
      initiator: isHost,
      hostId: data.room.hostId,
      connectionId,
      createPeer: options.createPeer ?? (() => new RTCPeerConnection({ iceServers: [] })),
      makeId: options.makeId ?? (() => crypto.randomUUID()),
      signal: (target, message, signal) =>
        client.signal(
          roomId,
          connectionId,
          target,
          message,
          AbortSignal.any([
            signal,
            current.controller.signal,
            AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          ]),
        ),
      latestFrame: publisher.frame,
      onMessage: (packet) => onDirectFrame(current, packet),
      onChange: () => graphChanged(current),
      onError: (error) => failed(current, error),
    });
    if (isHost)
      publisher.bind(
        {
          write: (playback) =>
            client.publish(roomId, connectionId, playback, requestSignal(current)),
          broadcast: (frame) => current.graph?.broadcast(frame),
          fail: (error) => failed(current, error, true),
          retry: (action) => after(current, RETRY_MS, action),
        },
        data.playback,
      );
    update({ room: data.room, isHost, ready: true, status: 'connecting' });
    if (!active(current)) return;
    if (!isHost) receiver.hostChanged(data);
    if (firstReady || !isHost) receiver.emit(data.playback);
    firstReady = false;
    if (!active(current)) return;
    current.graph.update(data.peers);
    if (isHost) {
      publisher.flush();
      void heartbeat(current);
    } else {
      current.fallbackTimer = after(current, fallbackDelay, () => enableFallback(current));
    }
    void calibrate(current);
  }

  function open(checkMembership: boolean) {
    const current: Lease = {
      controller: new AbortController(),
      timers: new Set(),
      fallbackWanted: false,
      fallbackEnabled: false,
      fallbackRunning: false,
      direct: false,
      hostWaitExpired: false,
    };
    lease = current;
    void (async () => {
      try {
        if (checkMembership) {
          const room = await client.current(requestSignal(current));
          if (!active(current)) return;
          if (room?.id !== roomId) return close('room-ended');
          update({ room });
        }
        if (!active(current)) return;
        const source = (options.createEventSource ?? ((url) => new EventSource(url)))(
          client.eventsUrl(roomId),
        );
        current.source = source;
        bindRoomEvents(source, {
          active: () => active(current),
          ready: (data) => ready(current, data),
          room(data) {
            if (data.room.id !== roomId || data.room.hostId !== options.room.hostId) return;
            update({ room: data.room });
            const replaced = state.isHost === false && receiver.hostChanged(data);
            current.graph?.update(data.peers);
            if (replaced && current.fallbackWanted) {
              current.fallbackEnabled = false;
              void syncFallback(current);
            }
          },
          signal: (data) => current.graph?.receive(data),
          playback(data) {
            if (state.isHost === false && (current.fallbackWanted || current.fallbackEnabled))
              receiver.emit(data.playback);
          },
          closed: close,
          error: () => reconnect(current),
        });
        current.readyTimeout = after(current, READY_TIMEOUT_MS, () => reconnect(current));
      } catch (error) {
        if (failed(current, error)) reconnect(current);
      }
    })();
  }

  open(false);
  return {
    publish(input: RoomPlaybackInput) {
      if (!closed && state.isHost !== false) publisher.publish(input, now());
    },
    serverNow: clock.serverNow,
    close: () => close(),
  };
}

export type ListeningRoomConnection = ReturnType<typeof connectListeningRoom>;
