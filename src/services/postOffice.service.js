// 乐笺邮局业务服务：权限、状态机、限额、匿名投影、邮票结算都集中在这里。
// 前端只拿“已投影”的数据，真实寄件人身份仅管理端显式追溯时才会返回。
const { findUserById } = require('../db/users')
const repository = require('../db/postOffice')
const {
  POSTMARKS,
  STAMPS,
  STATIONERY,
  findStamp,
  findStationery,
  randomAnonymousName,
} = require('../config/postOfficeCatalog')
const {
  createPostOfficeConfig,
  validateLimitValue,
} = require('../config/postOffice')
const { CITIES, findCity, haversineKm } = require('../config/cities')
const {
  AttachmentError,
  createAttachmentStore,
  serializeAttachment,
} = require('./postOfficeAttachments.service')

const TRACK_KEY_PATTERN = /^(local|netease):([1-9]\d*)$/

// 状态机只允许这些转移；非法转移统一返回 409，便于测试逐条覆盖。
const TRANSITIONS = Object.freeze({
  draft: new Set(['scheduled', 'delivered', 'hidden']),
  scheduled: new Set(['draft', 'scheduled', 'delivered', 'read', 'hidden']),
  delivered: new Set(['read', 'hidden']),
  read: new Set(['hidden']),
  hidden: new Set(['draft', 'scheduled', 'delivered', 'read']),
})

class PostOfficeError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'PostOfficeError'
    this.status = status
  }
}

function parseTrackKey(value) {
  if (typeof value !== 'string') return null
  const match = TRACK_KEY_PATTERN.exec(value)
  if (!match) return null
  if (!Number.isSafeInteger(Number(match[2]))) return null
  return { source: match[1], sourceId: match[2], trackKey: value }
}

function sanitizeNote(value, maxLength = 300) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new PostOfficeError('短笺必须是文本')
  }
  // 保留换行，剔除其余控制字符；按 Unicode 码点计数，避免表情符号被误判。
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
  if ([...normalized].length > maxLength) {
    throw new PostOfficeError(`短笺最多 ${maxLength} 个字符`)
  }
  return normalized
}

function readOptionalText(value, field, maxLength = 120) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new PostOfficeError(`${field}格式无效`)
  }
  const text = value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
  if ([...text].length > maxLength) {
    throw new PostOfficeError(`${field}最多 ${maxLength} 个字符`)
  }
  return text || null
}

function readBoolean(value, fallback = false) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') throw new PostOfficeError('布尔参数格式无效')
  return value
}

function readId(value, message = '参数 ID 无效') {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new PostOfficeError(message)
  }
  return parsed
}

function readTimestamp(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  throw new PostOfficeError('送达时间格式无效')
}

function startOfDay(timestamp) {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function startOfMonth(timestamp) {
  const date = new Date(timestamp)
  date.setDate(1)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function effectiveStatus(row, now) {
  if (row.status === 'hidden') return 'hidden'
  if (row.status === 'draft') return 'draft'
  if (row.read_at) return 'read'
  if (row.deliver_at !== null && row.deliver_at !== undefined && row.deliver_at <= now) {
    return 'delivered'
  }
  return 'scheduled'
}

function assertTransition(from, to) {
  if (!TRANSITIONS[from]?.has(to)) {
    throw new PostOfficeError('信件状态不允许这样变更', 409)
  }
}

function assertDeliveryWindow(deliverAt, now, config) {
  if (!Number.isSafeInteger(deliverAt) || deliverAt <= 0) {
    throw new PostOfficeError('送达时间格式无效')
  }
  if (deliverAt < now + config.minDelayMs) {
    throw new PostOfficeError('定时投递至少需要 60 秒后送达')
  }
  if (deliverAt > now + config.maxDelayMs) {
    throw new PostOfficeError('定时投递最多安排在一年内')
  }
}

function isNightDelivery(deliverAt) {
  if (!deliverAt) return false
  const hour = new Date(deliverAt).getHours()
  return hour >= 0 && hour <= 5
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

function encodeCursor(row, column) {
  return `${row[column]}:${row.id}`
}

function decodeCursor(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !/^\d{1,16}:\d{1,16}$/.test(value)) {
    throw new PostOfficeError('分页游标无效')
  }
  const [sortAt, id] = value.split(':').map(Number)
  if (!Number.isSafeInteger(sortAt) || !Number.isSafeInteger(id)) {
    throw new PostOfficeError('分页游标无效')
  }
  return { sortAt, id }
}

function readLimit(value, config, fallback = config.pageSize) {
  if (value === undefined || value === null || value === '') return fallback
  const limit = Number(value)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > config.maxPageSize) {
    throw new PostOfficeError('分页数量无效')
  }
  return limit
}

function readOffset(value) {
  if (value === undefined || value === null || value === '') return 0
  const offset = Number(value)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    throw new PostOfficeError('分页偏移无效')
  }
  return offset
}

// 邮票 / 信纸的声明式规则求值。返回 null 表示未达成，否则返回“获得来源”信件 id。
function evaluateRule(rule, stats) {
  switch (rule.type) {
    case 'always':
      return {}
    case 'send_count':
      return stats.sent >= rule.n ? { letterId: stats.latestSentId } : null
    case 'receive_count':
      return stats.received >= rule.n ? { letterId: stats.latestReceivedId } : null
    case 'reply_count':
      return stats.replies >= rule.n ? { letterId: stats.latestReplyId } : null
    case 'distinct_pen_pals':
      return stats.distinctPenPals >= rule.n ? {} : null
    case 'self_letter':
      return stats.selfLetter ? {} : null
    case 'night_delivery':
      return stats.nightDelivery ? {} : null
    case 'month_first':
      return stats.monthLetter ? {} : null
    case 'thread_length':
      return stats.maxThreadLength >= rule.n ? {} : null
    default:
      return null
  }
}

function buildSerializationContext(database, rows, viewer, now, mode = 'user') {
  const localIds = []
  const rootIds = []
  const senderIds = []
  for (const row of rows) {
    const parsed = parseTrackKey(row.track_key)
    if (parsed?.source === 'local') localIds.push(parsed.sourceId)
    rootIds.push(row.root_id ?? row.id)
    senderIds.push(row.sender_id)
  }
  return {
    mode,
    viewer,
    now,
    localTracks: repository.localTrackSnapshots(database, localIds),
    threadLengths: repository.threadLengths(database, rootIds),
    firstDeliveries: repository.firstDeliveries(database, senderIds, now),
    attachments: groupAttachments(database, rows),
  }
}

