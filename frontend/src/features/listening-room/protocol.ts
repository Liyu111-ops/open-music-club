import type { TrackReference } from '../../shared/music.ts';

export type RoomSnapshot = {
  id: string;
  hostId: number;
  hostOnline: boolean;
  hostReconnectUntil: string | null;
  members: { id: number; nickname: string }[];
};

export type RoomPlayback = {
  track: TrackReference | null;
  playing: boolean;
  positionMs: number;
  anchorTimeMs: number;
  version: number;
};

export type RoomPlaybackInput = Pick<RoomPlayback, 'track' | 'playing' | 'positionMs'>;
export type RoomInvite = { token: string; expiresAt: string };
export type RoomPeer = { userId: number; connectionId: string };
export type RoomPeerState = { room: RoomSnapshot; peers: RoomPeer[] };
export type RoomPlaybackState = { playback: RoomPlayback | null; serverTimeMs: number };
export type RoomReady = RoomPeerState & RoomPlaybackState & { connectionId: string };
export type RoomSignal =
  | { type: 'offer' | 'answer'; negotiationId: string; sdp: string }
  | { type: 'ice'; negotiationId: string; candidates: RTCIceCandidateInit[] };
export type IncomingRoomSignal = RoomSignal & {
  fromUserId: number;
  fromConnectionId: string;
  targetConnectionId: string;
};

export function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
  return undefined;
}

export function isRoomId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
  );
}

export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function readRoomInvite(value: unknown): RoomInvite | undefined {
  const data = record(value);
  if (
    typeof data?.token === 'string' &&
    /^[A-Za-z0-9_-]{43}$/.test(data.token) &&
    typeof data.expiresAt === 'string' &&
    Number.isFinite(Date.parse(data.expiresAt))
  )
    return { token: data.token, expiresAt: data.expiresAt };
  return undefined;
}

export function readRoom(value: unknown): RoomSnapshot | undefined {
  const data = record(value);
  if (
    !isRoomId(data?.id) ||
    !positiveInteger(data.hostId) ||
    typeof data.hostOnline !== 'boolean' ||
    (data.hostReconnectUntil !== null && typeof data.hostReconnectUntil !== 'string') ||
    !Array.isArray(data.members) ||
    data.members.length < 1 ||
    data.members.length > 5
  )
    return undefined;
  const members: RoomSnapshot['members'] = [];
  for (const member of data.members) {
    const item = record(member);
    if (!positiveInteger(item?.id) || typeof item.nickname !== 'string') return undefined;
    if (members.some(({ id }) => id === item.id)) return undefined;
    members.push({ id: item.id, nickname: item.nickname });
  }
  if (!members.some(({ id }) => id === data.hostId)) return undefined;
  return {
    id: data.id,
    hostId: data.hostId,
    hostOnline: data.hostOnline,
    hostReconnectUntil: data.hostReconnectUntil,
    members,
  };
}

export function readPeerState(value: unknown): RoomPeerState | undefined {
  const data = record(value);
  const room = readRoom(data?.room);
  if (!room || !Array.isArray(data?.peers) || data.peers.length > room.members.length)
    return undefined;
  const peers: RoomPeer[] = [];
  for (const peer of data.peers) {
    const item = record(peer);
    if (!positiveInteger(item?.userId) || !isRoomId(item.connectionId)) return undefined;
    if (
      !room.members.some(({ id }) => id === item.userId) ||
      peers.some(
        ({ userId, connectionId }) => userId === item.userId || connectionId === item.connectionId,
      )
    )
      return undefined;
    peers.push({ userId: item.userId, connectionId: item.connectionId });
  }
  return { room, peers };
}

