const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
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
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    app.locals.listeningRooms.close();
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
    return { send, getCsrf, login, remember };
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
});