function senderView(row, context) {
  const { viewer, mode } = context
  const anonymous = Boolean(row.anon_name)
  if (mode === 'wall') {
    return {
      id: anonymous ? null : row.sender_id,
      nickname: anonymous ? row.anon_name : row.sender_nickname,
      anonymous,
    }
  }
  if (row.sender_id === viewer.id) {
    return { id: row.sender_id, nickname: row.sender_nickname, anonymous }
  }
  if (anonymous) {
    return { id: null, nickname: row.anon_name, anonymous: true }
  }
  return { id: row.sender_id, nickname: row.sender_nickname, anonymous: false }
}

function resolveTrack(row, context) {
  if (!row.track_key) return null
  const parsed = parseTrackKey(row.track_key)
  if (!parsed) return null
  if (parsed.source === 'local') {
    const local = context.localTracks.get(parsed.sourceId)
    if (!local) {
      return {
        key: parsed.trackKey,
        source: 'local',
        sourceId: parsed.sourceId,
        title: row.track_title || '此曲已失联',
        artist: row.track_artist || '未知艺术家',
        coverUrl: null,
        playable: false,
        reason: '此曲已失联，原件可能已被下架或清理',
        playback: null,
      }
    }
    return {
      key: parsed.trackKey,
      source: 'local',
      sourceId: parsed.sourceId,
      title: local.title,
      artist: local.artist,
      coverUrl: local.cover_path ? `/api/local/music/${parsed.sourceId}/cover` : null,
      playable: true,
      reason: null,
      playback: { kind: 'local-stream', url: `/api/local/music/${parsed.sourceId}/stream` },
    }
  }
  // 在线源推迟到播放动作发生时再解析，解析失败由播放器给出不可播提示。
  return {
    key: parsed.trackKey,
    source: 'netease',
    sourceId: parsed.sourceId,
    title: row.track_title || '未知歌曲',
    artist: row.track_artist || '未知艺术家',
    coverUrl: null,
    playable: true,
    reason: null,
    playback: { kind: 'netease-resolve', id: parsed.sourceId, level: 'standard' },
  }
}

function derivePostmarks(row, context) {
  if (row.deliver_at === null || row.deliver_at === undefined) return []
  if (row.deliver_at > context.now) return []
  const rootId = row.root_id ?? row.id
  const length = context.threadLengths.get(rootId) ?? 1
  const remarks = []
  if (isNightDelivery(row.deliver_at)) remarks.push(POSTMARKS.find((item) => item.id === 'night'))
  if (context.firstDeliveries.get(row.sender_id) === row.deliver_at) {
    remarks.push(POSTMARKS.find((item) => item.id === 'first'))
  }
  if (length >= 3) remarks.push(POSTMARKS.find((item) => item.id === 'scroll'))
  if (row.sender_id === row.recipient_id) {
    remarks.push(POSTMARKS.find((item) => item.id === 'capsule'))
  }
  return remarks.filter(Boolean).map(({ id, name, english, glyph }) => ({
    id,
    name,
    english,
    glyph,
  }))
}

function serializeLetter(row, context) {
  const { viewer, now } = context
  const status = effectiveStatus(row, now)
  const isSender = row.sender_id === viewer.id
  const isRecipient = row.recipient_id === viewer.id
  const delivered = status === 'delivered' || status === 'read'
  const stationery = row.stationery_id ? findStationery(row.stationery_id) : null
  const stamp = row.stamp_id ? findStamp(row.stamp_id) : null
  return {
    id: row.id,
    direction: isSender ? 'out' : isRecipient ? 'in' : 'public',
    status,
    note: row.note,
    track: resolveTrack(row, context),
    stationery: stationery
      ? { id: stationery.id, name: stationery.name, className: stationery.className }
      : null,
    stamp: stamp
      ? { id: stamp.id, name: stamp.name, english: stamp.english, glyph: stamp.glyph }
      : null,
    sender: senderView(row, context),
    recipient: { id: row.recipient_id, nickname: row.recipient_nickname },
    deliverAt: row.deliver_at,
    createdAt: row.created_at,
    readAt: row.read_at,
    deletedAt: row.deleted_at,
    parentId: row.parent_id,
    rootId: row.root_id ?? row.id,
    threadLength: context.threadLengths.get(row.root_id ?? row.id) ?? 1,
    postmarks: derivePostmarks(row, context),
    published: {
      senderOk: row.pub_sender_ok === 1,
      recipientOk: row.pub_recipient_ok === 1,
      onWall: row.pub_sender_ok === 1 && row.pub_recipient_ok === 1 && delivered,
    },
    permissions: context.mode === 'wall'
      ? {
          edit: false,
          withdraw: false,
          reschedule: false,
          delete: false,
          restore: false,
          read: false,
          reply: isRecipient && delivered,
          publishSender: false,
          publishRecipient: false,
        }
      : {
          edit: isSender && status === 'draft',
          withdraw: isSender && status === 'scheduled' && row.deliver_at > now,
          reschedule: isSender && status === 'scheduled' && row.deliver_at > now,
          delete:
            (isSender && status === 'draft') ||
            (isRecipient && delivered && !row.deleted_at),
          restore: isRecipient && Boolean(row.deleted_at),
          read: isRecipient && status === 'delivered',
          reply: isRecipient && delivered,
          publishSender: isSender && delivered,
          publishRecipient: isRecipient && delivered,
        },
    removedByAdmin: status === 'hidden',
    // 墙上展示不暴露附件；详情与列表只回传元数据，下载要再走鉴权接口。
    attachments: context.mode === 'wall' ? [] : context.attachments?.get(row.id) ?? [],
  }
}

function groupAttachments(database, rows) {
  const grouped = new Map()
  const ids = rows.map((row) => row.id)
  if (!ids.length) return grouped
  for (const row of repository.listAttachmentsForLetters(database, ids)) {
    if (!grouped.has(row.letter_id)) grouped.set(row.letter_id, [])
    grouped.get(row.letter_id).push(serializeAttachment(row))
  }
  return grouped
}

