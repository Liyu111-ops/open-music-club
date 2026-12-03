const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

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

  function endRoom(room, reason = 'room-ended') {
    clearTimeout(room.offlineTimer);
    clearTimeout(room.expiryTimer);
    rooms.delete(room.id);
    for (const userId of room.members.keys()) roomsByMember.delete(userId);
    for (const connection of room.connections.values()) connection.stream.close(reason);
    room.connections.clear();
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
    const delay = HOST_HEARTBEAT_TIMEOUT_MS + HOST_RECONNECT_MS;
    room.hostExpiresAt = Date.now() + delay;
    clearTimeout(room.offlineTimer);
    clearTimeout(room.expiryTimer);
    room.offlineTimer = setTimeout(() => publishRoom(room), HOST_HEARTBEAT_TIMEOUT_MS);
    room.expiryTimer = setTimeout(() => endRoom(room), delay);
    room.offlineTimer.unref();
    room.expiryTimer.unref();
  }

  function hostIsOnline(room) {
    return Date.now() < room.hostExpiresAt - HOST_RECONNECT_MS;
  }

  function snapshot(room) {
    const hostOnline = hostIsOnline(room);
    return {
      id: room.id,
      hostId: room.hostId,
      hostOnline,
      hostReconnectUntil: hostOnline ? null : new Date(room.hostExpiresAt).toISOString(),
      members: Array.from(room.members.values(), (member) => ({ ...member })),
    };
  }

  function roomState(room) {
    return {
      room: snapshot(room),
      peers: Array.from(room.connections.values(), ({ userId, id }) => ({
        userId,
        connectionId: id,
      })),
    };
  }

  function playbackState(room) {
    return { playback: room.playback, serverTimeMs: Date.now() };
  }

  function publishRoom(room, except) {
    if (!room.connections.size) return;
    const state = roomState(room);
    for (const connection of room.connections.values()) {
      if (connection !== except) connection.stream.send('room', state);
    }
  }

  function removeMember(room, userId) {
    if (room.hostId === userId) {
      endRoom(room);
      return;
    }
    room.members.delete(userId);
    roomsByMember.delete(userId);
    const connection = room.connections.get(userId);
    room.connections.delete(userId);
    connection?.stream.close('member-left');
    publishRoom(room);
  }

  function requireConnection(room, { userId, sessionId, connectionId }) {
    const connection = room.connections.get(userId);
    if (!connection || connection.id !== connectionId || connection.sessionId !== sessionId) {
      throw new ListeningRoomError(409, '房间连接已变化，请重新同步');
    }
    return connection;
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
      const room = {
        id: randomUUID(),
        hostId: user.id,
        members: new Map(),
        connections: new Map(),
        playback: null,
      };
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
      publishRoom(room);
      return snapshot(room);
    },
    heartbeat(id, userId) {
      const room = requireHost(id, userId);
      const recovered = !hostIsOnline(room);
      renewHost(room);
      if (recovered) publishRoom(room);
      return snapshot(room);
    },
    leave(id, userId) {
      removeMember(requireMember(id, userId), userId);
    },
    removeUser(userId) {
      const room = roomsByMember.get(userId);
      if (room) removeMember(room, userId);
    },
    subscribe(id, { userId, sessionId }, stream) {
      const room = requireMember(id, userId);
      const previous = room.connections.get(userId);
      const connection = { id: randomUUID(), userId, sessionId, stream, fallback: false };
      room.connections.set(userId, connection);
      previous?.stream.close('connection-replaced');
      stream.send('ready', {
        connectionId: connection.id,
        ...roomState(room),
        ...playbackState(room),
      });
      publishRoom(room, connection);
      return () => {
        if (room.connections.get(userId) !== connection) return;
        room.connections.delete(userId);
        if (rooms.get(id) === room) publishRoom(room);
      };
    },
    relaySignal(id, sender, targetConnectionId, signal) {
      const room = requireMember(id, sender.userId);
      const from = requireConnection(room, sender);
      const target = Array.from(room.connections.values()).find(
        (connection) => connection.id === targetConnectionId,
      );
      if (!target) throw new ListeningRoomError(409, '对方连接已变化，请重新同步');
      if (target === from || (from.userId !== room.hostId && target.userId !== room.hostId)) {
        throw new ListeningRoomError(403, '信令只允许在房主和成员之间传递');
      }
      target.stream.send('signal', {
        ...signal,
        fromUserId: from.userId,
        fromConnectionId: from.id,
        targetConnectionId,
      });
    },
    publishPlayback(id, sender, playback) {
      const room = requireHost(id, sender.userId);
      requireConnection(room, sender);
      if (room.playback && playback.version <= room.playback.version) {
        if (isDeepStrictEqual(playback, room.playback)) return playbackState(room);
        throw new ListeningRoomError(409, '播放状态版本已过期');
      }
      if (playback.anchorTimeMs > Date.now() + HOST_HEARTBEAT_TIMEOUT_MS) {
        throw new ListeningRoomError(400, '播放时间无效，请重新校准时钟');
      }
      room.playback = playback;
      const state = playbackState(room);
      for (const connection of room.connections.values()) {
        if (connection.fallback) connection.stream.send('playback', state);
      }
      return state;
    },
    setFallback(id, sender, enabled) {
      const room = requireMember(id, sender.userId);
      const connection = requireConnection(room, sender);
      connection.fallback = enabled;
      if (enabled) connection.stream.send('playback', playbackState(room));
    },
    close() {
      for (const room of rooms.values()) endRoom(room, 'server-shutdown');
    },
  };
}

module.exports = { createListeningRoomService, ListeningRoomError };
