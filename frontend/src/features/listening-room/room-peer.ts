import { readCandidate, type RoomSignal } from './protocol.ts';

const CHANNEL_LABEL = 'omc-room-playback';
const CANDIDATE_BATCH = 16;
const CANDIDATE_LIMIT = 96;
const ICE_BATCH_DELAY_MS = 50;

type Options = {
  rtc: RTCPeerConnection;
  initiator: boolean;
  negotiationId: string;
  signal(message: RoomSignal, signal: AbortSignal): Promise<void>;
  onOpen(): void;
  onMessage(data: unknown): void;
  onLost(terminal: boolean, error?: unknown): void;
};

export function createRoomPeer(options: Options) {
  const { rtc, initiator, negotiationId } = options;
  const lifetime = new AbortController();
  const localIce: RTCIceCandidateInit[] = [];
  const remoteIce: RTCIceCandidateInit[] = [];
  let channel: RTCDataChannel | undefined;
  let iceTimer: ReturnType<typeof setTimeout> | undefined;
  let localDescriptionSent = false;
  let remoteDescriptionSet = false;
  let flushingIce = false;
  let closed = false;
  let disconnected = false;
  let operations = Promise.resolve();

  function scheduleIce() {
    if (
      closed ||
      !localDescriptionSent ||
      !localIce.length ||
      flushingIce ||
      iceTimer !== undefined
    )
      return;
    iceTimer = setTimeout(() => {
      iceTimer = undefined;
      void flushIce();
    }, ICE_BATCH_DELAY_MS);
  }

  async function flushIce() {
    flushingIce = true;
    try {
      while (!closed && localIce.length) {
        const candidates = localIce.splice(0, CANDIDATE_BATCH);
        await options.signal({ type: 'ice', negotiationId, candidates }, lifetime.signal);
      }
    } catch (error) {
      if (!closed) options.onLost(true, error);
    } finally {
      flushingIce = false;
    }
  }

  rtc.onicecandidate = ({ candidate }) => {
    if (closed || !candidate || localIce.length >= CANDIDATE_LIMIT) return;
    const entry = readCandidate(candidate.toJSON());
    if (!entry) return;
    localIce.push(entry);
    scheduleIce();
  };

  function bindChannel(next: RTCDataChannel) {
    if (closed || channel || next.label !== CHANNEL_LABEL) {
      next.close();
      return;
    }
    channel = next;
    next.onopen = () => {
      if (!closed && !disconnected) options.onOpen();
    };
    next.onmessage = ({ data }) => {
      if (!closed && !disconnected && next.readyState === 'open') options.onMessage(data);
    };
    next.onclose = () => {
      if (!closed) options.onLost(true);
    };
    next.onerror = () => {
      if (!closed) options.onLost(true);
    };
  }

  rtc.ondatachannel = ({ channel: incoming }) => {
    if (initiator) incoming.close();
    else bindChannel(incoming);
  };
  rtc.onconnectionstatechange = () => {
    if (closed) return;
    if (rtc.connectionState === 'failed' || rtc.connectionState === 'closed') {
      options.onLost(true);
    } else if (rtc.connectionState === 'disconnected') {
      disconnected = true;
      options.onLost(false);
    } else if (rtc.connectionState === 'connected' && disconnected) {
      disconnected = false;
      if (channel?.readyState === 'open') options.onOpen();
    }
  };

  function run(operation: () => Promise<void>) {
    operations = operations
      .then(async () => {
        if (!closed) await operation();
      })
      .catch((error: unknown) => {
        if (!closed) options.onLost(true, error);
      });
  }

  async function sendDescription(type: 'offer' | 'answer', description: RTCSessionDescriptionInit) {
    if (closed) return;
    await rtc.setLocalDescription(description);
    if (closed) return;
    const sdp = rtc.localDescription?.sdp ?? description.sdp;
    if (!sdp) throw new Error('浏览器未生成房间连接描述');
    await options.signal({ type, negotiationId, sdp }, lifetime.signal);
    if (closed) return;
    localDescriptionSent = true;
    scheduleIce();
  }

  async function addCandidates(candidates: RTCIceCandidateInit[]) {
    for (const candidate of candidates) {
      if (closed) return;
      await rtc.addIceCandidate(candidate);
    }
  }

  return {
    negotiationId,
    start() {
      run(async () => {
        bindChannel(rtc.createDataChannel(CHANNEL_LABEL));
        await sendDescription('offer', await rtc.createOffer());
      });
    },
    receive(message: RoomSignal) {
      if (message.negotiationId !== negotiationId) return;
      run(async () => {
        if (message.type === 'ice') {
          if (remoteDescriptionSet) await addCandidates(message.candidates);
          else remoteIce.push(...message.candidates.slice(0, CANDIDATE_LIMIT - remoteIce.length));
          return;
        }
        if (remoteDescriptionSet || message.type !== (initiator ? 'answer' : 'offer')) return;
        await rtc.setRemoteDescription({ type: message.type, sdp: message.sdp });
        if (closed) return;
        remoteDescriptionSet = true;
        // 浏览器要求先设置远端描述，提前抵达的候选项在这里按顺序交付。
        await addCandidates(remoteIce.splice(0));
        if (!closed && !initiator) await sendDescription('answer', await rtc.createAnswer());
      });
    },
    isOpen() {
      return !closed && !disconnected && channel?.readyState === 'open';
    },
    send(data: string) {
      if (closed || disconnected || !channel || channel.readyState !== 'open') return;
      try {
        channel.send(data);
      } catch (error) {
        if (!closed) options.onLost(true, error);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      clearTimeout(iceTimer);
      localIce.length = 0;
      remoteIce.length = 0;
      channel?.close();
      rtc.close();
    },
  };
}

export type RoomRtcPeer = ReturnType<typeof createRoomPeer>;
