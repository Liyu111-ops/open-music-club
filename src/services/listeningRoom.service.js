const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');

const ROOM_CAPACITY = 5;
const INVITE_TTL_MS = 30 * 60_000;
const HOST_HEARTBEAT_TIMEOUT_MS = 30_000;
const HOST_RECONNECT_MS = 60_000;

class ListeningRoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const inviteDigest = (token) => createHash('sha256').update(token).digest();

function createListeningRoomService() {
  const rooms = new Map();
  const roomsByMember = new Map();

  function endRoom(room) {
    clearTimeout(room.expiryTimer);
    rooms.delete(room.id);
    for (const userId of room.members.keys()) roomsByMember.delete(userId);
  }

  function activeRoom(room) {
    if (!room || Date.now() < room.hostExpiresAt) return room;
    // 请求可能早于已到期的计时器回调，仍须拒绝恢复旧房间。
    endRoom(room);
    return undefined;
  }

  function requireMember(id, userId) {
    const room = activeRoom(rooms.get(id));
    if (!room?.members.has(userId)) throw new ListeningRoomError(404, '房间不存在');
    return room;
  }

  function requireHost(id, userId) {
    const room = requireMember(id, userId);
    if (room.hostId !== userId) throw new ListeningRoomError(403, '仅房主可以操作');
    return room;
  }

  function addMember(room, { id, nickname }) {
    room.members.set(id, { id, nickname });
    roomsByMember.set(id, room);
  }

  function renewHost(room) {
    const previousTimer = room.expiryTimer;
    const delay = HOST_HEARTBEAT_TIMEOUT_MS + HOST_RECONNECT_MS;
    room.hostExpiresAt = Date.now() + delay;
    clearTimeout(previousTimer);
    room.expiryTimer = setTimeout(() => endRoom(room), delay);
    room.expiryTimer.unref();
  }

  function snapshot(room) {
    const hostOnline = Date.now() < room.hostExpiresAt - HOST_RECONNECT_MS;
    return {
      id: room.id,
      hostId: room.hostId,
      hostOnline,
      hostReconnectUntil: hostOnline ? null : new Date(room.hostExpiresAt).toISOString(),
      members: Array.from(room.members.values(), (member) => ({ ...member })),
    };
  }

  function issueInvite(room) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + INVITE_TTL_MS;
    room.invite = { digest: inviteDigest(token), expiresAt };
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  return {
    create(user) {
      if (activeRoom(roomsByMember.get(user.id))) {
        throw new ListeningRoomError(409, '请先退出当前房间');
      }
      const room = { id: randomUUID(), hostId: user.id, members: new Map() };
      const invite = issueInvite(room);
      renewHost(room);
      addMember(room, user);
      rooms.set(room.id, room);
      return { room: snapshot(room), invite };
    },
    get(id, userId) {
      return snapshot(requireMember(id, userId));
    },
    getCurrent(userId) {
      const room = activeRoom(roomsByMember.get(userId));
      return room ? snapshot(room) : null;
    },
    rotateInvite(id, userId) {
      return issueInvite(requireHost(id, userId));
    },
    join(id, token, user) {
      const room = activeRoom(rooms.get(id));
      if (
        !room ||
        Date.now() >= room.invite.expiresAt ||
        !timingSafeEqual(room.invite.digest, inviteDigest(token))
      ) {
        throw new ListeningRoomError(404, '邀请已失效或不存在');
      }
      // 检查席位和写入同在一次同步操作内，重复标签页按账号占一个席位。
      const currentRoom = activeRoom(roomsByMember.get(user.id));
      if (currentRoom === room) return snapshot(room);
      if (currentRoom) throw new ListeningRoomError(409, '请先退出当前房间');
      if (room.members.size >= ROOM_CAPACITY) throw new ListeningRoomError(409, '房间人数已满');
      addMember(room, user);
      return snapshot(room);
    },
    heartbeat(id, userId) {
      const room = requireHost(id, userId);
      renewHost(room);
      return snapshot(room);
    },
    leave(id, userId) {
      const room = requireMember(id, userId);
      if (room.hostId === userId) {
        endRoom(room);
      } else {
        room.members.delete(userId);
        roomsByMember.delete(userId);
      }
    },
    close() {
      for (const room of rooms.values()) endRoom(room);
    },
  };
}

module.exports = { createListeningRoomService, ListeningRoomError };
