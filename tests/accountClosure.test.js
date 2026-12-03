const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { afterEach, beforeEach, describe, it } = require('node:test');
const bcrypt = require('bcrypt');
const request = require('supertest');
const sharp = require('sharp');
const { generateSync } = require('otplib');
const { createApp } = require('../src/app');
const { createDatabase, initializeSchema } = require('../src/db/database');
const { uploadedMusicTable } = require('../src/db/localMusicSchema');
const { createUser } = require('../src/db/users');
const { wave } = require('./e2e/fixtures');

const ORIGIN = 'http://localhost:3000';
const URL = '/api/me/account';
const PASSWORD = 'Isolated-closure-1!';
const credentials = (extra = {}) => ({
  accountId: 1,
  password: PASSWORD,
  confirmation: true,
  ...extra,
});
const logger = { info() {}, warn() {}, error() {} };

describe('永久注销账号', () => {
  let directory, app, server, db, member, other, now, passwordHash, image;

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omc-account-closure-'));
    now = 1800000000000;
    image = await sharp({
      create: { width: 12, height: 12, channels: 3, background: '#b79974' },
    })
      .png()
      .toBuffer();
    app = createApp({
      databasePath: path.join(directory, 'isolated.sqlite'),
      sessionSecret: 'isolated-account-closure',
      localMusic: {
        storageRoot: path.join(directory, 'storage'),
        metadataReader: async () => ({
          container: 'WAVE',
          durationMs: 60000,
          picture: { mimeType: 'image/png', data: image },
        }),
      },
      neteaseService: {},
      twoFactor: { encryptionKey: Buffer.alloc(32, 7).toString('base64'), now: () => now },
      security: { publicOrigin: ORIGIN, csrfEnabled: true, rateLimitEnabled: true, logger },
      mail: { env: {} },
    });
    db = app.locals.database;
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    passwordHash = await bcrypt.hash(PASSWORD, 4);
    member = user('member');
    other = user('other');
  });
  afterEach(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db?.open) db.close();
    app?.locals.listeningRooms.close();
    app?.locals.sessionStore.stopInterval?.();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function user(name, role = 'user') {
    return createUser(db, {
      email: `${name}@example.test`,
      nickname: name,
      passwordHash,
      role,
      mustChangePassword: false,
    });
  }
  const client = () => request.agent(server);
  const csrf = async (agent) =>
    (await agent.get('/api/security/csrf-token').expect(200)).body.csrfToken;
  async function signIn(agent, account) {
    const token = await csrf(agent);
    return agent
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ email: account.email, password: PASSWORD });
  }
  async function close(agent, body = credentials()) {
    const token = await csrf(agent);
    return agent.delete(URL).set('Origin', ORIGIN).set('X-CSRF-Token', token).send(body);
  }

  it('注销本账号与两台会话，保留歌曲、封面和其他成员的歌单引用', async () => {
    const owner = client(),
      device = client(),
      friend = client();
    assert.equal((await signIn(owner, member)).status, 200);
    assert.equal((await signIn(device, member)).status, 200);
    assert.equal((await signIn(friend, other)).status, 200);
    const uploadToken = await csrf(owner);
    const uploaded = await owner
      .post('/api/local/music')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', uploadToken)
      .field('title', '注销后保留')
      .field('artist', '合成歌手')
      .attach('file', wave(), { filename: 'retained.wav', contentType: 'audio/wav' })
      .expect(201);
    const { id, sourceId, streamUrl, coverUrl } = uploaded.body.track;
    const original = db
      .prepare('SELECT file_path, cover_path FROM uploaded_music WHERE id = ?')
      .get(id);
    assert.ok(original.cover_path);
    db.prepare('INSERT INTO download_logs (music_id, user_id) VALUES (?, ?), (?, ?)').run(
      id,
      member.id,
      id,
      other.id,
    );
    for (const account of [member, other]) {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO user_playlists (owner_user_id, name) VALUES (?, ?)')
        .run(account.id, '共享曲目引用');
      db.prepare(
        "INSERT INTO user_playlist_tracks (playlist_id, source, source_id, position) VALUES (?, 'local', ?, 0)",
      ).run(lastInsertRowid, sourceId);
    }
    const otherPlaylist = db
      .prepare('SELECT id FROM user_playlists WHERE owner_user_id = ?')
      .get(other.id).id;
    const ownApplication = db
      .prepare("INSERT INTO access_requests (email, nickname, status) VALUES (?, ?, 'approved')")
      .run(member.email, member.nickname).lastInsertRowid;
    db.prepare('INSERT INTO access_workflow (application_id, activated_at) VALUES (?, 1)').run(
      ownApplication,
    );
    db.prepare(
      "INSERT INTO access_tokens (application_id, purpose, digest, expires_at, created_at) VALUES (?, 'activate', 'fixture-token', 999, 1)",
    ).run(ownApplication);
    db.prepare(
      "INSERT INTO access_mail_jobs (application_id, kind, token_id, subject, message_id, next_at, started_at, created_at) VALUES (?, 'activate', 1, '隔离邮件', 'isolated', 1, 1, 1)",
    ).run(ownApplication);
    db.prepare('INSERT INTO access_requests (email, nickname, reviewed_by) VALUES (?, ?, ?)').run(
      other.email,
      other.nickname,
      member.id,
    );
    db.prepare(
      "INSERT INTO user_profiles (user_id, avatar_data, avatar_version) VALUES (?, ?, 'fixture')",
    ).run(member.id, image);
    db.prepare("INSERT INTO password_reset_tokens VALUES ('isolated-token', ?, 0, 999, 0)").run(
      member.id,
    );
    const { room } = app.locals.listeningRooms.create(member);
    assert.equal(app.locals.listeningRooms.get(room.id, member.id).hostId, member.id);

    await owner.delete(URL).send(credentials()).expect(403);
    assert.equal((await close(client())).status, 401);
    assert.equal((await close(owner, credentials({ confirmation: false }))).status, 400);
    assert.equal((await close(owner, credentials({ password: 'wrong' }))).status, 401);
    assert.equal((await close(owner, credentials({ accountId: other.id }))).status, 409);
    const attempts = await Promise.all([
      close(owner, credentials({ userId: other.id })),
      close(device),
    ]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [204, 401]);
    const response = attempts.find(({ status }) => status === 204);
    assert.ok(
      response.headers['set-cookie'].some((cookie) => cookie.startsWith('open_music_club.sid=;')),
    );
    assert.equal((await owner.get('/api/auth/me')).body.authenticated, false);
    await device.get('/api/protected').expect(401);
    assert.equal((await signIn(device, member)).status, 401);
    await friend.get('/api/protected').expect(200);

    assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(member.id), undefined);
    for (const [table, ownerColumn] of [
      ['user_playlists', 'owner_user_id'],
      ['user_profiles', 'user_id'],
      ['password_reset_tokens', 'user_id'],
      ['download_logs', 'user_id'],
    ])
      assert.equal(
        db.prepare(`SELECT 1 FROM ${table} WHERE ${ownerColumn} = ?`).get(member.id),
        undefined,
      );
    for (const table of ['access_workflow', 'access_tokens', 'access_mail_jobs']) {
      assert.equal(
        db.prepare(`SELECT 1 FROM ${table} WHERE application_id = ?`).get(ownApplication),
        undefined,
      );
    }
    assert.equal(
      db.prepare('SELECT reviewed_by FROM access_requests WHERE email = ?').get(other.email)
        .reviewed_by,
      null,
    );
    assert.throws(() => app.locals.listeningRooms.heartbeat(room.id, member.id), /房间不存在/);
    const preserved = await friend.get(`/api/me/playlists/${otherPlaylist}`).expect(200);
    assert.equal(preserved.body.tracks[0].sourceId, sourceId);
    assert.equal(preserved.body.tracks[0].uploadedBy, null);
    await friend.get(streamUrl).set('Range', 'bytes=0-43').expect(206);
    await friend.get(coverUrl).expect(200);
    assert.deepEqual(
      db.prepare('SELECT file_path, cover_path FROM uploaded_music WHERE id = ?').get(id),
      original,
    );
    assert.equal(
      db.prepare('SELECT user_id FROM download_logs WHERE music_id = ?').get(id).user_id,
      other.id,
    );
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  });

  it('最后一位管理员可自助注销，必须提供新的认证器验证码', async () => {
    const admin = user('admin', 'admin');
    const actor = client();
    const factor = app.locals.twoFactor;
    const { secret } = factor.setup(admin, 'isolated-seed');
    const currentCode = () => generateSync({ secret, epoch: now / 1000 });
    assert.ok(factor.confirm(admin.id, 'isolated-seed', currentCode()));
    assert.equal((await signIn(actor, admin)).body.requiresTwoFactor, true);
    await actor.get('/api/admin/test').expect(401);
    now += 30000;
    const factorToken = await csrf(actor);
    await actor
      .post('/api/auth/2fa/verify')
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', factorToken)
      .send({ code: currentCode() })
      .expect(200);
    await actor.get('/api/admin/test').expect(200);
    const profile = await actor.get(URL).expect(200);
    assert.deepEqual(profile.body, { id: admin.id, email: admin.email, requiresTwoFactor: true });
    assert.equal((await close(actor, credentials({ accountId: admin.id }))).status, 400);
    assert.equal(
      (await close(actor, credentials({ accountId: admin.id, code: currentCode() }))).status,
      401,
    );
    now += 30000;
    assert.equal(
      (await close(actor, credentials({ accountId: admin.id, code: currentCode() }))).status,
      204,
    );
    assert.equal(
      db.prepare("SELECT count(*) AS total FROM users WHERE role = 'admin'").get().total,
      0,
    );
    assert.equal(factor.state(admin.id), undefined);
    await actor.get('/api/admin/test').expect(401);
  });

  it('删除失败时整个事务回滚，账号和审核记录可继续使用', async () => {
    const actor = client();
    assert.equal((await signIn(actor, member)).status, 200);
    db.prepare('INSERT INTO access_requests (email, nickname) VALUES (?, ?)').run(
      member.email,
      member.nickname,
    );
    db.exec(
      "CREATE TRIGGER reject_closure BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'fixture-private-detail'); END",
    );
    const failure = await close(actor);
    assert.equal(failure.status, 500);
    assert.doesNotMatch(failure.text, /fixture-private-detail/);
    assert.ok(db.prepare('SELECT id FROM access_requests WHERE email = ?').get(member.email));
    await actor.get('/api/protected').expect(200);
  });
});

