export const listeningRoomPath = '/listen-together';

const ROOM_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ROOM_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type RoomInviteLink = { roomId: string; token: string };

export function readRoomInvite(fragment: string): RoomInviteLink | null {
  const params = new URLSearchParams(fragment.replace(/^#/, ''));
  const roomId = params.get('room');
  const token = params.get('token');
  return roomId && token && ROOM_ID.test(roomId) && ROOM_TOKEN.test(token)
    ? { roomId, token }
    : null;
}

export function roomInviteFragment({ roomId, token }: RoomInviteLink) {
  return `#${new URLSearchParams({ room: roomId, token })}`;
}

export function readRoomInviteUrl(value: string, origin: string): RoomInviteLink | null {
  try {
    const url = new URL(value.trim(), origin);
    if (
      url.origin !== origin ||
      url.pathname !== listeningRoomPath ||
      url.username ||
      url.password ||
      url.search
    ) {
      return null;
    }
    return readRoomInvite(url.hash);
  } catch {
    return null;
  }
}
