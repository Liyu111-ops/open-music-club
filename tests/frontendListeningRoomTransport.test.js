const assert = require('node:assert/strict');
const { it } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const uuid = (index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const [roomId, hostConnection, guestConnection, negotiation, reconnected] = [1, 2, 3, 4, 5].map(
  uuid,
);
const serverTimeMs = 100_000;
const room = {
  id: roomId,
  hostId: 1,
  hostOnline: true,
  hostReconnectUntil: null,
  members: [
    { id: 1, nickname: '甲' },
    { id: 2, nickname: '乙' },
  ],
};
const peers = [
  { userId: 1, connectionId: hostConnection },
  { userId: 2, connectionId: guestConnection },
];
const track = { source: 'netease', sourceId: '17' };

function snapshot(version) {
  return { track, version, playing: true, anchorTimeMs: serverTimeMs, positionMs: version * 1000 };
}

async function until(check) {
  for (let count = 0; !check() && count < 100; count++) await delay(5);
  assert.ok(check(), '未收到预期的通信事件');
}

class FakeEvents extends EventTarget {
  closed = false;
  close() {
    this.closed = true;
  }
  emit(name, payload) {
    const event = new Event(name);
    event.data = JSON.stringify(payload);
    this.dispatchEvent(event);
  }
}

class FakeChannel {
  label = 'omc-room-playback';
  readyState = 'connecting';
  sent = [];
  open() {
    this.readyState = 'open';
    this.onopen?.();
  }
  send(value) {
    this.sent.push(JSON.parse(value));
  }
  receive(value) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  close() {
    this.readyState = 'closed';
    this.onclose?.();
  }
}

class FakeRtc {
  connectionState = 'new';
  operations = [];
  channel = new FakeChannel();
  createDataChannel() {
    return this.channel;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\n' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\n' };
  }
  async setLocalDescription(description) {
    this.operations.push(`local-${description.type}`);
    this.localDescription = description;
  }
  async setRemoteDescription(description) {
    this.operations.push(`remote-${description.type}`);
  }
  async addIceCandidate(candidate) {
    this.operations.push(candidate.candidate);
  }
  close() {
    this.connectionState = 'closed';
  }
}

async function start(t, options = {}) {
  const { connectListeningRoom } =
    await import('../frontend/src/features/listening-room/room-connection.ts');
  const sources = [],
    rtcs = [],
    states = [],
    playback = [],
    chronology = [],
    ended = [],
    backups = [],
    fallbacks = [],
    signals = [],
    heartbeats = [],
    errors = [];
  const client = {
    async current() {
      return room;
    },
    eventsUrl: (id) => `/api/listening-rooms/${id}/events`,
    async clock() {
      return serverTimeMs;
    },
    async heartbeat(id) {
      heartbeats.push(id);
    },
    async fallback(_id, _connectionId, enabled) {
      fallbacks.push(enabled);
      return options.onFallback?.();
    },
    async publish(_id, id, value, signal) {
      backups.push({ id, value, signal });
      return options.onBackup?.(backups.length);
    },
    async signal(_id, sender, receiver, value) {
      signals.push({ sender, receiver, value });
    },
  };
  const transport = connectListeningRoom({
    client,
    room,
    now: () => serverTimeMs,
    fallbackDelayMs: options.fallbackDelayMs ?? 5,
    makeId: () => negotiation,
    createEventSource: () => {
      const source = new FakeEvents();
      sources.push(source);
      return source;
    },
    createPeer: () => {
      const rtc = new FakeRtc();
      rtcs.push(rtc);
      return rtc;
    },
    onState: (state) => {
      chronology.push('state');
      states.push(state);
    },
    onPlayback: (value) => {
      chronology.push('playback');
      playback.push(value);
    },
    onClosed: (reason) => ended.push(reason),
    onError: (error) => errors.push(error),
  });
  t.after(() => transport.close());
  return {
    transport,
    sources,
    rtcs,
    states,
    playback,
    chronology,
    ended,
    backups,
    fallbacks,
    signals,
    heartbeats,
    errors,
  };
}

function ready(connectionId, playback = null, roomPeers = peers) {
  return { connectionId, room, peers: roomPeers, playback, serverTimeMs };
}

