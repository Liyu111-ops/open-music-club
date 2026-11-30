const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')
const { pathToFileURL } = require('node:url')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.resolve('vendor/api-enhanced')] }))

const tick = () => new Promise((resolve) => setImmediate(resolve))

const frontend = (name) => path.resolve(__dirname, '../frontend/src', name)
const load = (name) => import(pathToFileURL(frontend(name)).href)

const STAMP = { id: 'first_post', name: '初次投递', english: 'FIRST POST', glyph: '✦' }
const STATIONERY = { id: 'plain', name: '素笺', className: 'stationery-plain' }

function letter(overrides = {}) {
  return {
    id: 7,
    direction: 'in',
    status: 'delivered',
    note: '今晚想把这支曲子寄给你。',
    track: {
      key: 'local:3',
      source: 'local',
      sourceId: '3',
      title: '夜航',
      artist: '测试歌手',
      coverUrl: '/api/local/music/3/cover',
      playable: true,
      reason: null,
      playback: { kind: 'local-stream', url: '/api/local/music/3/stream' },
    },
    stationery: STATIONERY,
    stamp: STAMP,
    sender: { id: 2, nickname: '寄件人', anonymous: false },
    recipient: { id: 1, nickname: '收件人' },
    deliverAt: 1_760_000_000_000,
    createdAt: 1_759_999_000_000,
    readAt: null,
    deletedAt: null,
    parentId: null,
    rootId: 7,
    threadLength: 1,
    postmarks: [{ id: 'night', name: '深夜邮戳', english: 'MIDNIGHT', glyph: '☾' }],
    published: { senderOk: false, recipientOk: false, onWall: false },
    permissions: {
      edit: false, withdraw: false, reschedule: false, delete: true, restore: false,
      read: true, reply: true, publishSender: false, publishRecipient: true,
    },
    removedByAdmin: false,
    ...overrides,
  }
}

function collection(overrides = {}) {
  return {
    stamps: [
      { ...STAMP, rule: { type: 'send_count', n: 1 }, acquired: true, acquiredAt: 1, letterId: 7 },
      { id: 'ten_posts', name: '十封邮袋', english: 'TEN LETTERS', glyph: '✉', rule: { type: 'send_count', n: 10 }, acquired: false, acquiredAt: null, letterId: null },
    ],
    stationery: [
      { ...STATIONERY, english: 'PLAIN PAPER', rule: { type: 'always' }, unlocked: true, acquiredAt: 1 },
      { id: 'dusk', name: '暮色', english: 'DUSK', className: 'stationery-dusk', rule: { type: 'receive_count', n: 1 }, unlocked: false, acquiredAt: null },
    ],
    postmarks: [{ id: 'night', name: '深夜邮戳', english: 'MIDNIGHT', glyph: '☾' }],
    stats: { sent: 1, received: 2, replies: 0, distinctPenPals: 2, maxThreadLength: 1 },
    ...overrides,
  }
}

