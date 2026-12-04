import type { RoomSnapshot } from './protocol.ts';
import type { ListeningRoomClient } from './room-client.ts';

export type RoomInvite = Awaited<ReturnType<ListeningRoomClient['rotateInvite']>>;

export type ListeningRoomView = {
  room: RoomSnapshot | null;
  isHost: boolean | null;
  status: 'connecting' | 'direct' | 'fallback' | 'reconnecting';
  invite: RoomInvite | null;
  ready: boolean;
  busy: boolean;
  audioIssue: 'blocked' | 'track' | null;
  notice: string;
};

export const initialRoomView: ListeningRoomView = {
  room: null,
  isHost: null,
  status: 'connecting',
  invite: null,
  ready: false,
  busy: false,
  audioIssue: null,
  notice: '',
};
