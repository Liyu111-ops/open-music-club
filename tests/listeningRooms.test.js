const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { afterEach, beforeEach, describe, it } = require('node:test');
const bcrypt = require('bcrypt');
const session = require('express-session');
const { MemoryStore: RateLimitMemoryStore } = require('express-rate-limit');
const { generateSync } = require('otplib');
const request = require('supertest');
const { createApp } = require('../src/app');
const { createUser } = require('../src/db/users');
const { createListeningRoomService } = require('../src/services/listeningRoom.service');

const ROOT = '/api/listening-rooms';
const ORIGIN = 'https://music.example.com';
const PASSWORD = '房间测试账号密码';
const INITIAL_TIME = 1_800_000_000_000;

function subscribe(server, route, cookie) {
  return new Promise((resolve, reject) => {
    const connection = http.get(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: route,
        agent: false,
        headers: {
          Accept: 'text/event-stream',
          Cookie: cookie,
          Origin: ORIGIN,
          'X-Forwarded-Proto': 'https',
        },
      },
      (response) => {
        const emitter = new EventEmitter();
        const events = [];
        let pending = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          pending += chunk;
          const frames = pending.split('\n\n');
          pending = frames.pop();
          for (const frame of frames) {
            if (frame.startsWith(':')) continue;
            const [event, data] = frame.split('\n');
            events.push({ name: event.slice(7), data: JSON.parse(data.slice(6)) });
          }
          emitter.emit('frame');
        });
        response.on('close', () => emitter.emit('frame'));
        resolve({
          status: response.statusCode,
          headers: response.headers,
          events,
          close: () => connection.destroy(),
          async event(name, predicate = () => true) {
            const signal = AbortSignal.timeout(3000);
            for (;;) {
              const matched = events.find((event) => event.name === name && predicate(event.data));
              if (matched) return matched.data;
              if (response.destroyed) throw new Error(`事件流提前关闭，未收到 ${name}`);
              await once(emitter, 'frame', { signal });
            }
          },
        });
      },
    );
    connection.on('error', reject);
  });
}

function openRoomAtFixedTime(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: INITIAL_TIME });
  const service = createListeningRoomService();
  t.after(() => service.close());
  const host = { id: 1, nickname: '房主' };
  const guest = { id: 2, nickname: '听众' };
  const { room, invite } = service.create(host);
  return { service, host, guest, id: room.id, invite, tick: (ms) => t.mock.timers.tick(ms) };
}

describe('一起听歌房间计时', () => {
  it('确认失联后保留 60 秒，房主在截止前恢复可重新续期', (t) => {
    const { service, host, guest, id, invite, tick } = openRoomAtFixedTime(t);
    service.join(id, invite.token, guest);
    tick(29_999);
    assert.equal(service.get(id, guest.id).hostOnline, true);
    tick(1);
    assert.equal(service.get(id, guest.id).hostOnline, false);
    assert.equal(Date.parse(service.get(id, guest.id).hostReconnectUntil) - Date.now(), 60_000);
    assert.throws(() => service.heartbeat(id, guest.id), { status: 403 });
    tick(59_999);
    assert.equal(service.heartbeat(id, host.id).hostOnline, true);
    tick(1);
    assert.deepEqual(service.get(id, guest.id).members, [host, guest]);
    tick(89_999);
    assert.throws(() => service.heartbeat(id, host.id), { status: 404 });
    assert.throws(() => service.get(id, guest.id), { status: 404 });
    assert.notEqual(service.create(host).room.id, id);
    assert.notEqual(service.create(guest).room.id, id);
  });

  it('在线房间的邀请在 30 分钟整失效，已加入席位继续有效', (t) => {
    const { service, host, guest, id, invite, tick } = openRoomAtFixedTime(t);
    assert.equal(Date.parse(invite.expiresAt) - Date.now(), 30 * 60_000);
    for (let step = 0; step < 60; step++) {
      tick(step === 59 ? 29_999 : 30_000);
      service.heartbeat(id, host.id);
    }
    service.join(id, invite.token, guest);
    tick(1);
    assert.throws(() => service.join(id, invite.token, { id: 3 }), { status: 404 });
    assert.deepEqual(service.get(id, guest.id).members, [host, guest]);
    const next = service.rotateInvite(id, host.id);
    assert.equal(Date.parse(next.expiresAt) - Date.now(), 30 * 60_000);
    assert.equal(service.join(id, next.token, { id: 3, nickname: '新听众' }).members.length, 3);
  });

  it('关停清理房间、成员索引和旧房主计时器', (t) => {
    const { service, host, guest, id, invite, tick } = openRoomAtFixedTime(t);
    service.join(id, invite.token, guest);
    tick(5_000);
    service.close();
    service.close();
    assert.throws(() => service.get(id, host.id), { status: 404 });
    assert.throws(() => service.join(id, invite.token, guest), { status: 404 });
    const { room } = service.create(host);
    service.create(guest);
    tick(85_000);
    assert.equal(service.get(room.id, host.id).id, room.id);
  });

  it('向持续连接报告房主离线、恢复以及恢复期耗尽', (t) => {
    const { service, host, guest, id, invite, tick } = openRoomAtFixedTime(t);
    service.join(id, invite.token, guest);
    const statuses = [];
    const closed = [];
    service.subscribe(
      id,
      { userId: guest.id, sessionId: '测试会话' },
      {
        send: (event, { room }) => statuses.push([event, room.hostOnline]),
        close: (reason) => closed.push(reason),
      },
    );
    tick(30_000);
    service.heartbeat(id, host.id);
    tick(30_000);
    tick(60_000);
    assert.deepEqual(statuses, [
      ['ready', true],
      ['room', false],
      ['room', true],
      ['room', false],
    ]);
    assert.deepEqual(closed, ['room-ended']);
  });
});