describe('乐笺邮局前端', () => {
  it('写操作先取 CSRF，再以同源 Cookie 提交 JSON', async () => {
    const { createPostOfficeClient } = await load('services/post-office.ts')
    const calls = []
    const client = createPostOfficeClient(async (url, init) => {
      calls.push({ url, init })
      return {
        ok: true,
        status: 200,
        json: async () => (url.endsWith('csrf-token') ? { csrfToken: 'token' } : { letter: letter() }),
      }
    })
    await client.createLetter({ recipientId: 2, trackKey: 'local:3', note: '短笺' })
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url, '/api/post/letters')
    assert.equal(calls[1].init.method, 'POST')
    assert.equal(calls[1].init.credentials, 'same-origin')
    assert.equal(calls[1].init.headers['X-CSRF-Token'], 'token')
    assert.equal(calls[1].init.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(calls[1].init.body), { recipientId: 2, trackKey: 'local:3', note: '短笺' })
  })

  it('错误状态映射为用户可读文案，不泄漏服务端内部路径', async () => {
    const { createPostOfficeClient } = await load('services/post-office.ts')
    const client = createPostOfficeClient(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ success: false, message: '/srv/secret/database.sqlite' }),
    }))
    await assert.rejects(client.letter(99), (error) => {
      assert.equal(error.status, 404)
      assert.doesNotMatch(error.message, /secret|database/)
      return true
    })
  })

  it('标准曲目转回播放器歌曲，封面只接受站内或网易云地址', async () => {
    const { letterToSong } = await load('services/post-office.ts')
    const song = letterToSong(letter())
    assert.equal(song.key, 'local:3')
    assert.equal(song.source, 'local')
    assert.equal(song.coverUrl, '/api/local/music/3/cover')
    const unsafe = letterToSong(letter({ track: { ...letter().track, coverUrl: 'javascript:alert(1)' } }))
    assert.equal(unsafe.coverUrl, '/images/album-placeholder-01.svg')
    assert.equal(letterToSong(letter({ track: null })), null)
  })

  it('表单校验覆盖收信人、歌曲、300 字与 60 秒/一年投递窗口', async () => {
    const { validateCompose } = await load('services/post-office.ts')
    const now = Date.now()
    const base = { recipientId: 2, trackKey: 'local:3', note: '', mode: 'send', scheduled: false, deliverAt: null, isSelf: false }
    assert.match(validateCompose({ ...base, recipientId: null }, now), /收信人/)
    assert.match(validateCompose({ ...base, trackKey: null }, now), /歌曲/)
    assert.match(validateCompose({ ...base, note: '音'.repeat(301) }, now), /300/)
    assert.match(validateCompose({ ...base, scheduled: true, deliverAt: now + 30_000 }, now), /60 秒/)
    assert.match(validateCompose({ ...base, scheduled: true, deliverAt: now + 366 * 24 * 60 * 60 * 1000 }, now), /一年/)
    assert.match(validateCompose({ ...base, isSelf: true }, now), /时光信/)
    assert.equal(validateCompose({ ...base, mode: 'draft' }, now), null)
    assert.equal(validateCompose({ ...base, scheduled: true, deliverAt: now + 90_000 }, now), null)
  })

  it('信件卡片与墙上卡片转义用户内容，匿名信只展示笔名', async () => {
    const { letterCardMarkup, wallCardMarkup } = await load('features/post-office/letter-components.ts')
    const card = letterCardMarkup(letter({
      note: '<script>alert(1)</script>',
      sender: { id: null, nickname: '<img src=x onerror=1>', anonymous: true },
    }))
    assert.doesNotMatch(card, /<script>/)
    assert.doesNotMatch(card, /<img src=x/)
    assert.match(card, /&lt;script&gt;/)
    assert.match(card, /匿名来信/)
    assert.match(card, /data-letter-open="7"/)

    const wall = wallCardMarkup(letter({ note: '</article><script>bad</script>' }))
    assert.doesNotMatch(wall, /<script>bad/)
    assert.match(wall, /data-post-play="7"/)
  })

  it('写信模板按持有状态禁用未解锁信纸和邮票，并把短笺转义进 textarea', async () => {
    const { createComposeMarkup } = await load('features/post-office/compose-view.ts')
    const markup = createComposeMarkup({
      members: [{ id: 2, nickname: '寄件人', blocked: false }],
      collection: collection(),
      selfId: 1,
      initial: { note: '</textarea><script>x</script>', trackKey: 'local:3', trackTitle: '夜航', trackArtist: '歌手' },
    })
    assert.match(markup, /&lt;\/textarea&gt;&lt;script&gt;/)
    assert.doesNotMatch(markup, /<\/textarea><script>/)
    assert.match(markup, /value="dusk"[^>]*disabled/)
    assert.match(markup, /value="ten_posts"[^>]*disabled/)
    assert.match(markup, /value="first_post"/)
    assert.match(markup, /寄给未来的自己/)
    const draftMarkup = createComposeMarkup({
      members: [{ id: 2, nickname: '寄件人', blocked: false }],
      collection: collection(),
      selfId: 1,
      initial: { draftId: 12, recipientId: 2, note: '草稿' },
    })
    assert.match(draftMarkup, /继续写这封草稿/)
  })

  it('邮局页面固定 7 个标签：合并寄信、明信片、新增好友、无管理端', async () => {
    const { createPostOfficeMarkup } = await load('features/post-office/post-office-page.ts')
    for (const markup of [createPostOfficeMarkup('user'), createPostOfficeMarkup('admin')]) {
      for (const tab of ['inbox', 'letters', 'friends', 'gallery', 'penpals', 'trash', 'settings']) {
        assert.match(markup, new RegExp(`data-post-tab="${tab}"`))
      }
      // 写信并入寄信、明信片墙与收藏册合并、管理端整体移除
      assert.doesNotMatch(markup, /data-post-tab="compose"/)
      assert.doesNotMatch(markup, /data-post-tab="outbox"/)
      assert.doesNotMatch(markup, /data-post-tab="wall"/)
      assert.doesNotMatch(markup, /data-post-tab="collection"/)
      assert.doesNotMatch(markup, /data-post-tab="admin"/)
    }
  })

  it('航线图按两座城市生成弧线与节点，缺城市时给出提示', async () => {
    const { createRouteMapMarkup } = await load('features/post-office/route-map.ts')
    const route = {
      penPal: { id: 2, nickname: '收件人' },
      me: { city: { id: 'beijing', name: '北京', country: '中国', lat: 39.9, lon: 116.4 } },
      penPalCity: { id: 'shanghai', name: '上海', country: '中国', lat: 31.23, lon: 121.47 },
      missingCity: { me: false, penPal: false },
      stats: { letters: 2, distanceKm: 2134, cities: 2, countries: 1, firstAt: 1, lastAt: 2 },
      letters: [
        { id: 8, direction: 'out', note: '第二封', trackTitle: '夜航', trackArtist: '测试歌手', deliverAt: 2, distanceKm: 1067 },
        { id: 7, direction: 'in', note: '第一封', trackTitle: null, trackArtist: null, deliverAt: 1, distanceKm: 1067 },
      ],
    }
    const markup = createRouteMapMarkup(route)
    assert.match(markup, /class="post-route-map"/)
    assert.match(markup, /北京/)
    assert.match(markup, /上海/)
    assert.equal((markup.match(/class="post-route-arc[ "]/g) || []).length, 2)
    assert.match(markup, /post-route-ocean/)
    assert.match(markup, /viewBox="/)

    const missing = createRouteMapMarkup({
      ...route,
      me: { city: null },
      missingCity: { me: true, penPal: false },
    })
    assert.match(missing, /post-route-empty/)
    assert.match(missing, /设置/)
  })

  it('时间与状态文案可读，投递倒计时按天/小时/分钟降级', async () => {
    const { deliveryCountdown, formatDateTime, statusText, scheduleBounds } = await load('services/post-office.ts')
    assert.equal(statusText('scheduled'), '在途')
    assert.equal(statusText('hidden'), '已移除')
    assert.match(formatDateTime(1_760_000_000_000), /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}$/)
    const now = 1_760_000_000_000
    assert.match(deliveryCountdown(now + 30 * 60_000, now), /30 分钟/)
    assert.match(deliveryCountdown(now + 3 * 3_600_000, now), /3 小时/)
    assert.match(deliveryCountdown(now + 2 * 86_400_000, now), /2 天/)
    assert.equal(deliveryCountdown(now - 1, now), '已送达')
    const bounds = scheduleBounds(now)
    assert.match(bounds.min, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    assert.match(bounds.max, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  })

  it('邮局样式只使用主题变量，并由 style.css 统一导入', () => {
    const css = fs.readFileSync(frontend('styles/post-office.css'), 'utf8')
    assert.match(fs.readFileSync(frontend('style.css'), 'utf8'), /@import '\.\/styles\/post-office\.css'/)
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
    assert.match(css, /\.stationery-plain/)
    assert.match(css, /\.post-office-page/)
    assert.match(css, /prefers-reduced-motion/)
  })

  it('页面挂载后能读信、切换收藏册并打开写信视图', async () => {
    const dom = new JSDOM('<div id="host"></div>', { url: 'http://localhost' })
    const globals = ['window', 'document', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
      'HTMLSelectElement', 'HTMLFormElement', 'HTMLTextAreaElement', 'Node', 'AbortController', 'FormData']
    const originals = Object.fromEntries(globals.map((key) => [key, global[key]]))
    for (const key of globals) if (dom.window[key]) global[key] = dom.window[key]
    const calls = []
    const readLetter = letter({ status: 'read', readAt: 1_760_000_100_000, permissions: { ...letter().permissions, read: false } })
    const client = {
      overview: async () => ({
        userId: 1, unread: 1, outbox: { draft: 0 }, quota: { limits: { dailySendLimit: 20, dailyRecipientLimit: 5, inFlightLimit: 50 }, sentToday: 0, inFlight: 0, remainingToday: 20 },
        friends: { total: 1, pendingIncoming: 0 },
        collection: { stamps: 1, stationery: 1, totalStamps: 8, totalStationery: 6 },
      }),
      inbox: async () => { calls.push('inbox'); return { letters: [letter()], nextCursor: null, unread: 1 } },
      outbox: async () => ({ letters: [], nextCursor: null, counts: {} }),
      letter: async () => { calls.push('letter'); return letter() },
      markRead: async () => { calls.push('markRead'); return { letter: readLetter, stampsGained: ['first_post'] } },
      collection: async () => { calls.push('collection'); return collection() },
      members: async () => [{ id: 2, nickname: '寄件人', blocked: false }],
      thread: async () => ({ rootId: 7, letters: [letter()], length: 1 }),
      updateLetter: async () => letter(), deleteLetter: async () => ({ deleted: true }),
      wall: async () => ({ letters: [], nextCursor: null }), penPals: async () => [],
      trash: async () => ({ letters: [], purged: 0, retentionDays: 30 }), restoreTrash: async () => ({ restored: true }),
      purgeTrash: async () => ({ deleted: true }), settings: async () => ({ notifyInApp: true, emailDigest: false, cityId: null }),
      saveSettings: async (next) => next, blocks: async () => [], block: async () => ({ blocked: true }),
      cities: async () => [{ id: 'beijing', name: '北京', country: '中国', lat: 39.9, lon: 116.4 }],
      penPalRoute: async () => ({
        penPal: { id: 2, nickname: '寄件人' },
        me: { city: { id: 'beijing', name: '北京', country: '中国', lat: 39.9, lon: 116.4 } },
        penPalCity: { id: 'shanghai', name: '上海', country: '中国', lat: 31.23, lon: 121.47 },
        missingCity: { me: false, penPal: false },
        stats: { letters: 1, distanceKm: 1067, cities: 2, countries: 1, firstAt: 1, lastAt: 1 },
        letters: [{
          id: 7, direction: 'out', note: '今晚想把这支曲子寄给你。', trackTitle: '夜航', trackArtist: '测试歌手',
          deliverAt: 1_760_000_000_000, distanceKm: 1067,
        }],
      }),
      unblock: async () => ({ blocked: false }), search: async () => ({ letters: [], nextCursor: null }),
      friends: async () => ({
        friends: [{ id: 2, nickname: '寄件人', email: 'sender@example.com', became_friends_at: 1 }],
        incoming: [],
        outgoing: [],
      }),
      searchFriend: async (email) => ({ id: 3, nickname: '被查找的人', email, state: 'none', blocked: false }),
      requestFriend: async (email) => ({ id: 3, nickname: '被查找的人', email, became_friends_at: null }),
      respondFriend: async () => ({ friends: [], incoming: [], outgoing: [] }),
      removeFriend: async () => ({ friends: [], incoming: [], outgoing: [] }),
    }
    dom.window.fetch = async (url) => ({
      ok: true,
      status: 200,
      json: async () => url === '/api/local/music'
        ? { success: true, tracks: [{ id: 3, sourceId: '3', title: '夜航', artists: [{ name: '测试歌手' }], album: { name: '专辑' }, durationMs: 1000, coverUrl: null, uploadedBy: { nickname: '寄件人' } }] }
        : { csrfToken: 'token' },
    })
    let page
    try {
      const { mountPostOfficePage } = await load('features/post-office/post-office-page.ts')
      const host = dom.window.document.querySelector('#host')
      let played = 0
      page = mountPostOfficePage(host, {
        play: async () => { played += 1 }, enqueue: () => undefined, client,
      })
      await tick(); await tick()
      assert.equal(host.querySelectorAll('[data-letter-open]').length, 1)
      assert.equal(host.querySelector('[data-post-unread]').textContent, '1')

      host.querySelector('[data-letter-open="7"]').click()
      await tick(); await tick()
      assert.ok(calls.includes('markRead'))
      assert.match(host.querySelector('[data-post-detail]').textContent, /今晚想把这支曲子寄给你/)
      assert.match(host.querySelector('[data-post-detail]').textContent, /读信后获得邮票/)

      const playButton = host.querySelector('[data-detail-play]')
      playButton.click(); await tick()
      assert.equal(played, 1)

      host.querySelector('[data-post-tab="gallery"]').click()
      await tick(); await tick()
      assert.ok(calls.includes('collection'))
      assert.match(host.querySelector('[data-post-extra]').textContent, /邮票/)
      assert.match(host.querySelector('[data-post-extra]').textContent, /明信片墙/)

      // 好友面板：输入邮箱查找
      host.querySelector('[data-post-tab="friends"]').click()
      await tick(); await tick()
      const friendForm = host.querySelector('[data-friend-search]')
      assert.ok(friendForm)
      friendForm.querySelector('input[name="email"]').value = 'other@example.com'
      friendForm.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
      await tick(); await tick()
      assert.match(host.querySelector('[data-post-extra]').textContent, /被查找的人/)

      // 写信入口在顶部按钮，写信与寄件箱共用一个标签
      host.querySelector('[data-post-new]').click()
      await tick(); await tick(); await tick()
      assert.ok(host.querySelector('[data-post-compose]'))
      assert.match(host.querySelector('[data-compose-track-status]').textContent, /找到 1 首歌曲|点选/)

      host.querySelector('[data-compose-cancel]').click()
      await tick(); await tick()
      assert.equal(host.querySelector('[data-post-compose]'), null)
    } finally {
      page?.destroy()
      dom.window.close()
      for (const [key, value] of Object.entries(originals)) {
        if (value === undefined) delete global[key]
        else global[key] = value
      }
    }
  })
})