export function readPlayback(value: unknown): RoomPlayback | null | undefined {
  if (value === null) return null;
  const data = record(value);
  if (
    !positiveInteger(data?.version) ||
    !positiveInteger(data.anchorTimeMs) ||
    typeof data.positionMs !== 'number' ||
    !Number.isSafeInteger(data.positionMs) ||
    data.positionMs < 0 ||
    typeof data.playing !== 'boolean'
  )
    return undefined;
  let track: TrackReference | null = null;
  if (data.track === null) {
    if (data.playing || data.positionMs !== 0) return undefined;
  } else {
    const source = record(data.track);
    if (
      (source?.source !== 'local' && source?.source !== 'netease') ||
      typeof source.sourceId !== 'string' ||
      !/^[1-9]\d*$/.test(source.sourceId) ||
      !positiveInteger(Number(source.sourceId))
    )
      return undefined;
    track = { source: source.source, sourceId: source.sourceId };
  }
  return {
    track,
    playing: data.playing,
    positionMs: data.positionMs,
    version: data.version,
    anchorTimeMs: data.anchorTimeMs,
  };
}

export function readPlaybackState(value: unknown): RoomPlaybackState | undefined {
  const data = record(value);
  const playback = readPlayback(data?.playback);
  if (!positiveInteger(data?.serverTimeMs) || playback === undefined) return undefined;
  return { playback, serverTimeMs: data.serverTimeMs };
}

export function readRoomReady(value: unknown): RoomReady | undefined {
  const data = record(value);
  const state = readPeerState(value);
  const playback = readPlaybackState(value);
  if (!state || !playback || !isRoomId(data?.connectionId)) return undefined;
  if (!state.peers.some(({ connectionId }) => connectionId === data.connectionId)) return undefined;
  return { ...state, ...playback, connectionId: data.connectionId };
}

export function readCandidate(value: unknown): RTCIceCandidateInit | undefined {
  const data = record(value);
  if (!data) return undefined;
  const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment = null } = data;
  if (
    typeof candidate !== 'string' ||
    candidate.length > 2048 ||
    (candidate !== '' && !candidate.startsWith('candidate:')) ||
    (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) ||
    (sdpMLineIndex !== null &&
      (typeof sdpMLineIndex !== 'number' ||
        !Number.isInteger(sdpMLineIndex) ||
        sdpMLineIndex < 0 ||
        sdpMLineIndex > 65535)) ||
    (usernameFragment !== null &&
      (typeof usernameFragment !== 'string' || usernameFragment.length > 256)) ||
    (candidate !== '' && sdpMid === null && sdpMLineIndex === null)
  )
    return undefined;
  return { candidate, sdpMid, sdpMLineIndex, usernameFragment };
}

export function readSignal(value: unknown): IncomingRoomSignal | undefined {
  const data = record(value);
  if (
    !positiveInteger(data?.fromUserId) ||
    !isRoomId(data.fromConnectionId) ||
    !isRoomId(data.targetConnectionId) ||
    !isRoomId(data.negotiationId)
  )
    return undefined;
  const envelope = {
    fromUserId: data.fromUserId,
    fromConnectionId: data.fromConnectionId,
    targetConnectionId: data.targetConnectionId,
    negotiationId: data.negotiationId,
  };
  if (
    (data.type === 'offer' || data.type === 'answer') &&
    typeof data.sdp === 'string' &&
    data.sdp.length <= 32_768 &&
    /^v=0\r?\n/.test(data.sdp)
  )
    return { ...envelope, type: data.type, sdp: data.sdp };
  if (
    data.type !== 'ice' ||
    !Array.isArray(data.candidates) ||
    !data.candidates.length ||
    data.candidates.length > 16
  )
    return undefined;
  const candidates: RTCIceCandidateInit[] = [];
  for (const item of data.candidates) {
    const candidate = readCandidate(item);
    if (!candidate) return undefined;
    candidates.push(candidate);
  }
  return { ...envelope, type: 'ice', candidates };
}

export function parseRoomEvent(value: unknown, limit = 131_072): unknown {
  if (typeof value !== 'string' || value.length > limit) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