it('旧音乐表迁移保留下载外键和曲目自增序列，注销时只清空上传者', () => {
  const db = createDatabase(':memory:');
  try {
    initializeSchema(db);
    db.pragma('foreign_keys = OFF');
    db.exec('DROP TABLE uploaded_music;');
    db.exec(
      uploadedMusicTable('uploaded_music').replace(
        'uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL',
        'uploader_id INTEGER NOT NULL REFERENCES users(id)',
      ),
    );
    db.pragma('foreign_keys = ON');
    const uploader = createUser(db, {
      email: 'uploader@example.test',
      nickname: '上传者',
      passwordHash: 'test',
    });
    const listener = createUser(db, {
      email: 'listener@example.test',
      nickname: '听众',
      passwordHash: 'test',
    });
    const upload = (id, file) =>
      db
        .prepare(
          `INSERT INTO uploaded_music
      (id,title,artist,original_filename,stored_filename,file_path,mime_type,file_size,duration_ms,uploader_id)
      VALUES (?, '音乐','歌手',?, ?, ?, 'audio/wav',1,1,?)`,
        )
        .run(id, file, file, file, uploader.id);
    upload(4, 'kept.wav');
    upload(40, 'deleted.wav');
    db.prepare('DELETE FROM uploaded_music WHERE id = 40').run();
    db.prepare('INSERT INTO download_logs (music_id, user_id) VALUES (4, ?)').run(listener.id);

    initializeSchema(db);
    initializeSchema(db);
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.prepare('SELECT music_id FROM download_logs').get().music_id, 4);
    assert.equal(upload(null, 'next.wav').lastInsertRowid, 41);
    db.prepare('DELETE FROM users WHERE id = ?').run(uploader.id);
    assert.deepEqual(db.prepare('SELECT id, uploader_id FROM uploaded_music ORDER BY id').all(), [
      { id: 4, uploader_id: null },
      { id: 41, uploader_id: null },
    ]);
  } finally {
    db.close();
  }
});