it('浏览器对房间动作复用 CSRF 令牌，服务端拒绝后重新读取一次', async () => {
  const { createListeningRoomClient } =
    await import('../frontend/src/features/listening-room/room-client.ts');
  const writes = [];
  let tokens = 0;
  const client = createListeningRoomClient(async (path, options) => {
    assert.equal(options.credentials, 'same-origin');
    if (path.endsWith('/csrf-token')) return Response.json({ csrfToken: `token-${++tokens}` });
    writes.push([path, options.headers.get('x-csrf-token')]);
    if (writes.length === 2) return Response.json({ message: '令牌失效' }, { status: 403 });
    if (path.endsWith('/join')) return Response.json({ room });
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await client.join(roomId, 'a'.repeat(43)), room);
  await client.fallback(roomId, guestConnection, true);
  await client.leave(roomId);
  assert.equal(tokens, 2);
  assert.deepEqual(
    writes.map(([, token]) => token),
    ['token-1', 'token-1', 'token-2', 'token-2'],
  );
});

it('成员尝试直连超时后启用 SSE，收到可信的新直连快照再切回', async (t) => {
  const fixture = await start(t);
  const { sources, fallbacks, playback, rtcs, states, chronology, signals, ended } = fixture;
  const [source] = sources;
  source.emit('ready', ready(guestConnection, snapshot(1)));
  assert.deepEqual(chronology.slice(0, 2), ['state', 'playback']);
  assert.equal(states[0].isHost, false);
  await until(() => fallbacks.length === 1 && states.at(-1).status === 'fallback');
  source.emit('playback', { serverTimeMs, playback: snapshot(2) });
  assert.deepEqual(
    playback.map(({ version }) => version),
    [1, 2],
  );

  const base = {
    negotiationId: negotiation,
    fromUserId: room.hostId,
    fromConnectionId: hostConnection,
    targetConnectionId: guestConnection,
  };
  source.emit('signal', { ...base, fromUserId: 2, type: 'offer', sdp: 'v=0\r\n' });
  assert.equal(rtcs.length, 0);
  source.emit('signal', {
    ...base,
    type: 'ice',
    candidates: [{ candidate: 'candidate:1 1 UDP 1 127.0.0.1 30000 typ host', sdpMid: '0' }],
  });
  source.emit('signal', { ...base, type: 'offer', sdp: 'v=0\r\n' });
  await until(() => signals.length === 1);
  assert.deepEqual(rtcs[0].operations, [
    'remote-offer',
    'candidate:1 1 UDP 1 127.0.0.1 30000 typ host',
    'local-answer',
  ]);
  assert.equal(signals[0].value.type, 'answer');
  const channel = rtcs[0].channel;
  rtcs[0].ondatachannel({ channel });
  channel.open();
  channel.receive({ type: 'playback', playback: snapshot(1) });
  channel.receive({ type: 'playback', playback: { ...snapshot(3), track: { source: 'foreign' } } });
  assert.equal(states.at(-1).status, 'fallback');
  channel.receive({ type: 'playback', playback: snapshot(3) });
  await until(() => fallbacks.length === 2);
  assert.deepEqual(fallbacks, [true, false]);
  assert.equal(states.at(-1).status, 'direct');
  assert.deepEqual(
    playback.map(({ version }) => version),
    [1, 2, 3],
  );
  channel.close();
  await until(() => fallbacks.length === 3 && states.at(-1).status === 'fallback');
  assert.deepEqual(fallbacks, [true, false, true]);

  source.emit('closed', { reason: 'connection-replaced' });
  source.emit('error');
  assert.equal(source.closed, true);
  assert.deepEqual(ended, ['connection-replaced']);
  assert.equal(sources.length, 1);
  assert.deepEqual(fixture.errors, []);
});

it('新房主连接从服务器备份接手时可以恢复比旧直发版本更早的快照', async (t) => {
  const { sources, rtcs, signals, playback, fallbacks, states } = await start(t);
  const [source] = sources;
  source.emit('ready', ready(guestConnection, snapshot(9)));
  source.emit('signal', {
    fromUserId: 1,
    fromConnectionId: hostConnection,
    targetConnectionId: guestConnection,
    negotiationId: negotiation,
    type: 'offer',
    sdp: 'v=0\r\n',
  });
  await until(() => signals.length === 1);
  const channel = rtcs[0].channel;
  rtcs[0].ondatachannel({ channel });
  channel.open();
  channel.receive({ type: 'playback', playback: snapshot(11) });
  const alternate = [
    { userId: 1, connectionId: reconnected },
    { userId: 2, connectionId: guestConnection },
  ];
  source.emit('room', { room, peers: alternate });
  await until(() => fallbacks.at(-1) === true);
  source.emit('playback', { serverTimeMs, playback: snapshot(10) });
  channel.receive({ type: 'playback', playback: snapshot(12) });
  source.emit('playback', { serverTimeMs, playback: snapshot(11) });
  assert.deepEqual(
    playback.map(({ version }) => version),
    [9, 11, 10, 11],
  );
  await until(() => states.at(-1).status === 'fallback');
  const before = fallbacks.filter(Boolean).length;
  source.emit('room', {
    room,
    peers: [
      { userId: 1, connectionId: uuid(6) },
      { userId: 2, connectionId: guestConnection },
    ],
  });
  await until(() => fallbacks.filter(Boolean).length === before + 1);
});

it('替换连接先返回 409 时，旧标签关闭自身而不重新抢占', async (t) => {
  const { ListeningRoomRequestError } =
    await import('../frontend/src/features/listening-room/room-client.ts');
  const { sources, ended } = await start(t, {
    onFallback() {
      throw new ListeningRoomRequestError('连接已变化', 409);
    },
  });
  const [source] = sources;
  source.emit('ready', ready(guestConnection));
  await until(() => ended.length);
  assert.deepEqual(ended, ['connection-replaced']);
  source.emit('closed', { reason: 'connection-replaced' });
  source.emit('error');
  assert.equal(source.closed, true);
  assert.equal(sources.length, 1);
});

it('取消房间请求会立即退出共享 CSRF 等待，令牌返回后可以继续使用', async () => {
  const { createListeningRoomClient } =
    await import('../frontend/src/features/listening-room/room-client.ts');
  let finishToken;
  let writes = 0;
  const client = createListeningRoomClient(async (url) => {
    if (url.endsWith('/csrf-token'))
      return new Promise((resolve) => {
        finishToken = resolve;
      });
    writes++;
    return new Response(null, { status: 204 });
  });
  const controller = new AbortController();
  const leaving = client.leave(roomId, controller.signal);
  controller.abort();
  await assert.rejects(leaving, { name: 'AbortError' });
  finishToken(Response.json({ csrfToken: 'test-room' }));
  await client.leave(roomId);
  assert.equal(writes, 1);
});

it('房主向直连成员立即推送，并串行备份最新快照', async (t) => {
  let release;
  const pendingBackup = new Promise((resolve) => {
    release = resolve;
  });
  const fixture = await start(t, {
    onBackup: (index) => (index === 1 ? pendingBackup : undefined),
  });
  const { sources, playback, rtcs, states, chronology, signals, backups, heartbeats, transport } =
    fixture;
  const [source] = sources;
  transport.publish({ track, playing: true, positionMs: 5320 });
  source.emit('ready', ready(hostConnection, snapshot(10)));
  await until(() => signals.length === 1 && backups.length === 1);
  assert.deepEqual(chronology.slice(0, 2), ['state', 'playback']);
  assert.equal(states[0].isHost, true);
  assert.equal(playback[0].version, 10);
  assert.deepEqual(heartbeats, [roomId]);
  assert.equal(signals[0].value.type, 'offer');
  assert.equal(signals[0].receiver, guestConnection);
  assert.equal(backups[0].value.version, 11);
  rtcs[0].channel.open();
  assert.equal(states.at(-1).status, 'direct');
  assert.equal(rtcs[0].channel.sent[0].playback.version, 11);
  transport.publish({ track, playing: false, positionMs: 6000 });
  assert.equal(backups.length, 1);
  assert.equal(rtcs[0].channel.sent[1].playback.playing, false);
  release();
  await until(() => backups.length === 2);
  assert.equal(backups[1].value.version, 12);
  assert.equal(backups[1].value.positionMs, 6000);
});

it('房主断线后只由新连接重发未确认快照，忽略旧事件及旧请求', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const oldWrite = new Promise((resolve) => {
    release = resolve;
  });
  const fixture = await start(t, { onBackup: (index) => (index === 1 ? oldWrite : undefined) });
  const { sources, playback, states, backups, transport } = fixture;
  const [source] = sources;
  source.emit('ready', ready(hostConnection, snapshot(3), [peers[0]]));
  transport.publish({ track, playing: true, positionMs: 8000 });
  assert.equal(backups[0].value.version, 4);
  source.emit('error');
  assert.equal(states.at(-1).status, 'reconnecting');
  assert.equal(source.closed, true);
  assert.equal(backups[0].signal.aborted, true);
  transport.publish({ track, playing: true, positionMs: 9000 });
  source.emit('closed', { reason: 'connection-replaced' });
  assert.deepEqual(fixture.ended, []);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(sources.length, 2);
  sources[1].emit(
    'ready',
    ready(reconnected, snapshot(3), [{ userId: 1, connectionId: reconnected }]),
  );
  release();
  await new Promise(setImmediate);
  assert.equal(backups.length, 2);
  assert.deepEqual(backups[1].value, {
    track,
    anchorTimeMs: serverTimeMs,
    version: 5,
    playing: true,
    positionMs: 9000,
  });
  assert.equal(backups[1].id, reconnected);
  assert.equal(playback.length, 1);
  assert.deepEqual(fixture.errors, []);
});