function createPostOfficeService({
  database,
  config = createPostOfficeConfig(),
  notifier = null,
  clock = () => Date.now(),
} = {}) {
  const now = () => clock()
  const attachmentStore = createAttachmentStore({ database, config, clock: now })

  function limitsFromDatabase() {
    const stored = repository.readConfig(database)
    const limits = {}
    for (const [name, key] of Object.entries(config.configKeys)) {
      const parsed = validateLimitValue(name, stored[key])
      limits[name] = parsed ?? config.limits[name]
    }
    return limits
  }

  function quotaState(userId, nowMs) {
    const limits = limitsFromDatabase()
    const since = startOfDay(nowMs)
    const sentToday = repository.countSentSince(database, userId, since)
    const inFlight = repository.countInFlight(database, userId, nowMs)
    return {
      limits,
      sentToday,
      inFlight,
      remainingToday: Math.max(0, limits.dailySendLimit - sentToday),
    }
  }

  function assertQuota(userId, recipientId, nowMs, scheduled) {
    const limits = limitsFromDatabase()
    const since = startOfDay(nowMs)
    const sentToday = repository.countSentSince(database, userId, since)
    if (sentToday >= limits.dailySendLimit) {
      throw new PostOfficeError(
        `今天已经寄出 ${limits.dailySendLimit} 封信，明天再来吧`,
        429,
      )
    }
    const toRecipient = repository.countSentToRecipientSince(
      database,
      userId,
      recipientId,
      since,
    )
    if (toRecipient >= limits.dailyRecipientLimit) {
      throw new PostOfficeError(
        `今天已经给这位笔友寄了 ${limits.dailyRecipientLimit} 封信，先等回信吧`,
        429,
      )
    }
    if (scheduled) {
      const inFlight = repository.countInFlight(database, userId, nowMs)
      if (inFlight >= limits.inFlightLimit) {
        throw new PostOfficeError(
          `在途信件已达 ${limits.inFlightLimit} 封上限，请等待送达或先撤回`,
          429,
        )
      }
    }
    return limits
  }

  function assertRecipient(user, recipientId, { checkBlock = true, checkFriend = false } = {}) {
    const recipient = findUserById(database, recipientId)
    if (!recipient || recipient.status !== 'active') {
      throw new PostOfficeError('收件人不存在或账号已停用', 404)
    }
    // 邮局只允许好友之间寄信；给自己寄“时光信”不受此限制。
    if (
      checkFriend &&
      recipient.id !== user.id &&
      !repository.areFriends(database, user.id, recipient.id)
    ) {
      throw new PostOfficeError('只能给好友寄信，请先到“好友”里添加对方', 403)
    }
    if (checkBlock && recipient.id !== user.id && repository.isBlocked(database, recipient.id, user.id)) {
      throw new PostOfficeError('对方设置了拒收，这封信暂时寄不出去', 403)
    }
    return recipient
  }

  function resolveStationeryId(user, value) {
    if (value === undefined || value === null || value === '') return null
    if (typeof value !== 'string') throw new PostOfficeError('信纸格式无效')
    const stationery = findStationery(value)
    if (!stationery) throw new PostOfficeError('信纸不存在')
    if (value !== 'plain' && !repository.hasStationery(database, user.id, value)) {
      throw new PostOfficeError('这张信纸还没有解锁', 403)
    }
    return value
  }

  function resolveStampId(user, value) {
    if (value === undefined || value === null || value === '') return null
    if (typeof value !== 'string') throw new PostOfficeError('邮票格式无效')
    const stamp = findStamp(value)
    if (!stamp) throw new PostOfficeError('邮票不存在')
    if (!repository.hasStamp(database, user.id, value)) {
      throw new PostOfficeError('还没有获得这张邮票', 403)
    }
    return value
  }

  function resolveTrackInput(body, parent) {
    const raw = body.trackKey === undefined ? parent?.track_key ?? null : body.trackKey
    if (raw === null || raw === '') {
      return { trackKey: null, trackTitle: null, trackArtist: null }
    }
    const parsed = parseTrackKey(raw)
    if (!parsed) throw new PostOfficeError('歌曲标识无效，应为“来源:编号”')
    if (parsed.source === 'local') {
      const snapshot = repository
        .localTrackSnapshots(database, [parsed.sourceId])
        .get(parsed.sourceId)
      if (!snapshot) throw new PostOfficeError('这首本地音乐不存在', 404)
      return {
        trackKey: parsed.trackKey,
        trackTitle: snapshot.title,
        trackArtist: snapshot.artist,
      }
    }
    const title = readOptionalText(
      body.trackTitle === undefined ? parent?.track_title : body.trackTitle,
      '歌曲标题',
    )
    const artist = readOptionalText(
      body.trackArtist === undefined ? parent?.track_artist : body.trackArtist,
      '歌手名',
    )
    return { trackKey: parsed.trackKey, trackTitle: title, trackArtist: artist }
  }

  function settleCollection(userId, nowMs) {
    const stats = repository.collectionStats(
      database,
      userId,
      nowMs,
      startOfMonth(nowMs),
    )
    for (const stamp of STAMPS) {
      const matched = evaluateRule(stamp.rule, stats)
      if (matched) {
        repository.grantStamp(
          database,
          userId,
          stamp.id,
          matched.letterId ?? null,
          nowMs,
        )
      }
    }
    for (const stationery of STATIONERY) {
      if (evaluateRule(stationery.rule, stats)) {
        repository.grantStationery(database, userId, stationery.id, nowMs)
      }
    }
    return stats
  }

  function serializeRows(rows, viewer, mode = 'user', nowMs = now()) {
    const context = buildSerializationContext(database, rows, viewer, nowMs, mode)
    return rows.map((row) => serializeLetter(row, context))
  }

  function serializeOne(row, viewer) {
    return serializeRows([row], viewer)[0]
  }

  function findOrThrow(letterId) {
    const row = repository.findLetter(database, letterId)
    if (!row) throw new PostOfficeError('信件不存在', 404)
    return row
  }

  function visibleForRecipient(row, nowMs) {
    return (
      row.deliver_at !== null &&
      row.deliver_at <= nowMs &&
      row.deleted_at === null &&
      row.status !== 'hidden'
    )
  }

  function deliverableLetter(row, user, nowMs) {
    if (!row.track_key) throw new PostOfficeError('请先选择一首要寄出的歌曲')
    const track = parseTrackKey(row.track_key)
    if (!track) throw new PostOfficeError('歌曲标识无效')
    if (track.source === 'local') {
      const snapshot = repository
        .localTrackSnapshots(database, [track.sourceId])
        .get(track.sourceId)
      if (!snapshot) throw new PostOfficeError('这首本地音乐已经不存在', 400)
    }
    const recipient = assertRecipient(user, row.recipient_id, { checkFriend: true })
    resolveStationeryId(user, row.stationery_id)
    resolveStampId(user, row.stamp_id)
    return recipient
  }

  function notifyDelivered(letter, sender, recipient) {
    if (!notifier || letter.anon_name) return
    let settings
    try {
      settings = getSettings(recipient.id)
    } catch {
      settings = null
    }
    if (!settings?.emailDigest) return
    try {
      const pending = notifier.letterDelivered?.({
        letter: {
          id: letter.id,
          trackTitle: letter.track_title,
          trackArtist: letter.track_artist,
          note: letter.note,
        },
        sender: { id: sender.id, nickname: sender.nickname },
        recipient: { id: recipient.id, nickname: recipient.nickname, email: recipient.email },
      })
      // 邮件失败不阻塞寄信事务：只吞掉异步异常，业务已成功。
      if (pending && typeof pending.catch === 'function') pending.catch(() => undefined)
    } catch {
      // 通知属于旁路能力，失败只影响提醒，不影响信件本身。
    }
  }

  function createLetter(user, body = {}) {
    const nowMs = now()
    let recipientId = null
    let parent = null
    if (body.parentId !== undefined && body.parentId !== null) {
      parent = findOrThrow(readId(body.parentId, '回信目标无效'))
      if (
        parent.recipient_id !== user.id ||
        parent.status === 'hidden' ||
        parent.deleted_at !== null ||
        !visibleForRecipient(parent, nowMs)
      ) {
        throw new PostOfficeError('原信不存在或还没有送达', 404)
      }
      recipientId = parent.sender_id
      // 回信同样限定在好友之间：对方可能已经不是好友了。
      if (parent.sender_id !== user.id && !repository.areFriends(database, user.id, parent.sender_id)) {
        throw new PostOfficeError('只能给好友回信', 403)
      }
    } else {
      recipientId = readId(body.recipientId, '收件人无效')
    }
    const recipient = assertRecipient(user, recipientId, {
      // 草稿只在本机保存，不触发投递；真正寄出时 sendDraft 会再次校验拒收与好友关系。
      checkBlock: body.action !== 'draft',
      checkFriend: body.action !== 'draft',
    })
    const action = body.action === 'draft' ? 'draft' : 'send'
    const note = sanitizeNote(body.note, config.noteMaxLength)
    const track = resolveTrackInput(body, parent)
    const stationeryId = resolveStationeryId(user, body.stationeryId)
    const stampId = resolveStampId(user, body.stampId)
    const anonymous = readBoolean(body.anonymous, false)
    const requestedAt =
      body.deliverAt === undefined || body.deliverAt === null
        ? null
        : readTimestamp(body.deliverAt)

    let status = 'draft'
    let deliverAt = requestedAt
    if (action === 'send') {
      if (!track.trackKey) throw new PostOfficeError('请选择要寄出的歌曲')
      if (recipient.id === user.id) {
        if (requestedAt === null) {
          throw new PostOfficeError('写给自己的时光信必须选择未来送达时间')
        }
        assertDeliveryWindow(requestedAt, nowMs, config)
        status = 'scheduled'
        deliverAt = requestedAt
      } else if (requestedAt !== null) {
        assertDeliveryWindow(requestedAt, nowMs, config)
        status = 'scheduled'
      } else {
        status = 'delivered'
        deliverAt = nowMs
      }
      assertQuota(user.id, recipient.id, nowMs, status === 'scheduled')
      assertTransition('draft', status)
    }

    const row = database.transaction(() => {
      const created = repository.createLetter(database, {
        senderId: user.id,
        recipientId: recipient.id,
        parentId: parent?.id ?? null,
        rootId: parent ? parent.root_id ?? parent.id : null,
        trackKey: track.trackKey,
        trackTitle: track.trackTitle,
        trackArtist: track.trackArtist,
        note,
        stationeryId,
        stampId,
        anonName: anonymous ? randomAnonymousName() : null,
        deliverAt,
        status,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
      if (Array.isArray(body.attachmentIds) && body.attachmentIds.length) {
        try {
          attachmentStore.syncLetterAttachments(user, created.id, body.attachmentIds)
        } catch (error) {
          if (error instanceof AttachmentError) throw new PostOfficeError(error.message, error.status)
          throw error
        }
      }
      if (status === 'delivered') settleCollection(user.id, nowMs)
      return created
    })()

    if (status === 'delivered') notifyDelivered(row, user, recipient)
    return serializeOne(row, user)
  }

  function buildDraftChanges(user, row, body) {
    const changes = {}
    if (body.recipientId !== undefined) {
      const recipientId = readId(body.recipientId, '收件人无效')
      assertRecipient(user, recipientId, { checkBlock: false })
      changes.recipientId = recipientId
    }
    if (body.trackKey !== undefined) {
      const track = resolveTrackInput(body, null)
      changes.trackKey = track.trackKey
      changes.trackTitle = track.trackTitle
      changes.trackArtist = track.trackArtist
    } else if (body.trackTitle !== undefined || body.trackArtist !== undefined) {
      changes.trackTitle = readOptionalText(body.trackTitle, '歌曲标题')
      changes.trackArtist = readOptionalText(body.trackArtist, '歌手名')
    }
    if (body.note !== undefined) {
      changes.note = sanitizeNote(body.note, config.noteMaxLength)
    }
    if (body.stationeryId !== undefined) {
      changes.stationeryId = resolveStationeryId(user, body.stationeryId)
    }
    if (body.stampId !== undefined) {
      changes.stampId = resolveStampId(user, body.stampId)
    }
    if (body.anonymous !== undefined) {
      const anonymous = readBoolean(body.anonymous)
      changes.anonName = anonymous ? row.anon_name ?? randomAnonymousName() : null
    }
    if (body.deliverAt !== undefined) {
      changes.deliverAt =
        body.deliverAt === null ? null : readTimestamp(body.deliverAt)
    }
    return changes
  }

  function projectRow(row, changes) {
    // 数据库行使用 snake_case，草稿改动是 camelCase；统一成一份“候选行”再校验。
    const projected = { ...row }
    const mapping = {
      recipientId: 'recipient_id',
      trackKey: 'track_key',
      trackTitle: 'track_title',
      trackArtist: 'track_artist',
      note: 'note',
      stationeryId: 'stationery_id',
      stampId: 'stamp_id',
      anonName: 'anon_name',
      deliverAt: 'deliver_at',
    }
    for (const [source, target] of Object.entries(mapping)) {
      if (changes[source] !== undefined) projected[target] = changes[source]
    }
    return projected
  }

  function sendDraft(row, user, body, nowMs) {
    const changes = buildDraftChanges(user, row, body)
    const candidate = projectRow(row, changes)
    const recipient = deliverableLetter(candidate, user, nowMs)

    let deliverAt =
      changes.deliverAt !== undefined ? changes.deliverAt : row.deliver_at
    let status = 'delivered'

    if (recipient.id === user.id) {
      if (deliverAt === null) {
        throw new PostOfficeError('写给自己的时光信必须选择未来送达时间')
      }
      assertDeliveryWindow(deliverAt, nowMs, config)
      status = 'scheduled'
    } else if (deliverAt !== null && deliverAt > nowMs + config.minDelayMs) {
      assertDeliveryWindow(deliverAt, nowMs, config)
      status = 'scheduled'
    } else if (deliverAt !== null && deliverAt > nowMs) {
      throw new PostOfficeError('定时投递至少需要 60 秒后送达')
    } else {
      deliverAt = nowMs
    }

    assertQuota(user.id, recipient.id, nowMs, status === 'scheduled')
    assertTransition('draft', status)

    const updated = database.transaction(() => {
      const result = repository.updateLetter(database, row.id, {
        ...changes,
        status,
        deliverAt,
        updatedAt: nowMs,
      })
      if (status === 'delivered') settleCollection(user.id, nowMs)
      return result
    })()
    if (status === 'delivered') notifyDelivered(updated, user, recipient)
    return updated
  }

  function updateLetter(user, letterId, body = {}) {
    const row = findOrThrow(letterId)
    if (row.status === 'hidden') throw new PostOfficeError('信件不存在', 404)
    const nowMs = now()
    const isSender = row.sender_id === user.id
    const isRecipient = row.recipient_id === user.id
    if (!isSender && !isRecipient) throw new PostOfficeError('信件不存在', 404)

    const status = effectiveStatus(row, nowMs)
    const consent = {}
    if (isSender && typeof body.pubSenderOk === 'boolean') {
      consent.pubSenderOk = body.pubSenderOk
    }
    if (isRecipient && typeof body.pubRecipientOk === 'boolean') {
      consent.pubRecipientOk = body.pubRecipientOk
    }

    if (status === 'draft') {
      if (!isSender) throw new PostOfficeError('只有寄件人可以修改草稿', 403)
      if (body.attachmentIds !== undefined) {
        try {
          attachmentStore.syncLetterAttachments(user, row.id, body.attachmentIds)
        } catch (error) {
          if (error instanceof AttachmentError) throw new PostOfficeError(error.message, error.status)
          throw error
        }
      }
      let updated
      if (body.send === true) {
        updated = sendDraft(row, user, body, nowMs)
        if (Object.keys(consent).length > 0) {
          // 寄出时一并提交的上墙同意，需要在投递成功后再落一次。
          updated = repository.updateLetter(database, row.id, {
            ...consent,
            updatedAt: nowMs,
          })
        }
      } else {
        const changes = buildDraftChanges(user, row, body)
        updated = repository.updateLetter(database, row.id, {
          ...changes,
          ...consent,
          updatedAt: nowMs,
        })
      }
      return serializeOne(updated, user)
    }

    if (status === 'scheduled' && isSender && row.deliver_at > nowMs) {
      const forbidden = ['trackKey', 'note', 'recipientId', 'stationeryId', 'stampId', 'anonymous']
      if (forbidden.some((key) => body[key] !== undefined)) {
        throw new PostOfficeError('已预约的信件只能改期或撤回，不能改写内容', 409)
      }
      if (body.withdraw === true) {
        assertTransition('scheduled', 'draft')
        const updated = repository.updateLetter(database, row.id, {
          ...consent,
          status: 'draft',
          deliverAt: null,
          updatedAt: nowMs,
        })
        return serializeOne(updated, user)
      }
      if (body.deliverAt !== undefined) {
        const deliverAt = readTimestamp(body.deliverAt)
        assertDeliveryWindow(deliverAt, nowMs, config)
        assertTransition('scheduled', 'scheduled')
        const updated = repository.updateLetter(database, row.id, {
          ...consent,
          deliverAt,
          updatedAt: nowMs,
        })
        return serializeOne(updated, user)
      }
      if (Object.keys(consent).length > 0) {
        const updated = repository.updateLetter(database, row.id, {
          ...consent,
          updatedAt: nowMs,
        })
        return serializeOne(updated, user)
      }
      return serializeOne(row, user)
    }

    // 已送达 / 已读：只允许双方各自切换“是否同意上墙”。
    const forbidden = ['trackKey', 'note', 'recipientId', 'stationeryId', 'stampId', 'deliverAt', 'withdraw', 'send', 'anonymous']
    if (forbidden.some((key) => body[key] !== undefined)) {
      throw new PostOfficeError('信件已经送达，不能再改写内容', 409)
    }
    if (Object.keys(consent).length === 0) {
      throw new PostOfficeError('没有可更新的内容', 400)
    }
    const updated = repository.updateLetter(database, row.id, {
      ...consent,
      updatedAt: nowMs,
    })
    return serializeOne(updated, user)
  }

  function deleteLetter(user, letterId) {
    const row = findOrThrow(letterId)
    const nowMs = now()
    if (row.status === 'hidden') throw new PostOfficeError('信件不存在', 404)
    if (row.sender_id === user.id) {
      if (row.status !== 'draft') {
        throw new PostOfficeError('已寄出的信件不能删除；预约中的信请先撤回为草稿', 409)
      }
      attachmentStore.removeLetterAttachments(row.id)
      repository.deleteLetter(database, row.id)
      return { deleted: true, mode: 'hard' }
    }
    if (row.recipient_id === user.id) {
      if (!visibleForRecipient(row, nowMs)) {
        throw new PostOfficeError('信件不存在', 404)
      }
      if (row.deleted_at !== null) return { deleted: true, mode: 'soft' }
      repository.updateLetter(database, row.id, {
        deletedAt: nowMs,
        updatedAt: nowMs,
      })
      return { deleted: true, mode: 'soft' }
    }
    throw new PostOfficeError('信件不存在', 404)
  }

  function markRead(user, letterId) {
    const row = findOrThrow(letterId)
    const nowMs = now()
    if (row.recipient_id !== user.id || !visibleForRecipient(row, nowMs)) {
      throw new PostOfficeError('信件不存在', 404)
    }
    if (row.read_at !== null) {
      return { letter: serializeOne(row, user), stampsGained: [] }
    }
    const before = new Set(
      repository.listUserStamps(database, user.id).map((stamp) => stamp.stamp_id),
    )
    const updated = database.transaction(() => {
      const result = repository.updateLetter(database, row.id, {
        readAt: nowMs,
        status: 'read',
        updatedAt: nowMs,
      })
      settleCollection(user.id, nowMs)
      return result
    })()
    const stampsGained = repository
      .listUserStamps(database, user.id)
      .map((stamp) => stamp.stamp_id)
      .filter((id) => !before.has(id))
    return { letter: serializeOne(updated, user), stampsGained }
  }

  function getLetter(user, letterId) {
    const row = findOrThrow(letterId)
    const nowMs = now()
    const isSender = row.sender_id === user.id
    const isRecipient = row.recipient_id === user.id
    if (!isSender && !isRecipient) throw new PostOfficeError('信件不存在', 404)
    if (row.status === 'hidden' && !isSender) {
      throw new PostOfficeError('信件不存在', 404)
    }
    if (isRecipient && !visibleForRecipient(row, nowMs)) {
      throw new PostOfficeError('信件不存在', 404)
    }
    return serializeOne(row, user)
  }

  function listInbox(user, query = {}) {
    const nowMs = now()
    const limit = readLimit(query.limit, config)
    const rows = repository.listInbox(database, user.id, {
      now: nowMs,
      limit,
      cursor: decodeCursor(query.cursor),
      unreadOnly: query.unread === '1' || query.unread === 'true',
      penPalId: query.penPalId ? readId(query.penPalId, '笔友 ID 无效') : null,
      source: ['local', 'netease'].includes(query.source) ? query.source : null,
    })
    return {
      letters: serializeRows(rows, user),
      nextCursor: rows.length === limit ? encodeCursor(rows[rows.length - 1], 'deliver_at') : null,
      unread: repository.countInboxUnread(database, user.id, nowMs),
    }
  }

  function listOutbox(user, query = {}) {
    const nowMs = now()
    const limit = readLimit(query.limit, config)
    const status = ['draft', 'scheduled', 'delivered', 'read', 'hidden'].includes(query.status)
      ? query.status
      : null
    const rows = repository.listOutbox(database, user.id, {
      now: nowMs,
      limit,
      cursor: decodeCursor(query.cursor),
      status,
    })
    return {
      letters: serializeRows(rows, user, 'user', nowMs),
      nextCursor: rows.length === limit ? encodeCursor(rows[rows.length - 1], 'created_at') : null,
      counts: repository.countOutboxByStatus(database, user.id, nowMs),
    }
  }

  function getOverview(user) {
    const nowMs = now()
    const unread = repository.countInboxUnread(database, user.id, nowMs)
    const outbox = repository.countOutboxByStatus(database, user.id, nowMs)
    const quota = quotaState(user.id, nowMs)
    settleCollection(user.id, nowMs)
    const stamps = repository.listUserStamps(database, user.id)
    const stationery = repository.listUserStationery(database, user.id)
    const friends = repository.listFriends(database, user.id)
    const incoming = repository.listFriendRequests(database, user.id)
    return {
      userId: user.id,
      unread,
      outbox,
      // 每日定额固定 20 封：直接回传上限与剩余，前端不再自己算。
      quota: { ...quota, dailyLimit: quota.limits.dailySendLimit },
      friends: { total: friends.length, pendingIncoming: incoming.length },
      collection: {
        stamps: stamps.length,
        stationery: stationery.length,
        totalStamps: STAMPS.length,
        totalStationery: STATIONERY.length,
      },
    }
  }

  function listThread(user, rootId) {
    const root = findOrThrow(rootId)
    const nowMs = now()
    if (root.sender_id !== user.id && root.recipient_id !== user.id) {
      throw new PostOfficeError('往来长卷不存在', 404)
    }
    const rows = repository
      .listThread(database, rootId)
      .filter((row) => {
        if (row.status === 'hidden') return false
        if (row.sender_id === user.id) return true
        return row.recipient_id === user.id && visibleForRecipient(row, nowMs)
      })
    return {
      rootId,
      letters: serializeRows(rows, user),
      length: rows.length,
    }
  }

  function listPenPals(user) {
    const nowMs = now()
    const sent = repository.listPenPalsSent(database, user.id, nowMs)
    const received = repository.listPenPalsReceived(database, user.id, nowMs)
    const entries = new Map()
    for (const row of sent) {
      entries.set(row.user_id, {
        userId: row.user_id,
        sent: row.count,
        received: 0,
        anonymousSent: row.anonymous_count,
        anonymousReceived: 0,
        firstAt: row.first_at,
        lastAt: row.last_at,
      })
    }
    for (const row of received) {
      const entry = entries.get(row.user_id) || {
        userId: row.user_id,
        sent: 0,
        received: 0,
        anonymousSent: 0,
        anonymousReceived: 0,
        firstAt: row.first_at,
        lastAt: row.last_at,
      }
      entry.received = row.count
      entry.anonymousReceived = row.anonymous_count
      entry.firstAt = Math.min(entry.firstAt ?? row.first_at, row.first_at)
      entry.lastAt = Math.max(entry.lastAt ?? row.last_at, row.last_at)
      entries.set(row.user_id, entry)
    }
    const users = new Map(
      repository
        .listUsersByIds(database, [...entries.keys()])
        .map((row) => [row.id, row]),
    )
    const penPals = [...entries.values()]
      .map((entry) => {
        const profile = users.get(entry.userId)
        // 只收到匿名信的笔友：只统计不揭示身份，避免档案页反推匿名寄件人。
        const hiddenIdentity =
          entry.sent === 0 && entry.received > 0 && entry.anonymousReceived === entry.received
        return {
          ...entry,
          nickname: hiddenIdentity ? '神秘笔友' : profile?.nickname ?? '未知成员',
          hiddenIdentity,
        }
      })
      .sort((left, right) => (right.lastAt ?? 0) - (left.lastAt ?? 0))
    return { penPals }
  }

  function listWall(user, query = {}) {
    const limit = readLimit(query.limit, config, config.wallPageSize)
    const rows = repository.listWall(database, {
      now: now(),
      limit,
      cursor: decodeCursor(query.cursor),
    })
    return {
      letters: serializeRows(rows, user, 'wall'),
      nextCursor: rows.length === limit ? encodeCursor(rows[rows.length - 1], 'deliver_at') : null,
    }
  }

  function search(user, query = {}) {
    const keyword = typeof query.q === 'string' ? query.q.trim() : ''
    if (!keyword) throw new PostOfficeError('请输入检索关键词')
    if ([...keyword].length > 100) throw new PostOfficeError('检索关键词过长')
    const limit = readLimit(query.limit, config)
    const rows = repository.searchLetters(database, user.id, {
      now: now(),
      limit,
      cursor: decodeCursor(query.cursor),
      pattern: `%${escapeLike(keyword)}%`,
    })
    return {
      letters: serializeRows(rows, user),
      nextCursor: rows.length === limit
        ? `${rows[rows.length - 1].deliver_at ?? rows[rows.length - 1].created_at}:${rows[rows.length - 1].id}`
        : null,
    }
  }

  function getCollection(user) {
    const nowMs = now()
    const stats = settleCollection(user.id, nowMs)
    const stamps = new Map(
      repository
        .listUserStamps(database, user.id)
        .map((row) => [row.stamp_id, row]),
    )
    const stationery = new Map(
      repository
        .listUserStationery(database, user.id)
        .map((row) => [row.stationery_id, row]),
    )
    return {
      stamps: STAMPS.map((stamp) => ({
        id: stamp.id,
        name: stamp.name,
        english: stamp.english,
        glyph: stamp.glyph,
        rule: stamp.rule,
        acquired: stamps.has(stamp.id),
        acquiredAt: stamps.get(stamp.id)?.acquired_at ?? null,
        letterId: stamps.get(stamp.id)?.letter_id ?? null,
      })),
      stationery: STATIONERY.map((item) => ({
        id: item.id,
        name: item.name,
        english: item.english,
        className: item.className,
        rule: item.rule,
        unlocked: stationery.has(item.id),
        acquiredAt: stationery.get(item.id)?.acquired_at ?? null,
      })),
      postmarks: POSTMARKS,
      stats: {
        sent: stats.sent,
        received: stats.received,
        replies: stats.replies,
        distinctPenPals: stats.distinctPenPals,
        maxThreadLength: stats.maxThreadLength,
      },
    }
  }

  function listMembers(user) {
    // 邮局只允许给好友寄信，所以“可寄信成员”就是好友列表。
    return {
      members: repository.listFriends(database, user.id).map((row) => ({
        id: row.id,
        nickname: row.nickname,
        blocked: repository.isBlocked(database, user.id, row.id),
      })),
    }
  }

  // ---- 好友 ----

  function normalizeFriendEmail(value) {
    if (typeof value !== 'string') throw new PostOfficeError('请输入对方邮箱')
    const email = value.trim().toLowerCase()
    if (!email) throw new PostOfficeError('请输入对方邮箱')
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new PostOfficeError('邮箱格式不正确')
    }
    return email
  }

  // 查找：只返回“当前用户视角”的关系状态，不暴露其它资料。
  function searchFriend(user, emailInput) {
    const email = normalizeFriendEmail(emailInput)
    const target = repository.findActiveUserByEmail(database, email)
    if (!target) throw new PostOfficeError('没有找到这个邮箱对应的成员', 404)
    if (target.id === user.id) throw new PostOfficeError('不能把自己加为好友', 400)
    const relation = repository.findFriendRequestBetween(database, user.id, target.id)
    let state = 'none'
    if (relation?.status === 'accepted') state = 'friend'
    else if (relation?.status === 'pending') {
      state = relation.requester_id === user.id ? 'pending_out' : 'pending_in'
    }
    return {
      member: {
        id: target.id,
        nickname: target.nickname,
        email: target.email,
        state,
        blocked: repository.isBlocked(database, user.id, target.id),
      },
    }
  }

  function sendFriendRequest(user, emailInput) {
    const email = normalizeFriendEmail(emailInput)
    const target = repository.findActiveUserByEmail(database, email)
    if (!target) throw new PostOfficeError('没有找到这个邮箱对应的成员', 404)
    if (target.id === user.id) throw new PostOfficeError('不能把自己加为好友', 400)
    const existing = repository.findFriendRequestBetween(database, user.id, target.id)
    if (existing?.status === 'accepted') throw new PostOfficeError('你们已经是好友了', 409)
    if (existing?.status === 'pending') {
      throw new PostOfficeError(
        existing.requester_id === user.id ? '已经发过申请，等对方处理' : '对方已经向你发出申请，去好友页同意即可',
        409,
      )
    }
    // 之前被拒绝过的申请允许重新发起：数据库里按 (发起人, 接收人) 唯一，直接改回 pending。
    if (existing?.status === 'rejected') {
      repository.reopenFriendRequest(database, existing.id, now())
    } else {
      repository.createFriendRequest(database, user.id, target.id, now())
    }
    return { requested: true, member: { id: target.id, nickname: target.nickname, email: target.email } }
  }

  function listFriendBoard(user) {
    return {
      friends: repository.listFriends(database, user.id),
      incoming: repository.listFriendRequests(database, user.id),
      outgoing: repository.listOutgoingFriendRequests(database, user.id),
    }
  }

  function respondFriendRequest(user, requestId, accept) {
    const id = readId(requestId, '申请 ID 无效')
    const updated = repository.respondFriendRequest(
      database,
      id,
      user.id,
      accept ? 'accepted' : 'rejected',
      now(),
    )
    if (!updated) throw new PostOfficeError('这条申请不存在或已经处理过', 404)
    return { accepted: Boolean(accept), ...listFriendBoard(user) }
  }

  function removeFriend(user, friendId) {
    const id = readId(friendId, '好友 ID 无效')
    if (!repository.deleteFriend(database, user.id, id)) {
      throw new PostOfficeError('对方不在你的好友列表里', 404)
    }
    return { removed: true, ...listFriendBoard(user) }
  }

  function listTrash(user) {
    const nowMs = now()
    const purged = repository.purgeExpiredTrash(
      database,
      user.id,
      nowMs - config.trashRetentionMs,
    )
    const rows = repository.listTrash(database, user.id)
    return {
      letters: serializeRows(rows, user),
      purged,
      retentionDays: Math.round(config.trashRetentionMs / (24 * 60 * 60 * 1000)),
    }
  }

  function restoreTrash(user, letterId) {
    if (!repository.restoreTrash(database, user.id, letterId)) {
      throw new PostOfficeError('回收站中没有这封信', 404)
    }
    return { restored: true }
  }

  function purgeTrash(user, letterId) {
    const row = findOrThrow(letterId)
    if (row.recipient_id !== user.id || row.deleted_at === null) {
      throw new PostOfficeError('回收站中没有这封信', 404)
    }
    attachmentStore.removeLetterAttachments(letterId)
    repository.deleteLetter(database, letterId)
    return { deleted: true }
  }

  function uploadAttachments(user, files) {
    try {
      return attachmentStore.save(user, files)
    } catch (error) {
      if (error instanceof AttachmentError) throw new PostOfficeError(error.message, error.status)
      throw error
    }
  }

  function deletePendingAttachment(user, attachmentId) {
    try {
      return attachmentStore.removePending(user, attachmentId)
    } catch (error) {
      if (error instanceof AttachmentError) throw new PostOfficeError(error.message, error.status)
      throw error
    }
  }

  function attachmentForDownload(user, attachmentId) {
    try {
      const row = attachmentStore.getForDownload(user, attachmentId)
      return { row, filePath: attachmentStore.filePathOf(row) }
    } catch (error) {
      if (error instanceof AttachmentError) throw new PostOfficeError(error.message, error.status)
      throw error
    }
  }

  function defaultSettings() {
    return {
      notifyInApp: config.notifyInApp,
      emailDigest: false,
      // 城市只用于笔友航线里程统计；不填也能正常收发信。
      cityId: null,
    }
  }

  function getSettings(userId) {
    const row = repository.readSettings(database, userId)
    if (!row) return defaultSettings()
    try {
      const parsed = JSON.parse(row.settings_json)
      return { ...defaultSettings(), ...(parsed && typeof parsed === 'object' ? parsed : {}) }
    } catch {
      return defaultSettings()
    }
  }

  function saveSettings(user, body = {}) {
    const allowed = new Set(['notifyInApp', 'emailDigest', 'cityId'])
    const updates = {}
    for (const [key, value] of Object.entries(body)) {
      if (!allowed.has(key)) throw new PostOfficeError('设置项无效')
      if (key === 'cityId') {
        if (value === null || value === '') {
          updates.cityId = null
          continue
        }
        if (typeof value !== 'string' || !findCity(value)) {
          throw new PostOfficeError('城市不存在，请从列表里选择')
        }
        updates.cityId = value
        continue
      }
      if (typeof value !== 'boolean') throw new PostOfficeError('设置项必须是布尔值')
      updates[key] = value
    }
    if (Object.keys(updates).length === 0) {
      throw new PostOfficeError('没有可保存的设置')
    }
    const settings = { ...getSettings(user.id), ...updates }
    repository.writeSettings(database, user.id, settings, now())
    return settings
  }

  function listCities() {
    return {
      cities: CITIES.map(({ id, name, country, lat, lon }) => ({ id, name, country, lat, lon })),
    }
  }

  // 取某人的城市，未设置时返回 null。
  function cityOf(userId) {
    return findCity(getSettings(userId).cityId)
  }

  // 笔友航线：两人之间的全部信件 + 里程/次数/城市统计，供前端画连线图。
  function penPalRoute(user, penPalId) {
    const targetId = readId(penPalId, '笔友 ID 无效')
    if (targetId === user.id) throw new PostOfficeError('不能查看自己的航线', 400)
    const target = findUserById(database, targetId)
    if (!target || target.status !== 'active') throw new PostOfficeError('成员不存在', 404)

    const mine = cityOf(user.id)
    const theirs = cityOf(targetId)
    const segmentKm = mine && theirs ? haversineKm(mine, theirs) : 0
    const rows = repository.listLettersBetween(database, user.id, targetId)
    // 没有任何往来时不返回对方信息，避免用 ID 探测陌生人。
    if (rows.length === 0) throw new PostOfficeError('你们还没有往来信件', 404)
    const cities = new Set()
    const countries = new Set()
    for (const city of [mine, theirs]) {
      if (!city) continue
      cities.add(city.name)
      countries.add(city.country)
    }

    const letters = rows.map((row) => ({
      id: row.id,
      direction: row.sender_id === user.id ? 'out' : 'in',
      note: row.note,
      trackTitle: row.track_title,
      trackArtist: row.track_artist,
      deliverAt: row.deliver_at,
      distanceKm: segmentKm,
    }))

    return {
      penPal: { id: target.id, nickname: target.nickname },
      me: { city: mine ? { id: mine.id, name: mine.name, country: mine.country, lat: mine.lat, lon: mine.lon } : null },
      penPalCity: theirs
        ? { id: theirs.id, name: theirs.name, country: theirs.country, lat: theirs.lat, lon: theirs.lon }
        : null,
      missingCity: { me: !mine, penPal: !theirs },
      stats: {
        letters: rows.length,
        distanceKm: Math.round(segmentKm * rows.length),
        cities: cities.size,
        countries: countries.size,
        firstAt: rows.length ? rows[rows.length - 1].deliver_at : null,
        lastAt: rows.length ? rows[0].deliver_at : null,
      },
      letters: letters.slice(0, 10),
    }
  }

  function listBlocks(user) {
    return {
      blocks: repository.listBlocks(database, user.id).map((row) => ({
        id: row.user_id,
        nickname: row.nickname,
        createdAt: row.created_at,
      })),
    }
  }

  function blockUser(user, targetId) {
    const id = readId(targetId, '成员 ID 无效')
    if (id === user.id) throw new PostOfficeError('不能拒收自己的信')
    const target = findUserById(database, id)
    if (!target || target.status !== 'active') {
      throw new PostOfficeError('成员不存在', 404)
    }
    repository.addBlock(database, user.id, id, now())
    return { blocked: true, userId: id }
  }

  function unblockUser(user, targetId) {
    const id = readId(targetId, '成员 ID 无效')
    const removed = repository.removeBlock(database, user.id, id)
    return { blocked: false, userId: id, removed }
  }

  return {
    attachmentForDownload,
    blockUser,
    createLetter,
    deletePendingAttachment,
    listFriendBoard,
    removeFriend,
    respondFriendRequest,
    searchFriend,
    sendFriendRequest,
    deleteLetter,
    getCollection,
    getLetter,
    getOverview,
    getSettings,
    listBlocks,
    listCities,
    listInbox,
    listMembers,
    listOutbox,
    listPenPals,
    penPalRoute,
    listThread,
    listTrash,
    listWall,
    markRead,
    purgeTrash,
    restoreTrash,
    saveSettings,
    search,
    unblockUser,
    updateLetter,
    uploadAttachments,
  }
}

module.exports = {
  PostOfficeError,
  TRACK_KEY_PATTERN,
  assertTransition,
  createPostOfficeService,
  decodeCursor,
  effectiveStatus,
  encodeCursor,
  evaluateRule,
  isNightDelivery,
  parseTrackKey,
  sanitizeNote,
  serializeLetter,
}
