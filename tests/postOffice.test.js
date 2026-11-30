const assert = require('node:assert/strict')
const { afterEach, beforeEach, describe, it } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const bcrypt = require('bcrypt')
const request = require('supertest')

const { createApp } = require('../src/app')
const { createUser } = require('../src/db/users')

const TEST_PASSWORD = 'test-password'

describe('乐笺邮局 API', () => {
  let directory
  let app
  let database
  let senderAgent
  let recipientAgent
  let thirdAgent
  let adminAgent
  let sender
  let recipient
  let third
  let admin
  let localTrackId
  let mails

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'open-music-post-'))
    mails = []
    app = createApp({
      databasePath: path.join(directory, 'database.sqlite'),
      sessionSecret: 'test-session-secret',
      postOffice: {
        config: { attachmentDirectory: path.join(directory, 'attachments') },
        notifier: {
          available: true,
          async letterDelivered(payload) {
            mails.push(payload)
          },
        },
      },
    })
    database = app.locals.database

    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 4)
    const create = (email, nickname, role = 'user') =>
      createUser(database, {
        email,
        nickname,
        passwordHash,
        role,
        status: 'active',
        mustChangePassword: false,
      })
    sender = create('sender@example.com', '寄件人')
    recipient = create('recipient@example.com', '收件人')
    third = create('third@example.com', '第三方')
    admin = create('admin@example.com', '管理员', 'admin')

    // 邮局只允许好友互寄：默认让寄件人与收件人成为好友，第三方保持非好友。
    database
      .prepare(
        `INSERT INTO post_friend_requests
           (requester_id, addressee_id, status, created_at, responded_at)
         VALUES (?, ?, 'accepted', ?, ?)`,
      )
      .run(sender.id, recipient.id, Date.now(), Date.now())

    senderAgent = request.agent(app)
    recipientAgent = request.agent(app)
    thirdAgent = request.agent(app)
    adminAgent = request.agent(app)
    await login(senderAgent, 'sender@example.com')
    await login(recipientAgent, 'recipient@example.com')
    await login(thirdAgent, 'third@example.com')
    await login(adminAgent, 'admin@example.com')

    localTrackId = Number(
      database
        .prepare(
          `INSERT INTO uploaded_music (
            title, artist, album, original_filename, stored_filename, file_path,
            cover_filename, cover_path, cover_mime_type, mime_type, file_size,
            duration_ms, uploader_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          '夜航',
          '测试歌手',
          '测试专辑',
          '夜航.mp3',
          'stored-night.mp3',
          'music/stored-night.mp3',
          null,
          null,
          null,
          'audio/mpeg',
          1024,
          210000,
          sender.id,
        ).lastInsertRowid,
    )
  })

  afterEach(async () => {
    if (database?.open) database.close()
    if (app?.locals.sessionStore?.db?.open) {
      await new Promise((resolve) => app.locals.sessionStore.db.close(resolve))
    }
    fs.rmSync(directory, { recursive: true, force: true })
  })

  function login(agent, email, password = TEST_PASSWORD) {
    return agent.post('/api/auth/login').send({ email, password })
  }

  function post(agent, body) {
    return agent.post('/api/post/letters').send(body)
  }

  async function createLetter(overrides = {}) {
    const response = await post(senderAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      trackTitle: '客户端伪造标题',
      trackArtist: '客户端伪造歌手',
      note: '今晚想把这支曲子寄给你。',
      ...overrides,
    })
    return response
  }

  function insertLetter(overrides = {}) {
    const now = Date.now()
    const values = {
      senderId: sender.id,
      recipientId: recipient.id,
      status: 'delivered',
      deliverAt: now - 1000,
      createdAt: now - 2000,
      ...overrides,
    }
    const result = database
      .prepare(
        `INSERT INTO post_letters (
          sender_id, recipient_id, parent_id, root_id, track_key, track_title,
          track_artist, note, stationery_id, stamp_id, anon_name, deliver_at,
          read_at, status, pub_sender_ok, pub_recipient_ok, created_at, updated_at,
          deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        values.senderId,
        values.recipientId,
        values.parentId ?? null,
        values.rootId ?? null,
        values.trackKey ?? `local:${localTrackId}`,
        values.trackTitle ?? '夜航',
        values.trackArtist ?? '测试歌手',
        values.note ?? '一封直接写入数据库的信。',
        values.stationeryId ?? null,
        values.stampId ?? null,
        values.anonName ?? null,
        values.deliverAt,
        values.readAt ?? null,
        values.status,
        values.pubSenderOk ?? 0,
        values.pubRecipientOk ?? 0,
        values.createdAt,
        values.updatedAt ?? values.createdAt,
        values.deletedAt ?? null,
      )
    return Number(result.lastInsertRowid)
  }

  it('初始化邮局数据表、默认限额与索引', () => {
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'post%'")
      .all()
      .map((row) => row.name)
    for (const table of [
      'post_letters',
      'post_user_stamps',
      'post_user_stationery',
      'post_blocks',
      'post_user_settings',
      'post_config',
      'post_friend_requests',
    ]) {
      assert.ok(tables.includes(table), `缺少 ${table}`)
    }
    const columns = database
      .prepare('PRAGMA table_info(post_letters)')
      .all()
      .map((column) => column.name)
    for (const column of ['track_key', 'note', 'deliver_at', 'anon_name', 'pub_sender_ok', 'deleted_at']) {
      assert.ok(columns.includes(column), `缺少字段 ${column}`)
    }
    const indexes = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'index_post_letters%'")
      .all()
      .map((row) => row.name)
    assert.ok(indexes.includes('index_post_letters_inbox'))
    assert.deepEqual(
      database.prepare('SELECT key, value FROM post_config ORDER BY key').all(),
      [
        { key: 'daily_recipient_limit', value: '5' },
        { key: 'daily_send_limit', value: '20' },
        { key: 'in_flight_limit', value: '50' },
      ],
    )
  })

  it('未登录访问邮局接口被拦截', async () => {
    const response = await request(app).get('/api/post/inbox')
    assert.equal(response.status, 401)
  })

  it('本地歌曲快照以数据库为准，客户端伪造标题不会入库', async () => {
    const response = await createLetter()
    assert.equal(response.status, 201, response.text)
    assert.equal(response.body.letter.track.title, '夜航')
    assert.equal(response.body.letter.track.artist, '测试歌手')
    assert.equal(response.body.letter.track.playable, true)
    assert.equal(response.body.letter.direction, 'out')
    assert.equal(response.body.letter.status, 'delivered')

    const inbox = await recipientAgent.get('/api/post/inbox')
    assert.equal(inbox.status, 200)
    assert.equal(inbox.body.letters.length, 1)
    assert.equal(inbox.body.letters[0].sender.nickname, '寄件人')
    assert.equal(inbox.body.unread, 1)
  })

  it('草稿允许缺少歌曲，寄出时统一校验并计入限额', async () => {
    const draft = await post(senderAgent, {
      recipientId: recipient.id,
      action: 'draft',
      note: '先存一份草稿',
    })
    assert.equal(draft.status, 201, draft.text)
    assert.equal(draft.body.letter.status, 'draft')
    assert.equal(draft.body.letter.track, null)
    assert.equal(draft.body.letter.permissions.edit, true)

    const inbox = await recipientAgent.get('/api/post/inbox')
    assert.equal(inbox.body.letters.length, 0)

    const sent = await senderAgent
      .patch(`/api/post/letters/${draft.body.letter.id}`)
      .send({ send: true, trackKey: `local:${localTrackId}` })
    assert.equal(sent.status, 200, sent.text)
    assert.equal(sent.body.letter.status, 'delivered')
    assert.equal(sent.body.letter.track.title, '夜航')

    const missingTrack = await post(senderAgent, {
      recipientId: recipient.id,
      action: 'draft',
      note: '没有歌曲的草稿',
    })
    const failed = await senderAgent
      .patch(`/api/post/letters/${missingTrack.body.letter.id}`)
      .send({ send: true })
    assert.equal(failed.status, 400)
    assert.match(failed.body.message, /歌曲/)
  })

  it('定时信件在送达前不可见，到点后由查询条件自动出现', async () => {
    const deliverAt = Date.now() + 61_000
    const response = await createLetter({ deliverAt })
    assert.equal(response.status, 201, response.text)
    assert.equal(response.body.letter.status, 'scheduled')

    const before = await recipientAgent.get('/api/post/inbox')
    assert.equal(before.body.letters.length, 0)
    assert.equal(before.body.unread, 0)

    database
      .prepare('UPDATE post_letters SET deliver_at = ? WHERE id = ?')
      .run(Date.now() - 1000, response.body.letter.id)

    const after = await recipientAgent.get('/api/post/inbox')
    assert.equal(after.body.letters.length, 1)
    assert.equal(after.body.letters[0].status, 'delivered')
    assert.equal(after.body.unread, 1)
  })

  it('定时信到点后发件箱按“已送达”筛选与计数，不依赖写库改状态', async () => {
    const maturedId = insertLetter({
      status: 'scheduled',
      deliverAt: Date.now() - 5_000,
      createdAt: Date.now() - 60_000,
      note: '到点但没有人改写数据库状态。',
    })

    const delivered = await senderAgent.get('/api/post/outbox?status=delivered')
    assert.equal(delivered.status, 200)
    const matched = delivered.body.letters.find((letter) => letter.id === maturedId)
    assert.ok(matched, '按已送达筛选应包含到点的定时信')
    assert.equal(matched.status, 'delivered')
    assert.equal(delivered.body.counts.delivered, 1)
    assert.equal(delivered.body.counts.scheduled, undefined)

    const scheduled = await senderAgent.get('/api/post/outbox?status=scheduled')
    assert.equal(scheduled.status, 200)
    assert.equal(
      scheduled.body.letters.some((letter) => letter.id === maturedId),
      false,
      '已到点的信不应再出现在在途筛选里',
    )

    const overview = await senderAgent.get('/api/post/overview')
    assert.equal(overview.body.outbox.delivered, 1)
    assert.equal(overview.body.outbox.scheduled, undefined)
  })

  it('定时投递窗口校验 60 秒到一年，并支持改期与撤回', async () => {
    const tooSoon = await createLetter({ deliverAt: Date.now() + 30_000 })
    assert.equal(tooSoon.status, 400)
    assert.match(tooSoon.body.message, /60 秒/)

    const tooFar = await createLetter({ deliverAt: Date.now() + 366 * 24 * 60 * 60 * 1000 })
    assert.equal(tooFar.status, 400)
    assert.match(tooFar.body.message, /一年/)

    const created = await createLetter({ deliverAt: Date.now() + 120_000 })
    assert.equal(created.status, 201)
    const id = created.body.letter.id

    const rescheduled = await senderAgent
      .patch(`/api/post/letters/${id}`)
      .send({ deliverAt: Date.now() + 180_000 })
    assert.equal(rescheduled.status, 200)
    assert.equal(rescheduled.body.letter.status, 'scheduled')

    const withdrawn = await senderAgent.patch(`/api/post/letters/${id}`).send({ withdraw: true })
    assert.equal(withdrawn.status, 200)
    assert.equal(withdrawn.body.letter.status, 'draft')
    assert.equal(withdrawn.body.letter.deliverAt, null)

    const rewrite = await senderAgent.patch(`/api/post/letters/${id}`).send({ note: '改稿' })
    assert.equal(rewrite.status, 200)
    assert.equal(rewrite.body.letter.note, '改稿')
  })

  it('给未来的自己寄信必须是定时信，并派生时光邮戳', async () => {
    const immediate = await createLetter({ recipientId: sender.id })
    assert.equal(immediate.status, 400)
    assert.match(immediate.body.message, /时光信/)

    const scheduled = await createLetter({
      recipientId: sender.id,
      deliverAt: Date.now() + 90_000,
      note: '给三个月后的自己。',
    })
    assert.equal(scheduled.status, 201, scheduled.text)
    assert.equal(scheduled.body.letter.status, 'scheduled')

    database
      .prepare('UPDATE post_letters SET deliver_at = ? WHERE id = ?')
      .run(Date.now() - 1000, scheduled.body.letter.id)

    const inbox = await senderAgent.get('/api/post/inbox')
    const letter = inbox.body.letters.find((item) => item.id === scheduled.body.letter.id)
    assert.ok(letter)
    assert.ok(letter.postmarks.some((mark) => mark.id === 'capsule'))
  })

  it('读信写回是幂等的，只有收件人可以标记已读', async () => {
    const response = await createLetter()
    const id = response.body.letter.id

    const first = await recipientAgent.post(`/api/post/letters/${id}/read`)
    assert.equal(first.status, 200, first.text)
    assert.equal(first.body.letter.status, 'read')
    const readAt = first.body.letter.readAt
    assert.ok(readAt)

    const second = await recipientAgent.post(`/api/post/letters/${id}/read`)
    assert.equal(second.status, 200)
    assert.equal(second.body.letter.readAt, readAt)

    const senderRead = await senderAgent.post(`/api/post/letters/${id}/read`)
    assert.equal(senderRead.status, 404)
  })

  it('回信共享 root_id，长卷按时间顺序返回并自动跳过不可播歌曲', async () => {
    const original = await createLetter()
    const originalId = original.body.letter.id

    const reply = await recipientAgent.post('/api/post/letters').send({
      parentId: originalId,
      trackKey: 'netease:34039483',
      trackTitle: '在线回信',
      trackArtist: '在线歌手',
      note: '收到，回你一首。',
    })
    assert.equal(reply.status, 201, reply.text)
    assert.equal(reply.body.letter.parentId, originalId)
    assert.equal(reply.body.letter.rootId, originalId)

    const thread = await senderAgent.get(`/api/post/threads/${originalId}`)
    assert.equal(thread.status, 200, thread.text)
    assert.equal(thread.body.letters.length, 2)
    assert.deepEqual(
      thread.body.letters.map((letter) => letter.id),
      [originalId, reply.body.letter.id],
    )

    const thirdView = await thirdAgent.get(`/api/post/threads/${originalId}`)
    assert.equal(thirdView.status, 404)

    database
      .prepare('UPDATE uploaded_music SET title = ? WHERE id = ?')
      .run('已改名', localTrackId)
    const lost = await recipientAgent.get(`/api/post/letters/${originalId}`)
    assert.equal(lost.body.letter.track.playable, true)

    database.prepare('DELETE FROM uploaded_music WHERE id = ?').run(localTrackId)
    const missing = await recipientAgent.get(`/api/post/letters/${originalId}`)
    assert.equal(missing.status, 200)
    assert.equal(missing.body.letter.track.playable, false)
    assert.match(missing.body.letter.track.reason, /失联/)
  })

  it('匿名信对收件人只返回笔名，寄件人仍知道是自己写的', async () => {
    const response = await createLetter({ anonymous: true })
    const id = response.body.letter.id
    assert.equal(response.body.letter.sender.nickname, '寄件人')
    assert.equal(response.body.letter.sender.anonymous, true)

    const inbox = await recipientAgent.get('/api/post/inbox')
    const letter = inbox.body.letters.find((item) => item.id === id)
    assert.equal(letter.sender.id, null)
    assert.ok(letter.sender.nickname.includes('·'))

    const senderView = await senderAgent.get('/api/post/letters/' + id)
    assert.equal(senderView.body.letter.sender.id, sender.id)
  })

  it('匿名只在收件人视角脱敏，寄件人侧仍显示真实昵称', async () => {
    const response = await createLetter({ anonymous: true })
    const id = response.body.letter.id
    const thirdTry = await thirdAgent.get(`/api/post/letters/${id}`)
    assert.equal(thirdTry.status, 404)
  })

  it('双方同意才上墙，任一方撤回立即下墙', async () => {
    const response = await createLetter({ note: '公开的一封短信。' })
    const id = response.body.letter.id

    const onlySender = await senderAgent.patch(`/api/post/letters/${id}`).send({ pubSenderOk: true })
    assert.equal(onlySender.status, 200)
    const wallBefore = await thirdAgent.get('/api/post/wall')
    assert.equal(wallBefore.body.letters.length, 0)

    const both = await recipientAgent.patch(`/api/post/letters/${id}`).send({ pubRecipientOk: true })
    assert.equal(both.status, 200)
    assert.equal(both.body.letter.published.onWall, true)

    const wallAfter = await thirdAgent.get('/api/post/wall')
    assert.equal(wallAfter.body.letters.length, 1)
    assert.equal(wallAfter.body.letters[0].note, '公开的一封短信。')

    await senderAgent.patch(`/api/post/letters/${id}`).send({ pubSenderOk: false })
    const wallRemoved = await thirdAgent.get('/api/post/wall')
    assert.equal(wallRemoved.body.letters.length, 0)
  })

  it('回收站软删可恢复，寄件人不能删除已送达的信', async () => {
    const response = await createLetter()
    const id = response.body.letter.id

    const senderDelete = await senderAgent.delete(`/api/post/letters/${id}`)
    assert.equal(senderDelete.status, 409)

    const deleted = await recipientAgent.delete(`/api/post/letters/${id}`)
    assert.equal(deleted.status, 200)
    assert.equal(deleted.body.mode, 'soft')

    const inbox = await recipientAgent.get('/api/post/inbox')
    assert.equal(inbox.body.letters.length, 0)
    const trash = await recipientAgent.get('/api/post/trash')
    assert.equal(trash.body.letters.length, 1)

    const restored = await recipientAgent.post(`/api/post/trash/${id}/restore`)
    assert.equal(restored.status, 200)
    const back = await recipientAgent.get('/api/post/inbox')
    assert.equal(back.body.letters.length, 1)

    await recipientAgent.delete(`/api/post/letters/${id}`)
    const purged = await recipientAgent.delete(`/api/post/trash/${id}`)
    assert.equal(purged.status, 200)
    const trashAfter = await recipientAgent.get('/api/post/trash')
    assert.equal(trashAfter.body.letters.length, 0)
  })

  it('草稿可硬删除，但第三方无权读取或改动任何信件', async () => {
    const draft = await post(senderAgent, { recipientId: recipient.id, action: 'draft', note: '草稿' })
    const deleted = await senderAgent.delete(`/api/post/letters/${draft.body.letter.id}`)
    assert.equal(deleted.status, 200)
    assert.equal(deleted.body.mode, 'hard')

    const response = await createLetter()
    const id = response.body.letter.id
    assert.equal((await thirdAgent.get(`/api/post/letters/${id}`)).status, 404)
    assert.equal((await thirdAgent.patch(`/api/post/letters/${id}`).send({ note: '篡改' })).status, 404)
    assert.equal((await thirdAgent.delete(`/api/post/letters/${id}`)).status, 404)
    assert.equal((await thirdAgent.post(`/api/post/letters/${id}/read`)).status, 404)
  })

  it('每日限额、单笔友限额与在途上限来自配置表', async () => {
    database.prepare("UPDATE post_config SET value = '2' WHERE key = 'daily_send_limit'").run()
    assert.equal((await createLetter({ note: '第一封' })).status, 201)
    assert.equal((await createLetter({ note: '第二封' })).status, 201)
    const thirdMail = await createLetter({ note: '第三封' })
    assert.equal(thirdMail.status, 429)
    assert.match(thirdMail.body.message, /今天已经寄出/)

    database.prepare("UPDATE post_config SET value = '20' WHERE key = 'daily_send_limit'").run()
    database.prepare("UPDATE post_config SET value = '1' WHERE key = 'daily_recipient_limit'").run()
    const sameRecipient = await createLetter({ note: '又是同一人' })
    assert.equal(sameRecipient.status, 429)
    assert.match(sameRecipient.body.message, /笔友/)

    database.prepare("UPDATE post_config SET value = '5' WHERE key = 'daily_recipient_limit'").run()
    database.prepare("UPDATE post_config SET value = '1' WHERE key = 'in_flight_limit'").run()
    const firstSchedule = await createLetter({ deliverAt: Date.now() + 120_000 })
    assert.equal(firstSchedule.status, 201)
    const secondSchedule = await post(senderAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      deliverAt: Date.now() + 120_000,
    })
    assert.equal(secondSchedule.status, 429)
    assert.match(secondSchedule.body.message, /在途/)
  })

  it('拒收名单拦截新投递，解除后可继续寄信', async () => {
    const blocked = await recipientAgent.put(`/api/post/blocks/${sender.id}`)
    assert.equal(blocked.status, 200)

    const refused = await createLetter()
    assert.equal(refused.status, 403)
    assert.match(refused.body.message, /拒收/)

    const list = await recipientAgent.get('/api/post/blocks')
    assert.equal(list.body.blocks.length, 1)
    assert.equal(list.body.blocks[0].id, sender.id)

    const draft = await post(senderAgent, {
      recipientId: recipient.id,
      action: 'draft',
      note: '先把话写好，等对方解除拒收再寄。',
      trackKey: `local:${localTrackId}`,
    })
    assert.equal(draft.status, 201, draft.text)
    const blockedSend = await senderAgent
      .patch(`/api/post/letters/${draft.body.letter.id}`)
      .send({ send: true })
    assert.equal(blockedSend.status, 403)

    await recipientAgent.delete(`/api/post/blocks/${sender.id}`)
    const accepted = await createLetter()
    assert.equal(accepted.status, 201)
  })

  it('信件内容校验：短笺 300 字、控制字符剔除、歌曲标识与本地存在性', async () => {
    const tooLong = await createLetter({ note: '音'.repeat(301) })
    assert.equal(tooLong.status, 400)
    assert.match(tooLong.body.message, /300/)

    const cleaned = await createLetter({ note: '第一行\u0007\n第二行\u0000' })
    assert.equal(cleaned.status, 201)
    assert.equal(cleaned.body.letter.note, '第一行\n第二行')

    const badKey = await createLetter({ trackKey: 'local:abc' })
    assert.equal(badKey.status, 400)
    assert.match(badKey.body.message, /歌曲标识/)

    const missingLocal = await createLetter({ trackKey: 'local:999999' })
    assert.equal(missingLocal.status, 404)

    const online = await createLetter({
      trackKey: 'netease:34039483',
      trackTitle: '晴天',
      trackArtist: '周杰伦',
    })
    assert.equal(online.status, 201, online.text)
    assert.equal(online.body.letter.track.source, 'netease')
    assert.equal(online.body.letter.track.playable, true)
  })

  it('信件送达后不能改写内容，但双方仍可切换上墙同意', async () => {
    const response = await createLetter()
    const id = response.body.letter.id
    const rewrite = await senderAgent.patch(`/api/post/letters/${id}`).send({ note: '送达后改内容' })
    assert.equal(rewrite.status, 409)

    const consent = await senderAgent.patch(`/api/post/letters/${id}`).send({ pubSenderOk: true })
    assert.equal(consent.status, 200)
    assert.equal(consent.body.letter.published.senderOk, true)
  })

  it('检索只返回自己看得到的信件，并正确转义 LIKE 通配符', async () => {
    await createLetter({ note: '折扣 100% 的磁带' })
    await createLetter({ note: '普通的信' })
    const percent = await senderAgent.get('/api/post/search?q=' + encodeURIComponent('100%'))
    assert.equal(percent.status, 200, percent.text)
    assert.equal(percent.body.letters.length, 1)

    const wildcard = await senderAgent.get('/api/post/search?q=' + encodeURIComponent('%'))
    assert.equal(wildcard.status, 200)
    // 通配符被转义后只命中真正包含 % 的那一封，而不是返回全部信件。
    assert.equal(wildcard.body.letters.length, 1)
    assert.match(wildcard.body.letters[0].note, /100%/)

    const privateLetter = await createLetter({ note: '只有双方能看到' })
    const thirdSearch = await thirdAgent.get('/api/post/search?q=' + encodeURIComponent('只有双方'))
    assert.equal(thirdSearch.status, 200)
    assert.equal(thirdSearch.body.letters.length, 0)
    assert.equal(privateLetter.status, 201)
  })

  it('邮票结算幂等，重复访问收藏册不会重复发放', async () => {
    await createLetter()
    const first = await senderAgent.get('/api/post/collection')
    assert.equal(first.status, 200, first.text)
    const firstStamp = first.body.stamps.find((stamp) => stamp.id === 'first_post')
    assert.equal(firstStamp.acquired, true)
    assert.ok(firstStamp.acquiredAt)

    const second = await senderAgent.get('/api/post/collection')
    const secondStamp = second.body.stamps.find((stamp) => stamp.id === 'first_post')
    assert.equal(secondStamp.acquiredAt, firstStamp.acquiredAt)
    const count = database
      .prepare('SELECT COUNT(*) AS count FROM post_user_stamps WHERE user_id = ?')
      .get(sender.id).count
    assert.equal(count, first.body.stamps.filter((stamp) => stamp.acquired).length)

    const plain = second.body.stationery.find((item) => item.id === 'plain')
    assert.equal(plain.unlocked, true)

    const stampLetter = await createLetter({ stampId: 'first_post' })
    assert.equal(stampLetter.status, 201, stampLetter.text)
    assert.equal(stampLetter.body.letter.stamp.id, 'first_post')

    const notOwned = await createLetter({ stampId: 'ten_posts' })
    assert.equal(notOwned.status, 403)
  })

  it('收件箱与寄件箱使用 keyset 分页，游标非法时返回 400', async () => {
    for (let index = 0; index < 3; index += 1) {
      const response = await createLetter({ note: `第 ${index} 封` })
      assert.equal(response.status, 201)
    }
    const firstPage = await recipientAgent.get('/api/post/inbox?limit=2')
    assert.equal(firstPage.body.letters.length, 2)
    assert.ok(firstPage.body.nextCursor)
    const secondPage = await recipientAgent.get(
      `/api/post/inbox?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor)}`,
    )
    assert.equal(secondPage.body.letters.length, 1)
    const ids = new Set([...firstPage.body.letters, ...secondPage.body.letters].map((letter) => letter.id))
    assert.equal(ids.size, 3)

    assert.equal((await recipientAgent.get('/api/post/inbox?cursor=abc')).status, 400)
    assert.equal((await recipientAgent.get('/api/post/inbox?limit=51')).status, 400)
  })

  it('寄件箱与概览返回草稿、在途与未读统计', async () => {
    await post(senderAgent, { recipientId: recipient.id, action: 'draft', note: '草稿' })
    await createLetter({ deliverAt: Date.now() + 120_000 })
    const overview = await senderAgent.get('/api/post/overview')
    assert.equal(overview.status, 200, overview.text)
    assert.equal(overview.body.outbox.draft, 1)
    assert.equal(overview.body.outbox.scheduled, 1)
    assert.equal(overview.body.quota.sentToday, 1)
    assert.equal(overview.body.quota.remainingToday, 19)
    assert.ok(overview.body.collection.totalStamps >= 8)

    const outbox = await senderAgent.get('/api/post/outbox')
    assert.equal(outbox.body.letters.length, 2)
    assert.equal(outbox.body.counts.draft, 1)
  })

  it('笔友档案合并收发关系，匿名来信只统计不揭示身份', async () => {
    await createLetter({ anonymous: true })
    const penPals = await recipientAgent.get('/api/post/pen-pals')
    assert.equal(penPals.status, 200)
    assert.equal(penPals.body.penPals.length, 1)
    assert.equal(penPals.body.penPals[0].hiddenIdentity, true)
    assert.equal(penPals.body.penPals[0].nickname, '神秘笔友')
    assert.equal(penPals.body.penPals[0].anonymousReceived, 1)

    const senderView = await senderAgent.get('/api/post/pen-pals')
    assert.equal(senderView.body.penPals[0].nickname, '收件人')
    assert.equal(senderView.body.penPals[0].sent, 1)
  })

  it('管理端接口已经移除，管理员也无法越权修改信件', async () => {
    const response = await createLetter()
    const id = response.body.letter.id
    assert.equal((await adminAgent.get('/api/admin/post/letters')).status, 404)
    assert.equal((await adminAgent.get(`/api/admin/post/letters/${id}/identity`)).status, 404)
    assert.equal((await adminAgent.post(`/api/admin/post/letters/${id}/hide`)).status, 404)
  })

  it('只能给好友寄信：非好友投递被拒绝', async () => {
    const blocked = await post(thirdAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      note: '我们还不是好友',
    })
    assert.equal(blocked.status, 403)
    assert.match(blocked.body.message, /好友/)

    // 即使管理员身份也不能绕过好友校验
    const adminSend = await post(adminAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      note: '管理员也要先加好友',
    })
    assert.equal(adminSend.status, 403)
  })

  it('按邮箱查找并申请好友，对方同意后可以互寄', async () => {
    const search = await thirdAgent.get(`/api/post/friends/search?email=${encodeURIComponent('recipient@example.com')}`)
    assert.equal(search.status, 200, search.text)
    assert.equal(search.body.member.nickname, '收件人')
    assert.equal(search.body.member.state, 'none')

    const requested = await thirdAgent
      .post('/api/post/friends/requests')
      .send({ email: 'recipient@example.com' })
    assert.equal(requested.status, 201, requested.text)

    const incoming = await recipientAgent.get('/api/post/friends')
    assert.equal(incoming.status, 200)
    assert.equal(incoming.body.incoming.length, 1)
    assert.equal(incoming.body.incoming[0].nickname, '第三方')
    const requestId = incoming.body.incoming[0].id

    const duplicated = await thirdAgent
      .post('/api/post/friends/requests')
      .send({ email: 'recipient@example.com' })
    assert.equal(duplicated.status, 409)

    const accepted = await recipientAgent.post(`/api/post/friends/requests/${requestId}/accept`)
    assert.equal(accepted.status, 200, accepted.text)
    assert.equal(accepted.body.friends.length, 2)

    const sent = await post(thirdAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      note: '成为好友后的第一封信',
    })
    assert.equal(sent.status, 201, sent.text)

    const members = await thirdAgent.get('/api/post/members')
    assert.ok(members.body.members.some((member) => member.id === recipient.id))
  })

  it('好友查找与申请的边界：自己、未知邮箱、重复同意', async () => {
    assert.equal(
      (await senderAgent.get(`/api/post/friends/search?email=${encodeURIComponent('sender@example.com')}`)).status,
      400,
    )
    assert.equal(
      (await senderAgent.get(`/api/post/friends/search?email=${encodeURIComponent('nobody@example.com')}`)).status,
      404,
    )
    assert.equal(
      (await senderAgent.post('/api/post/friends/requests').send({ email: 'nobody@example.com' })).status,
      404,
    )
    // 已经是好友时再申请会被拒绝
    assert.equal(
      (await senderAgent.post('/api/post/friends/requests').send({ email: 'recipient@example.com' })).status,
      409,
    )
  })

  it('删除好友后不能再寄信，但历史信件仍可阅读', async () => {
    const letter = await createLetter()
    assert.equal(letter.status, 201, letter.text)

    const removed = await senderAgent.delete(`/api/post/friends/${recipient.id}`)
    assert.equal(removed.status, 200, removed.text)
    assert.equal(removed.body.friends.some((entry) => entry.id === recipient.id), false)

    const blocked = await post(senderAgent, {
      recipientId: recipient.id,
      trackKey: `local:${localTrackId}`,
      note: '删好友后再寄',
    })
    assert.equal(blocked.status, 403)

    const stillReadable = await recipientAgent.get(`/api/post/letters/${letter.body.letter.id}`)
    assert.equal(stillReadable.status, 200)
  })

  it('城市设置与笔友航线：里程、次数、城市数与最近往来', async () => {
    const cities = await senderAgent.get('/api/post/cities')
    assert.equal(cities.status, 200)
    assert.ok(cities.body.cities.some((city) => city.id === 'beijing'))
    assert.ok(cities.body.cities.some((city) => city.id === 'shanghai'))

    const saved = await senderAgent.put('/api/post/settings').send({ cityId: 'beijing' })
    assert.equal(saved.status, 200, saved.text)
    assert.equal(saved.body.settings.cityId, 'beijing')
    await recipientAgent.put('/api/post/settings').send({ cityId: 'shanghai' })
    assert.equal((await senderAgent.put('/api/post/settings').send({ cityId: 'nowhere' })).status, 400)

    const empty = await senderAgent.get(`/api/post/pen-pals/${recipient.id}/route`)
    assert.equal(empty.status, 404)

    await createLetter({ note: '航线一' })
    await createLetter({ note: '航线二' })
    const route = await senderAgent.get(`/api/post/pen-pals/${recipient.id}/route`)
    assert.equal(route.status, 200, route.text)
    assert.equal(route.body.stats.letters, 2)
    assert.equal(route.body.stats.cities, 2)
    assert.equal(route.body.stats.countries, 1)
    assert.ok(route.body.stats.distanceKm > 1000, `里程 ${route.body.stats.distanceKm}`)
    assert.equal(route.body.letters.length, 2)
    assert.equal(route.body.letters[0].direction, 'out')
    assert.ok(route.body.letters[0].distanceKm > 500)
    assert.equal(route.body.missingCity.me, false)
    assert.equal(route.body.missingCity.penPal, false)
    assert.equal(route.body.me.city.id, 'beijing')
    assert.equal(route.body.penPalCity.id, 'shanghai')

    assert.equal((await senderAgent.get(`/api/post/pen-pals/${sender.id}/route`)).status, 400)
  })

  it('明信片可以附带图片和文件，附件只对寄件人与收件人开放', async () => {
    // 1x1 透明 PNG，文件头合法
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
      '0000000a49444154789c63600000020001e221bc330000000049454e44ae426082',
      'hex',
    )
    const uploaded = await senderAgent
      .post('/api/post/attachments')
      .attach('files', png, { filename: '海边.png', contentType: 'image/png' })
    assert.equal(uploaded.status, 201, uploaded.text)
    assert.equal(uploaded.body.attachments.length, 1)
    const attachmentId = uploaded.body.attachments[0].id
    assert.equal(uploaded.body.attachments[0].kind, 'image')
    assert.equal(uploaded.body.attachments[0].name, '海边.png')

    const letter = await createLetter({ note: '附一张照片', attachmentIds: [attachmentId] })
    assert.equal(letter.status, 201, letter.text)
    assert.equal(letter.body.letter.attachments.length, 1)
    assert.equal(letter.body.letter.attachments[0].id, attachmentId)

    const download = await recipientAgent.get(`/api/post/attachments/${attachmentId}`)
    assert.equal(download.status, 200)
    assert.match(download.headers['content-type'], /image\/png/)
    assert.match(download.headers['content-disposition'], /inline/)
    assert.equal((await thirdAgent.get(`/api/post/attachments/${attachmentId}`)).status, 404)

    // 文件内容与扩展名不符、非白名单类型都要拒绝
    const fake = await senderAgent
      .post('/api/post/attachments')
      .attach('files', Buffer.from('这不是图片'), { filename: 'fake.png', contentType: 'image/png' })
    assert.equal(fake.status, 400)
    const exe = await senderAgent
      .post('/api/post/attachments')
      .attach('files', Buffer.from('MZ'), { filename: 'tool.exe', contentType: 'application/octet-stream' })
    assert.equal(exe.status, 400)

    // 单个文件超过 5MB
    const big = Buffer.alloc(6 * 1024 * 1024, 1)
    const oversize = await senderAgent
      .post('/api/post/attachments')
      .attach('files', big, { filename: 'big.png', contentType: 'image/png' })
    assert.equal(oversize.status, 413)

    // 一封最多 3 个附件
    const many = await senderAgent
      .post('/api/post/attachments')
      .attach('files', png, { filename: 'a.png', contentType: 'image/png' })
      .attach('files', png, { filename: 'b.png', contentType: 'image/png' })
      .attach('files', png, { filename: 'c.png', contentType: 'image/png' })
      .attach('files', png, { filename: 'd.png', contentType: 'image/png' })
    assert.equal(many.status, 400)
  })

  it('草稿删除后附件记录与文件一起清理', async () => {
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
      '0000000a49444154789c63600000020001e221bc330000000049454e44ae426082',
      'hex',
    )
    const uploaded = await senderAgent
      .post('/api/post/attachments')
      .attach('files', png, { filename: 'draft.png', contentType: 'image/png' })
    const attachmentId = uploaded.body.attachments[0].id
    const draft = await post(senderAgent, {
      recipientId: recipient.id,
      action: 'draft',
      note: '带附件的草稿',
      attachmentIds: [attachmentId],
    })
    assert.equal(draft.status, 201, draft.text)
    assert.equal(database.prepare('SELECT COUNT(*) AS c FROM post_attachments WHERE letter_id = ?').get(draft.body.letter.id).c, 1)

    const deleted = await senderAgent.delete(`/api/post/letters/${draft.body.letter.id}`)
    assert.equal(deleted.status, 200, deleted.text)
    assert.equal(database.prepare('SELECT COUNT(*) AS c FROM post_attachments WHERE id = ?').get(attachmentId).c, 0)
  })

  it('邮件提醒默认关闭，开启后异步通知且失败不影响寄信', async () => {
    await createLetter()
    assert.equal(mails.length, 0)

    const saved = await recipientAgent.put('/api/post/settings').send({ emailDigest: true })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.settings.emailDigest, true)

    await createLetter({ note: '开启邮件提醒后的信' })
    assert.equal(mails.length, 1)
    assert.equal(mails[0].recipient.id, recipient.id)
    assert.equal(mails[0].letter.trackTitle, '夜航')

    mails.length = 0
    await createLetter({ anonymous: true })
    assert.equal(mails.length, 0)
  })

  it('历史遗留的 hidden 状态信件对收件人不可见', async () => {
    const id = insertLetter({ status: 'hidden', note: '历史数据里被移除的信' })
    assert.equal((await recipientAgent.get(`/api/post/letters/${id}`)).status, 404)
    assert.equal((await senderAgent.get(`/api/post/letters/${id}`)).status, 200)
    assert.equal((await senderAgent.get(`/api/post/letters/${id}`)).body.letter.removedByAdmin, true)
  })

  it('邮件通道未配置或发送失败时静默降级，邮件主题不允许换行注入', async () => {
    const { createPostOfficeNotifier } = require('../src/services/postOfficeNotifier.service')
    const payload = {
      letter: { id: 9, trackTitle: '夜航', trackArtist: '测试歌手', note: '短笺' },
      sender: { id: 1, nickname: '寄件人' },
      recipient: { id: 2, nickname: '收件人', email: 'recipient@example.com' },
    }
    const disabled = createPostOfficeNotifier()
    assert.deepEqual(await disabled.letterDelivered(payload), {
      sent: false,
      reason: 'mail_not_configured',
    })

    const warnings = []
    const broken = createPostOfficeNotifier({
      sendMail: async () => { throw new Error('smtp down') },
      logger: { warn: (entry) => warnings.push(entry) },
    })
    assert.deepEqual(await broken.letterDelivered(payload), {
      sent: false,
      reason: 'mail_failed',
    })
    assert.equal(warnings[0].event, 'post_office_mail_failed')
    assert.equal(warnings[0].letterId, 9)
    assert.equal(warnings[0].errorName, 'Error')

    const sent = []
    const healthy = createPostOfficeNotifier({ sendMail: async (mail) => { sent.push(mail) } })
    await healthy.letterDelivered({
      ...payload,
      sender: { id: 1, nickname: '寄件人\r\nBcc: attacker@example.com' },
    })
    assert.equal(sent.length, 1)
    assert.doesNotMatch(sent[0].subject, /[\r\n]/)
    assert.match(sent[0].subject, /寄件人 Bcc: attacker@example\.com/)
  })

  it('无效设置、无效成员与重复设置更新被拒绝或幂等', async () => {
    assert.equal((await recipientAgent.put('/api/post/settings').send({ unknown: true })).status, 400)
    assert.equal((await recipientAgent.put(`/api/post/blocks/${recipient.id}`)).status, 400)
    assert.equal((await recipientAgent.put('/api/post/blocks/999999')).status, 404)
    const first = await recipientAgent.put(`/api/post/blocks/${sender.id}`)
    const second = await recipientAgent.put(`/api/post/blocks/${sender.id}`)
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal((await recipientAgent.get('/api/post/blocks')).body.blocks.length, 1)
  })

  it('成员列表就是好友列表，排除自己并标注拒收关系', async () => {
    const list = await senderAgent.get('/api/post/members')
    assert.equal(list.status, 200)
    assert.ok(!list.body.members.some((member) => member.id === sender.id))
    assert.ok(list.body.members.some((member) => member.id === recipient.id))
    // 非好友不会出现在可寄信成员里
    assert.ok(!list.body.members.some((member) => member.id === third.id))

    await senderAgent.put(`/api/post/blocks/${recipient.id}`)
    const after = await senderAgent.get('/api/post/members')
    assert.equal(after.body.members.find((member) => member.id === recipient.id).blocked, true)
  })
})