describe('一起听歌房间 API', () => {
  let app, server, directory, users, logs, sessionStore;

  async function startApp(rateLimits) {
    const instance = createApp({
      databasePath: path.join(directory, 'test.sqlite'),
      sessionSecret: 'listening-room-test-session',
      neteaseService: {},
      infrastructure: {
        sessionStore,
        createRateLimitStore: () => new RateLimitMemoryStore(),
      },
      localMusic: { storageRoot: path.join(directory, 'music') },
      security: {
        production: true,
        publicOrigin: ORIGIN,
        trustProxyHops: 1,
        rateLimits,
        logger: { error: (entry) => logs.push(entry) },
      },
      mail: { env: {} },
      twoFactor: { encryptionKey: Buffer.alloc(32, 6).toString('base64') },
    });
    app = instance;
    // 并发加入同一个隔离回环服务，避免临时监听提前关闭。
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }

  async function stopApp() {
    app.locals.listeningRooms.close();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    app.locals.database.close();
    server = null;
  }

  function client() {
    let cookie, csrf;
    function send(method, route) {
      const operation = request(server)
        [method](route)
        .set('X-Forwarded-Proto', 'https')
        .set('Origin', ORIGIN);
      if (cookie) operation.set('Cookie', cookie);
      if (csrf) operation.set('X-CSRF-Token', csrf);
      return operation;
    }
    function remember(response) {
      cookie = response.headers['set-cookie']?.[0]?.split(';')[0] || cookie;
    }
    async function getCsrf() {
      const response = await send('get', '/api/security/csrf-token').expect(200);
      csrf = response.body.csrfToken;
      remember(response);
    }
    async function login(user) {
      await getCsrf();
      const response = await send('post', '/api/auth/login')
        .send({ email: user.email, password: PASSWORD })
        .expect(200);
      remember(response);
      await getCsrf();
      return response.body;
    }
    return {
      send,
      getCsrf,
      login,
      remember,
      subscribe: (route) => subscribe(server, route, cookie),
    };
  }

  async function loggedIn(user) {
    const member = client();
    const login = await member.login(user);
    assert.equal(login.user.id, user.id);
    return member;
  }

  async function createRoom(host) {
    return (await host.send('post', ROOT).expect(201).expect('Cache-Control', 'private, no-store'))
      .body;
  }

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'open-music-listening-room-'));
    logs = [];
    sessionStore = new session.MemoryStore();
    await startApp();
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    users = Array.from({ length: 6 }, (_, index) =>
      createUser(app.locals.database, {
        email: `member-${index}@example.com`,
        nickname: `听众 ${index}`,
        passwordHash,
        mustChangePassword: false,
      }),
    );
  });

  afterEach(async () => {
    if (server) await stopApp();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('只有已登录同源会话能创建房间，快照只提供成员所需信息', async () => {
    const anonymous = client();
    await anonymous.getCsrf();
    await anonymous.send('post', ROOT).expect(401);
    await anonymous.send('get', `${ROOT}/current`).expect(401);
    const host = await loggedIn(users[0]);
    await host.send('get', `${ROOT}/current`).expect(200, { success: true, room: null });
    await request(server).get(ROOT).expect(308).expect('Location', `${ORIGIN}${ROOT}`);
    await host.send('post', ROOT).set('Origin', 'https://other.example.com').expect(403);
    await host.send('post', ROOT).unset('X-CSRF-Token').expect(403);
    const { room, invite } = await createRoom(host);
    assert.match(invite.token, /^[\w-]{43}$/);
    assert.deepEqual(room, {
      id: room.id,
      hostId: users[0].id,
      hostOnline: true,
      hostReconnectUntil: null,
      members: [{ id: users[0].id, nickname: users[0].nickname }],
    });
    await host.send('get', `${ROOT}/${room.id}`).expect(200, { success: true, room });
    const beforeClock = Date.now();
    const clock = await host.send('get', `${ROOT}/${room.id}/clock`).expect(200);
    assert.ok(beforeClock <= clock.body.serverTimeMs && clock.body.serverTimeMs <= Date.now());
    await anonymous.send('get', `${ROOT}/${room.id}/clock`).expect(401);
    await host.send('post', ROOT).expect(409);
    const retry = await loggedIn(users[0]);
    await retry.send('get', `${ROOT}/current`).expect(200, { success: true, room });
  });

  it('并发加入最多占 5 个席位，同账号的另一个会话复用席位', async () => {
    const [host, ...guests] = await Promise.all(users.map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    const results = await Promise.all(
      guests.map((member) => member.send('post', `${url}/join`).send({ token: invite.token })),
    );
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 200, 200, 200, 409]);
    const guestIndex = results.findIndex(({ status }) => status === 200);
    const rejectedIndex = results.findIndex(({ status }) => status === 409);
    const secondTab = await loggedIn(users[guestIndex + 1]);
    const replay = await secondTab
      .send('post', `${url}/join`)
      .send({ token: invite.token })
      .expect(200);
    assert.equal(new Set(replay.body.room.members.map(({ id }) => id)).size, 5);
    await guests[rejectedIndex].send('get', url).expect(404);
    await guests[guestIndex].send('delete', `${url}/members/me`).expect(204);
    await secondTab.send('get', url).expect(404);
    await guests[rejectedIndex]
      .send('post', `${url}/join`)
      .send({ token: invite.token })
      .expect(200);
  });

  it('邀请轮换立即撤销旧凭证，已加入成员保持访问且无法执行房主操作', async () => {
    const [host, guest, outsider] = await Promise.all(users.slice(0, 3).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    const missing = await outsider.send('get', `${ROOT}/00000000-0000-4000-8000-000000000000`);
    const forbidden = await outsider.send('get', url).expect(404);
    await outsider.send('get', `${url}/clock`).expect(404);
    assert.equal(forbidden.body.message, missing.body.message);
    await outsider.send('delete', `${url}/members/me`).expect(404);
    await guest.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    await guest.send('post', `${url}/invite`).expect(403);
    await guest.send('post', `${url}/heartbeat`).expect(403);
    await guest.send('post', ROOT).expect(409);
    const rotated = await host.send('post', `${url}/invite`).expect(200);
    assert.notEqual(rotated.body.invite.token, invite.token);
    await outsider.send('post', `${url}/join`).send({ token: invite.token }).expect(404);
    const snapshot = await guest.send('get', url).expect(200);
    assert.equal(snapshot.body.room.members.length, 2);
    assert.doesNotMatch(snapshot.text, /@example\.com|invite|token/);
    await outsider
      .send('post', `${url}/join`)
      .send({ token: rotated.body.invite.token })
      .expect(200);
    await host.send('post', `${url}/heartbeat`).expect(200);
    await host.send('delete', `${url}/members/me`).expect(204);
    await guest.send('get', url).expect(404);
    await outsider
      .send('post', `${url}/join`)
      .send({ token: rotated.body.invite.token })
      .expect(404);
    await createRoom(guest);
  });

  it('注销、停用账号和待验证 2FA 不能继续访问房间', async () => {
    const [host, guest, disabled] = await Promise.all(users.slice(0, 3).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    for (const member of [guest, disabled]) {
      await member.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    }
    const setup = await guest.send('post', '/api/auth/2fa/setup').send({ password: PASSWORD });
    assert.equal(setup.status, 200);
    const confirmed = await guest
      .send('post', '/api/auth/2fa/confirm')
      .send({ code: generateSync({ secret: setup.body.secret }) })
      .expect(200);
    guest.remember(confirmed);
    await guest.getCsrf();
    await guest.send('get', url).expect(200);
    await guest.send('post', '/api/auth/logout').expect(200);
    await guest.send('get', url).expect(401);
    assert.equal((await guest.login(users[1])).requiresTwoFactor, true);
    await guest.send('get', url).expect(401);
    await guest.send('post', `${url}/join`).send({ token: invite.token }).expect(401);
    app.locals.database
      .prepare("UPDATE users SET status = 'disabled' WHERE id = ?")
      .run(users[2].id);
    await disabled.send('get', url).expect(401);
  });

  it('加入限流按账号隔离，房间读取和其他账号可继续使用', async () => {
    await stopApp();
    await startApp({ listeningRoomJoin: { limit: 2 } });
    const [host, first, second] = await Promise.all(users.slice(0, 3).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    for (const token of ['无效', 'x'.repeat(43)]) {
      await first
        .send('post', `${url}/join`)
        .send({ token })
        .expect(token.length === 43 ? 404 : 400);
    }
    await first
      .send('post', `${url}/join`)
      .send({ token: invite.token })
      .expect(429)
      .expect('Retry-After', /\d+/);
    await second.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    await second.send('get', url).expect(200);
    await host.send('get', url).expect(200);
  });

  it('非法输入和异常响应不回显邀请凭证，应用日志也对房间路径脱敏', async (t) => {
    const [host, guest] = await Promise.all(users.slice(0, 2).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}/join`;
    await guest
      .send('post', url)
      .send({ token: [invite.token] })
      .expect(400);
    await guest.send('post', `${url}?token=${invite.token}`).expect(400);
    const invalid = await guest
      .send('post', `${ROOT.toUpperCase()}/${invite.token}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ token: invite.token }).slice(0, -1))
      .expect(400);
    t.mock.method(app.locals.listeningRooms, 'join', () => {
      throw new Error(`内部信息 ${invite.token}`);
    });
    const failure = await guest.send('post', url).send({ token: invite.token }).expect(500);
    assert.deepEqual(failure.body, {
      success: false,
      message: '服务器内部错误',
      requestId: failure.headers['x-request-id'],
    });
    assert.equal(invalid.text.includes(invite.token), false);
    assert.equal(JSON.stringify(logs).includes(invite.token), false);
    assert.deepEqual(
      logs.map(({ path }) => path),
      [ROOT, ROOT],
    );
  });

  it('实例重启仍可使用原登录会话，旧房间和邀请失效', async () => {
    const [host, guest] = await Promise.all(users.slice(0, 2).map(loggedIn));
    const { room, invite } = await createRoom(host);
    await stopApp();
    await startApp();
    await host.send('get', '/api/protected').expect(200);
    await host.send('get', `${ROOT}/current`).expect(200, { success: true, room: null });
    await host.send('get', `${ROOT}/${room.id}`).expect(404);
    await guest.send('post', `${ROOT}/${room.id}/join`).send({ token: invite.token }).expect(404);
    assert.notEqual((await createRoom(host)).room.id, room.id);
  });

  async function openStream(member, url) {
    const stream = await member.subscribe(`${url}/events`);
    assert.equal(stream.status, 200);
    assert.match(stream.headers['content-type'], /^text\/event-stream/);
    assert.match(stream.headers['cache-control'], /no-store/);
    assert.equal(stream.headers['x-accel-buffering'], 'no');
    assert.equal(stream.headers['set-cookie'], undefined);
    return { stream, ready: await stream.event('ready') };
  }

  it('信令只投递给本房间指定连接，拒绝跨房间、成员互发及旧连接', async () => {
    const [host, guest, anotherGuest, outsider] = await Promise.all(
      users.slice(0, 4).map(loggedIn),
    );
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    await client().send('get', `${url}/events`).expect(401);
    await outsider.send('get', `${url}/events`).set('Accept', 'text/event-stream').expect(404);
    await host.send('head', `${url}/events`).expect(405);
    await guest.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    await anotherGuest.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    const first = await openStream(host, url);
    const second = await openStream(guest, url);
    await guest.send('get', `${url}/events`).set('Accept', 'text/html,*/*').expect(406);
    await guest
      .send('get', `${url}/events`)
      .set('Accept', 'text/event-stream')
      .set('Origin', 'https://other.example.com')
      .expect(403);
    const third = await openStream(anotherGuest, url);
    const { room: otherRoom } = await createRoom(outsider);
    const other = await openStream(outsider, `${ROOT}/${otherRoom.id}`);
    const offer = {
      connectionId: first.ready.connectionId,
      targetConnectionId: second.ready.connectionId,
      negotiationId: randomUUID(),
      type: 'offer',
      sdp: `v=0\r\na=${'x'.repeat(20_000)}\r\n`,
    };
    await host.send('post', `${url}/signals`).unset('X-CSRF-Token').send(offer).expect(403);
    await host
      .send('post', `${url}/signals`)
      .send({ ...offer, sdp: '密钥' })
      .expect(400);
    await host.send('post', `${url}/signals`).send(offer).expect(204);
    assert.deepEqual(await second.stream.event('signal'), {
      negotiationId: offer.negotiationId,
      type: 'offer',
      sdp: offer.sdp,
      fromUserId: users[0].id,
      fromConnectionId: offer.connectionId,
      targetConnectionId: offer.targetConnectionId,
    });
    const candidate = {
      candidate: 'candidate:1 1 udp 1 192.0.2.1 1234 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
      usernameFragment: null,
    };
    await guest
      .send('post', `${url}/signals`)
      .send({
        connectionId: second.ready.connectionId,
        targetConnectionId: first.ready.connectionId,
        negotiationId: offer.negotiationId,
        type: 'ice',
        candidates: [candidate],
      })
      .expect(204);
    assert.deepEqual((await first.stream.event('signal')).candidates, [candidate]);
    await guest
      .send('post', `${url}/signals`)
      .send({
        ...offer,
        connectionId: second.ready.connectionId,
        targetConnectionId: third.ready.connectionId,
      })
      .expect(403);
    await host
      .send('post', `${url}/signals`)
      .send({
        ...offer,
        targetConnectionId: other.ready.connectionId,
      })
      .expect(409);
    await outsider
      .send('post', `${url}/signals`)
      .send({
        ...offer,
        connectionId: other.ready.connectionId,
      })
      .expect(404);
    const oldHost = await loggedIn(users[0]);
    await oldHost.send('post', `${url}/signals`).send(offer).expect(409);
    const replacement = await openStream(guest, url);
    assert.equal((await second.stream.event('closed')).reason, 'connection-replaced');
    await host.send('post', `${url}/signals`).send(offer).expect(409);
    await host
      .send('post', `${url}/signals`)
      .send({
        ...offer,
        targetConnectionId: replacement.ready.connectionId,
      })
      .expect(204);
    await replacement.stream.event('signal');
    await third.stream.event('room', ({ peers }) =>
      peers.some(({ connectionId }) => connectionId === replacement.ready.connectionId),
    );
    assert.ok(third.stream.events.every(({ name }) => name !== 'signal'));
    await anotherGuest.send('delete', `${url}/members/me`).expect(204);
    assert.equal((await third.stream.event('closed')).reason, 'member-left');
    await host.send('delete', `${url}/members/me`).expect(204);
    assert.equal((await replacement.stream.event('closed')).reason, 'room-ended');
  });

  it('按版本备份房主的播放状态，仅向启用兜底的连接推送并支持重连', async () => {
    const [host, guest] = await Promise.all(users.slice(0, 2).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    const owner = await openStream(host, url);
    await guest.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
    const listener = await openStream(guest, url);
    const state = {
      track: { source: 'local', sourceId: '42' },
      playing: true,
      positionMs: 9500,
      anchorTimeMs: owner.ready.serverTimeMs,
      version: 3,
    };
    const publish = (entry) =>
      host.send('put', `${url}/playback`).send({
        connectionId: owner.ready.connectionId,
        ...entry,
      });
    const fallback = (enabled) =>
      guest.send('put', `${url}/fallback`).send({
        enabled,
        connectionId: listener.ready.connectionId,
      });
    await guest
      .send('put', `${url}/playback`)
      .send({
        ...state,
        connectionId: listener.ready.connectionId,
      })
      .expect(403);
    await publish({ ...state, track: { source: 'other', sourceId: '42' } }).expect(400);
    await publish({ ...state, anchorTimeMs: Date.now() + 60_000 }).expect(400);
    assert.deepEqual((await publish(state).expect(200)).body.playback, state);
    await publish({ ...state, version: 2 }).expect(409);
    await publish({ ...state, positionMs: 9 }).expect(409);
    await fallback(true).expect(204);
    assert.deepEqual((await listener.stream.event('playback')).playback, state);
    await publish(state).expect(200);
    const next = { ...state, version: 4, track: { source: 'netease', sourceId: '42' } };
    await publish(next).expect(200);
    await listener.stream.event('playback', ({ playback }) => playback.version === 4);
    assert.equal(listener.stream.events.filter(({ name }) => name === 'playback').length, 2);
    await fallback(false).expect(204);
    const paused = { ...next, version: 5, playing: false };
    await publish(paused).expect(200);
    const reopened = await openStream(guest, url);
    assert.equal((await listener.stream.event('closed')).reason, 'connection-replaced');
    assert.equal(listener.stream.events.filter(({ name }) => name === 'playback').length, 2);
    assert.deepEqual(reopened.ready.playback, paused);
    await fallback(true).expect(409);
    app.locals.listeningRooms.close();
    assert.equal((await reopened.stream.event('closed')).reason, 'server-shutdown');
  });

  it('空闲心跳撤销已注销的连接，发送前复查停用账号和 2FA 版本', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const [host, guest, disabled, changed] = await Promise.all(users.slice(0, 4).map(loggedIn));
    const { room, invite } = await createRoom(host);
    const url = `${ROOT}/${room.id}`;
    const [loggedOutStream, disabledStream, changedStream] = await Promise.all(
      [guest, disabled, changed].map(async (member) => {
        await member.send('post', `${url}/join`).send({ token: invite.token }).expect(200);
        return openStream(member, url);
      }),
    );
    await guest.send('post', '/api/auth/logout').expect(200);
    await guest.send('get', url).expect(401);
    t.mock.timers.tick(10_000);
    assert.equal((await loggedOutStream.stream.event('closed')).reason, 'access-revoked');
    app.locals.database
      .prepare("UPDATE users SET status = 'disabled' WHERE id = ?")
      .run(users[2].id);
    const setup = await changed.send('post', '/api/auth/2fa/setup').send({ password: PASSWORD });
    await changed
      .send('post', '/api/auth/2fa/confirm')
      .send({ code: generateSync({ secret: setup.body.secret }) })
      .expect(200);
    const owner = await openStream(host, url);
    assert.equal((await disabledStream.stream.event('closed')).reason, 'access-revoked');
    assert.equal((await changedStream.stream.event('closed')).reason, 'access-revoked');
    await owner.stream.event('room', ({ peers }) => peers.length === 1);
    assert.equal(
      disabledStream.stream.events.some(
        ({ name, data }) =>
          name === 'room' && data.peers.some(({ userId }) => userId === users[0].id),
      ),
      false,
    );
    assert.equal(
      changedStream.stream.events.some(
        ({ name, data }) =>
          name === 'room' && data.peers.some(({ userId }) => userId === users[0].id),
      ),
      false,
    );
  });
});
