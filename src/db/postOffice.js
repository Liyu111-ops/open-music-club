// 乐笺邮局数据访问层：只做参数化 SQL 与字段映射，不包含权限判断。
// 统一可见性条件集中在本文件顶部，收件箱、未读数、墙上信件、检索共用同一份，
// 避免出现“列表能看到、红点却不算”的口径不一致。
const { CONFIG_KEYS } = require('../config/postOffice')

// 收件人可见：已送达、未删除、未被管理员隐藏。
const RECIPIENT_VISIBLE = `l.recipient_id = ?
  AND l.deliver_at IS NOT NULL
  AND l.deliver_at <= ?
  AND l.deleted_at IS NULL
  AND l.status <> 'hidden'`

// 已送达（用于统计与邮票结算）：状态可能仍停留在 scheduled，因此以 deliver_at 为准。
const DELIVERED = `l.deliver_at IS NOT NULL
  AND l.deliver_at <= ?
  AND l.status IN ('scheduled', 'delivered', 'read')`

// 发件箱的“展示状态”：定时信到点后没有任何定时任务去改写 status，
// 因此筛选与计数必须用同一个派生表达式，否则会出现
// “列表显示已送达、按已送达筛选却找不到”的口径分裂。
const OUTBOX_STATUS = `(CASE
    WHEN l.status = 'scheduled' AND l.deliver_at IS NOT NULL AND l.deliver_at <= ?
      THEN 'delivered'
    ELSE l.status
  END)`

const LETTER_COLUMNS = `l.*, s.nickname AS sender_nickname, s.email AS sender_email,
  r.nickname AS recipient_nickname, r.email AS recipient_email`

const LETTER_JOINS = `FROM post_letters l
  JOIN users s ON s.id = l.sender_id
  JOIN users r ON r.id = l.recipient_id`

function findLetter(database, id) {
  return database
    .prepare(`SELECT ${LETTER_COLUMNS} ${LETTER_JOINS} WHERE l.id = ?`)
    .get(id)
}

function createLetter(database, values) {
  const result = database
    .prepare(
      `INSERT INTO post_letters (
        sender_id, recipient_id, parent_id, root_id,
        track_key, track_title, track_artist, note,
        stationery_id, stamp_id, anon_name, deliver_at, read_at,
        status, pub_sender_ok, pub_recipient_ok, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.senderId,
      values.recipientId,
      values.parentId ?? null,
      values.rootId ?? null,
      values.trackKey ?? null,
      values.trackTitle ?? null,
      values.trackArtist ?? null,
      values.note ?? '',
      values.stationeryId ?? null,
      values.stampId ?? null,
      values.anonName ?? null,
      values.deliverAt ?? null,
      values.readAt ?? null,
      values.status,
      values.pubSenderOk ? 1 : 0,
      values.pubRecipientOk ? 1 : 0,
      values.createdAt,
      values.updatedAt,
    )
  return findLetter(database, result.lastInsertRowid)
}

const LETTER_UPDATE_COLUMNS = Object.freeze({
  recipientId: 'recipient_id',
  parentId: 'parent_id',
  rootId: 'root_id',
  trackKey: 'track_key',
  trackTitle: 'track_title',
  trackArtist: 'track_artist',
  note: 'note',
  stationeryId: 'stationery_id',
  stampId: 'stamp_id',
  anonName: 'anon_name',
  deliverAt: 'deliver_at',
  readAt: 'read_at',
  status: 'status',
  pubSenderOk: 'pub_sender_ok',
  pubRecipientOk: 'pub_recipient_ok',
  deletedAt: 'deleted_at',
  updatedAt: 'updated_at',
})

function updateLetter(database, id, changes) {
  const assignments = []
  const parameters = []
  for (const [key, column] of Object.entries(LETTER_UPDATE_COLUMNS)) {
    if (!Object.prototype.hasOwnProperty.call(changes, key)) continue
    assignments.push(`${column} = ?`)
    const value = changes[key]
    parameters.push(
      key === 'pubSenderOk' || key === 'pubRecipientOk'
        ? value
          ? 1
          : 0
        : value,
    )
  }
  if (assignments.length === 0) return findLetter(database, id)
  parameters.push(id)
  database
    .prepare(`UPDATE post_letters SET ${assignments.join(', ')} WHERE id = ?`)
    .run(...parameters)
  return findLetter(database, id)
}

function deleteLetter(database, id) {
  return database.prepare('DELETE FROM post_letters WHERE id = ?').run(id).changes > 0
}

function cursorClause(column, cursor, conditions, parameters) {
  if (!cursor) return
  conditions.push(`(${column} < ? OR (${column} = ? AND l.id < ?))`)
  parameters.push(cursor.sortAt, cursor.sortAt, cursor.id)
}

function listInbox(database, userId, options = {}) {
  const { now = Date.now(), limit = 20, cursor = null } = options
  const conditions = [RECIPIENT_VISIBLE]
  const parameters = [userId, now]
  if (options.unreadOnly) conditions.push('l.read_at IS NULL')
  if (options.penPalId) {
    conditions.push('l.sender_id = ?')
    parameters.push(options.penPalId)
  }
  if (options.source === 'local' || options.source === 'netease') {
    conditions.push('l.track_key LIKE ?')
    parameters.push(`${options.source}:%`)
  }
  cursorClause('l.deliver_at', cursor, conditions, parameters)
  parameters.push(limit)
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.deliver_at DESC, l.id DESC
       LIMIT ?`,
    )
    .all(...parameters)
}

function countInboxUnread(database, userId, now = Date.now()) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count ${LETTER_JOINS}
       WHERE ${RECIPIENT_VISIBLE} AND l.read_at IS NULL`,
    )
    .get(userId, now).count
}

function listOutbox(database, userId, options = {}) {
  const { limit = 20, cursor = null, now = Date.now() } = options
  const conditions = ['l.sender_id = ?']
  const parameters = [userId]
  if (options.status) {
    conditions.push(`${OUTBOX_STATUS} = ?`)
    parameters.push(now, options.status)
  }
  cursorClause('l.created_at', cursor, conditions, parameters)
  parameters.push(limit)
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT ?`,
    )
    .all(...parameters)
}

function countOutboxByStatus(database, userId, now = Date.now()) {
  const rows = database
    .prepare(
      `SELECT ${OUTBOX_STATUS} AS status, COUNT(*) AS count
       FROM post_letters l
       WHERE l.sender_id = ?
       GROUP BY status`,
    )
    .all(now, userId)
  return Object.fromEntries(rows.map((row) => [row.status, row.count]))
}

function listThread(database, rootId) {
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE l.root_id = ? OR l.id = ?
       ORDER BY l.created_at ASC, l.id ASC`,
    )
    .all(rootId, rootId)
}

function threadLength(database, rootId) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count FROM post_letters
       WHERE (root_id = ? OR id = ?) AND status <> 'hidden'`,
    )
    .get(rootId, rootId).count
}

// 批量取长卷长度，列表序列化时一次查完，避免逐封统计。
function threadLengths(database, rootIds) {
  const unique = [...new Set(rootIds)]
  if (unique.length === 0) return new Map()
  const placeholders = unique.map(() => '?').join(',')
  const rows = database
    .prepare(
      `SELECT COALESCE(root_id, id) AS root, COUNT(*) AS count
       FROM post_letters
       WHERE (root_id IN (${placeholders}) OR id IN (${placeholders}))
         AND status <> 'hidden'
       GROUP BY COALESCE(root_id, id)`,
    )
    .all(...unique, ...unique)
  return new Map(rows.map((row) => [row.root, row.count]))
}

// 寄件人的第一次送达时间，用于派生“首日封”邮戳。
function firstDeliveries(database, senderIds, now) {
  const unique = [...new Set(senderIds)]
  if (unique.length === 0) return new Map()
  const placeholders = unique.map(() => '?').join(',')
  const rows = database
    .prepare(
      `SELECT l.sender_id, MIN(l.deliver_at) AS first_at
       FROM post_letters l
       WHERE l.sender_id IN (${placeholders}) AND ${DELIVERED}
       GROUP BY l.sender_id`,
    )
    .all(...unique, now)
  return new Map(rows.map((row) => [row.sender_id, row.first_at]))
}

// 两个人之间（双向）所有已送达/在途的信件，按送达时间倒序；用于笔友航线图。
function listLettersBetween(database, first, second) {
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE ((l.sender_id = ? AND l.recipient_id = ?)
           OR (l.sender_id = ? AND l.recipient_id = ?))
         AND l.status <> 'hidden'
         AND l.deliver_at IS NOT NULL
       ORDER BY l.deliver_at DESC, l.id DESC`,
    )
    .all(first, second, second, first)
}

function listPenPalsSent(database, userId, now) {
  return database
    .prepare(
      `SELECT l.recipient_id AS user_id, COUNT(*) AS count,
              MIN(l.deliver_at) AS first_at, MAX(l.deliver_at) AS last_at,
              SUM(CASE WHEN l.anon_name IS NOT NULL THEN 1 ELSE 0 END) AS anonymous_count
       ${LETTER_JOINS}
       WHERE l.sender_id = ? AND ${DELIVERED}
       GROUP BY l.recipient_id`,
    )
    .all(userId, now)
}

function listPenPalsReceived(database, userId, now) {
  return database
    .prepare(
      `SELECT l.sender_id AS user_id, COUNT(*) AS count,
              MIN(l.deliver_at) AS first_at, MAX(l.deliver_at) AS last_at,
              SUM(CASE WHEN l.anon_name IS NOT NULL THEN 1 ELSE 0 END) AS anonymous_count
       ${LETTER_JOINS}
       WHERE l.recipient_id = ? AND ${DELIVERED}
         AND l.deleted_at IS NULL
       GROUP BY l.sender_id`,
    )
    .all(userId, now)
}

function listUsersByIds(database, ids) {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  return database
    .prepare(`SELECT id, nickname FROM users WHERE id IN (${placeholders})`)
    .all(...ids)
}

function listWall(database, options = {}) {
  const { now = Date.now(), limit = 12, cursor = null } = options
  const conditions = [
    'l.pub_sender_ok = 1',
    'l.pub_recipient_ok = 1',
    `l.status IN ('delivered', 'read')`,
    'l.deleted_at IS NULL',
    'l.deliver_at IS NOT NULL',
    'l.deliver_at <= ?',
  ]
  const parameters = [now]
  cursorClause('l.deliver_at', cursor, conditions, parameters)
  parameters.push(limit)
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.deliver_at DESC, l.id DESC
       LIMIT ?`,
    )
    .all(...parameters)
}

function searchLetters(database, userId, options = {}) {
  const { now = Date.now(), limit = 20, cursor = null, pattern } = options
  const conditions = [
    '(l.sender_id = ? OR (l.recipient_id = ? AND l.deliver_at IS NOT NULL AND l.deliver_at <= ? AND l.deleted_at IS NULL))',
    `l.status <> 'hidden'`,
    `(l.note LIKE ? ESCAPE '\\'
      OR COALESCE(l.track_title, '') LIKE ? ESCAPE '\\'
      OR COALESCE(l.track_artist, '') LIKE ? ESCAPE '\\')`,
  ]
  const parameters = [userId, userId, now, pattern, pattern, pattern]
  cursorClause('COALESCE(l.deliver_at, l.created_at)', cursor, conditions, parameters)
  parameters.push(limit)
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(l.deliver_at, l.created_at) DESC, l.id DESC
       LIMIT ?`,
    )
    .all(...parameters)
}

function listTrash(database, userId) {
  return database
    .prepare(
      `SELECT ${LETTER_COLUMNS} ${LETTER_JOINS}
       WHERE l.recipient_id = ? AND l.deleted_at IS NOT NULL
       ORDER BY l.deleted_at DESC, l.id DESC`,
    )
    .all(userId)
}

function purgeExpiredTrash(database, userId, before) {
  return database
    .prepare(
      `DELETE FROM post_letters
       WHERE recipient_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?`,
    )
    .run(userId, before).changes
}

function restoreTrash(database, userId, letterId) {
  return database
    .prepare(
      `UPDATE post_letters SET deleted_at = NULL, updated_at = ?
       WHERE id = ? AND recipient_id = ? AND deleted_at IS NOT NULL`,
    )
    .run(Date.now(), letterId, userId).changes > 0
}

function listMembers(database, userId) {
  return database
    .prepare(
      `SELECT id, nickname, role FROM users
       WHERE status = 'active' AND id <> ?
       ORDER BY nickname COLLATE NOCASE ASC, id ASC`,
    )
    .all(userId)
}

// ---- 限额统计 ----

function countSentSince(database, userId, since) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count FROM post_letters
       WHERE sender_id = ? AND status <> 'draft' AND created_at >= ?`,
    )
    .get(userId, since).count
}

function countSentToRecipientSince(database, userId, recipientId, since) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count FROM post_letters
       WHERE sender_id = ? AND recipient_id = ?
         AND status <> 'draft' AND created_at >= ?`,
    )
    .get(userId, recipientId, since).count
}

function countInFlight(database, userId, now) {
  return database
    .prepare(
      `SELECT COUNT(*) AS count FROM post_letters
       WHERE sender_id = ? AND status = 'scheduled' AND deliver_at > ?`,
    )
    .get(userId, now).count
}

// ---- 邮票 / 信纸 ----

function grantStamp(database, userId, stampId, letterId, now) {
  return (
    database
      .prepare(
        `INSERT OR IGNORE INTO post_user_stamps (user_id, stamp_id, letter_id, acquired_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(userId, stampId, letterId ?? null, now).changes > 0
  )
}

function listUserStamps(database, userId) {
  return database
    .prepare(
      `SELECT stamp_id, letter_id, acquired_at FROM post_user_stamps
       WHERE user_id = ? ORDER BY acquired_at ASC, stamp_id ASC`,
    )
    .all(userId)
}

function hasStamp(database, userId, stampId) {
  return Boolean(
    database
      .prepare('SELECT 1 FROM post_user_stamps WHERE user_id = ? AND stamp_id = ?')
      .get(userId, stampId),
  )
}

function grantStationery(database, userId, stationeryId, now) {
  return (
    database
      .prepare(
        `INSERT OR IGNORE INTO post_user_stationery (user_id, stationery_id, acquired_at)
         VALUES (?, ?, ?)`,
      )
      .run(userId, stationeryId, now).changes > 0
  )
}

function listUserStationery(database, userId) {
  return database
    .prepare(
      `SELECT stationery_id, acquired_at FROM post_user_stationery
       WHERE user_id = ? ORDER BY acquired_at ASC, stationery_id ASC`,
    )
    .all(userId)
}

function hasStationery(database, userId, stationeryId) {
  return Boolean(
    database
      .prepare('SELECT 1 FROM post_user_stationery WHERE user_id = ? AND stationery_id = ?')
      .get(userId, stationeryId),
  )
}

function collectionStats(database, userId, now, monthStart) {
  const sent = database
    .prepare(
      `SELECT COUNT(*) AS count, MAX(l.id) AS latest_id
       FROM post_letters l
       WHERE l.sender_id = ? AND ${DELIVERED}`,
    )
    .get(userId, now)
  const received = database
    .prepare(
      `SELECT COUNT(*) AS count, MAX(l.id) AS latest_id
       FROM post_letters l
       WHERE l.recipient_id = ? AND ${DELIVERED} AND l.deleted_at IS NULL`,
    )
    .get(userId, now)
  const replies = database
    .prepare(
      `SELECT COUNT(*) AS count, MAX(l.id) AS latest_id
       FROM post_letters l
       WHERE l.sender_id = ? AND l.parent_id IS NOT NULL AND ${DELIVERED}`,
    )
    .get(userId, now)
  const selfLetter = database
    .prepare(
      `SELECT 1 AS found FROM post_letters l
       WHERE l.sender_id = ? AND l.recipient_id = ? AND ${DELIVERED} LIMIT 1`,
    )
    .get(userId, userId, now)
  const night = database
    .prepare(
      `SELECT 1 AS found FROM post_letters l
       WHERE l.sender_id = ? AND ${DELIVERED}
         AND CAST(strftime('%H', l.deliver_at / 1000, 'unixepoch', 'localtime') AS INTEGER) BETWEEN 0 AND 5
       LIMIT 1`,
    )
    .get(userId, now)
  const month = database
    .prepare(
      `SELECT 1 AS found FROM post_letters l
       WHERE l.sender_id = ? AND ${DELIVERED} AND l.deliver_at >= ?
       LIMIT 1`,
    )
    .get(userId, now, monthStart)
  const thread = database
    .prepare(
      `SELECT COALESCE(MAX(length), 0) AS value FROM (
         SELECT COUNT(*) AS length FROM post_letters l
         WHERE (l.sender_id = ? OR l.recipient_id = ?) AND l.status <> 'hidden'
         GROUP BY COALESCE(l.root_id, l.id)
       )`,
    )
    .get(userId, userId)
  const peers = database
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT l.recipient_id AS peer FROM post_letters l
         WHERE l.sender_id = ? AND ${DELIVERED}
         UNION
         SELECT l.sender_id AS peer FROM post_letters l
         WHERE l.recipient_id = ? AND ${DELIVERED} AND l.deleted_at IS NULL
       )`,
    )
    .get(userId, now, userId, now)
  return {
    sent: sent.count,
    latestSentId: sent.latest_id,
    received: received.count,
    latestReceivedId: received.latest_id,
    replies: replies.count,
    latestReplyId: replies.latest_id,
    distinctPenPals: peers.count,
    selfLetter: Boolean(selfLetter),
    nightDelivery: Boolean(night),
    monthLetter: Boolean(month),
    maxThreadLength: thread.value,
  }
}

// ---- 拒收名单 ----

function isBlocked(database, blockerId, blockedId) {
  return Boolean(
    database
      .prepare('SELECT 1 FROM post_blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(blockerId, blockedId),
  )
}

function listBlocks(database, userId) {
  return database
    .prepare(
      `SELECT b.blocked_id AS user_id, u.nickname, b.created_at
       FROM post_blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = ?
       ORDER BY b.created_at DESC`,
    )
    .all(userId)
}

function addBlock(database, blockerId, blockedId, now) {
  return (
    database
      .prepare(
        `INSERT OR IGNORE INTO post_blocks (blocker_id, blocked_id, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(blockerId, blockedId, now).changes > 0
  )
}

function removeBlock(database, blockerId, blockedId) {
  return (
    database
      .prepare('DELETE FROM post_blocks WHERE blocker_id = ? AND blocked_id = ?')
      .run(blockerId, blockedId).changes > 0
  )
}

// ---- 个人设置 ----

function readSettings(database, userId) {
  return database
    .prepare('SELECT settings_json FROM post_user_settings WHERE user_id = ?')
    .get(userId)
}

function writeSettings(database, userId, settings, now) {
  database
    .prepare(
      `INSERT INTO post_user_settings (user_id, settings_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         settings_json = excluded.settings_json,
         updated_at = excluded.updated_at`,
    )
    .run(userId, JSON.stringify(settings), now)
}

// ---- 管理员参数 ----

function readConfig(database) {
  const rows = database.prepare('SELECT key, value FROM post_config').all()
  return Object.fromEntries(rows.map((row) => [row.key, row.value]))
}

function writeConfig(database, limits) {
  const write = database.transaction(() => {
    const statement = database.prepare(
      `INSERT INTO post_config (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    for (const [name, value] of Object.entries(limits)) {
      const key = CONFIG_KEYS[name]
      if (!key) continue
      statement.run(key, String(value))
    }
  })
  write()
}

// ---- 好友关系 ----

// 按邮箱精确查找可申请的用户（只返回启用中的账号，避免把停用账号暴露出去）。
function findActiveUserByEmail(database, email) {
  return database
    .prepare(
      `SELECT id, nickname, email FROM users
       WHERE lower(email) = lower(?) AND status = 'active'`,
    )
    .get(email) || null
}

// 两人之间的好友记录：无论谁发起，都按双向查询，取最新一条。
function findFriendRequestBetween(database, first, second) {
  return database
    .prepare(
      `SELECT * FROM post_friend_requests
       WHERE (requester_id = ? AND addressee_id = ?)
          OR (requester_id = ? AND addressee_id = ?)
       ORDER BY id DESC
       LIMIT 1`,
    )
    .get(first, second, second, first) || null
}

function areFriends(database, first, second) {
  if (first === second) return true
  return Boolean(
    database
      .prepare(
        `SELECT 1 FROM post_friend_requests
         WHERE status = 'accepted'
           AND ((requester_id = ? AND addressee_id = ?)
             OR (requester_id = ? AND addressee_id = ?))`,
      )
      .get(first, second, second, first),
  )
}

function createFriendRequest(database, requesterId, addresseeId, now) {
  const result = database
    .prepare(
      `INSERT INTO post_friend_requests (requester_id, addressee_id, status, created_at)
       VALUES (?, ?, 'pending', ?)`,
    )
    .run(requesterId, addresseeId, now)
  return Number(result.lastInsertRowid)
}

function respondFriendRequest(database, requestId, addresseeId, status, now) {
  return (
    database
      .prepare(
        `UPDATE post_friend_requests
         SET status = ?, responded_at = ?
         WHERE id = ? AND addressee_id = ? AND status = 'pending'`,
      )
      .run(status, now, requestId, addresseeId).changes > 0
  )
}

// 被拒绝过的申请可以重新发起：唯一键 (发起人, 接收人) 不允许再插一条，直接把旧记录改回待处理。
function reopenFriendRequest(database, requestId, now) {
  return (
    database
      .prepare(
        `UPDATE post_friend_requests
         SET status = 'pending', created_at = ?, responded_at = NULL
         WHERE id = ? AND status = 'rejected'`,
      )
      .run(now, requestId).changes > 0
  )
}

// 收到的好友申请（待处理）
function listFriendRequests(database, userId) {
  return database
    .prepare(
      `SELECT r.id, r.created_at, u.id AS user_id, u.nickname, u.email
       FROM post_friend_requests r
       JOIN users u ON u.id = r.requester_id
       WHERE r.addressee_id = ? AND r.status = 'pending'
       ORDER BY r.created_at DESC, r.id DESC`,
    )
    .all(userId)
}

// 自己发出、还没被处理的好友申请
function listOutgoingFriendRequests(database, userId) {
  return database
    .prepare(
      `SELECT r.id, r.created_at, u.id AS user_id, u.nickname, u.email
       FROM post_friend_requests r
       JOIN users u ON u.id = r.addressee_id
       WHERE r.requester_id = ? AND r.status = 'pending'
       ORDER BY r.created_at DESC, r.id DESC`,
    )
    .all(userId)
}

function listFriends(database, userId) {
  return database
    .prepare(
      `SELECT u.id, u.nickname, u.email, r.responded_at AS became_friends_at
       FROM post_friend_requests r
       JOIN users u
         ON u.id = CASE WHEN r.requester_id = ? THEN r.addressee_id ELSE r.requester_id END
       WHERE r.status = 'accepted'
         AND (r.requester_id = ? OR r.addressee_id = ?)
       ORDER BY u.nickname COLLATE NOCASE ASC, u.id ASC`,
    )
    .all(userId, userId, userId)
}

function deleteFriend(database, first, second) {
  return (
    database
      .prepare(
        `DELETE FROM post_friend_requests
         WHERE status = 'accepted'
           AND ((requester_id = ? AND addressee_id = ?)
             OR (requester_id = ? AND addressee_id = ?))`,
      )
      .run(first, second, second, first).changes > 0
  )
}

// 批量读取本地曲目快照，列表不会逐封信查询数据库（避免 N+1）。
function localTrackSnapshots(database, ids) {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map()
  const placeholders = unique.map(() => '?').join(',')
  const rows = database
    .prepare(
      `SELECT id, title, artist, cover_path, mime_type
       FROM uploaded_music WHERE id IN (${placeholders})`,
    )
    .all(...unique)
  return new Map(rows.map((row) => [String(row.id), row]))
}

// —— 明信片附件 ——
function insertAttachment(database, attachment) {
  const result = database
    .prepare(
      `INSERT INTO post_attachments
         (letter_id, uploader_id, kind, original_name, stored_name, mime_type, file_size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      attachment.letterId ?? null,
      attachment.uploaderId,
      attachment.kind,
      attachment.originalName,
      attachment.storedName,
      attachment.mimeType,
      attachment.fileSize,
      attachment.createdAt,
    )
  return Number(result.lastInsertRowid)
}

function findAttachment(database, attachmentId) {
  return database.prepare('SELECT * FROM post_attachments WHERE id = ?').get(attachmentId)
}

function listAttachmentsForLetters(database, letterIds) {
  if (!letterIds.length) return []
  const placeholders = letterIds.map(() => '?').join(', ')
  return database
    .prepare(
      `SELECT * FROM post_attachments WHERE letter_id IN (${placeholders}) ORDER BY id`,
    )
    .all(...letterIds)
}

function listAttachmentsOfLetter(database, letterId) {
  return database
    .prepare('SELECT * FROM post_attachments WHERE letter_id = ? ORDER BY id')
    .all(letterId)
}

function listPendingAttachments(database, uploaderId, ids) {
  if (!ids.length) return []
  const placeholders = ids.map(() => '?').join(', ')
  return database
    .prepare(
      `SELECT * FROM post_attachments
       WHERE id IN (${placeholders}) AND uploader_id = ? AND letter_id IS NULL`,
    )
    .all(...ids, uploaderId)
}

function linkAttachments(database, ids, letterId) {
  if (!ids.length) return
  const placeholders = ids.map(() => '?').join(', ')
  database
    .prepare(
      `UPDATE post_attachments SET letter_id = ?
       WHERE id IN (${placeholders}) AND letter_id IS NULL`,
    )
    .run(letterId, ...ids)
}

function countAttachments(database, letterId) {
  return database
    .prepare('SELECT COUNT(*) AS count FROM post_attachments WHERE letter_id = ?')
    .get(letterId).count
}

// 删除一封信里不在 keepIds 中的附件，返回被删除的行（调用方负责删文件）。
function detachAttachments(database, letterId, keepIds = []) {
  const rows = listAttachmentsOfLetter(database, letterId)
  const keep = new Set(keepIds)
  const removed = rows.filter((row) => !keep.has(row.id))
  if (!removed.length) return []
  const placeholders = removed.map(() => '?').join(', ')
  database.prepare(`DELETE FROM post_attachments WHERE id IN (${placeholders})`).run(...removed.map((row) => row.id))
  return removed
}

function deleteAttachment(database, attachmentId) {
  database.prepare('DELETE FROM post_attachments WHERE id = ?').run(attachmentId)
}

function listStalePendingAttachments(database, before) {
  return database
    .prepare('SELECT * FROM post_attachments WHERE letter_id IS NULL AND created_at < ?')
    .all(before)
}

function listAttachmentsOfLetters(database, letterIds) {
  return listAttachmentsForLetters(database, letterIds)
}

module.exports = {
  addBlock,
  areFriends,
  collectionStats,
  countInFlight,
  countInboxUnread,
  countOutboxByStatus,
  countSentSince,
  countSentToRecipientSince,
  createLetter,
  countAttachments,
  deleteAttachment,
  detachAttachments,
  createFriendRequest,
  deleteFriend,
  deleteLetter,
  findActiveUserByEmail,
  findFriendRequestBetween,
  findAttachment,
  findLetter,
  firstDeliveries,
  grantStamp,
  grantStationery,
  hasStamp,
  hasStationery,
  insertAttachment,
  isBlocked,
  listBlocks,
  listFriendRequests,
  listFriends,
  listAttachmentsForLetters,
  listAttachmentsOfLetter,
  listAttachmentsOfLetters,
  listInbox,
  listLettersBetween,
  listMembers,
  listOutbox,
  listOutgoingFriendRequests,
  listPenPalsReceived,
  listPenPalsSent,
  listPendingAttachments,
  listStalePendingAttachments,
  listThread,
  listTrash,
  listUserStationery,
  listUserStamps,
  listUsersByIds,
  listWall,
  linkAttachments,
  localTrackSnapshots,
  purgeExpiredTrash,
  readConfig,
  reopenFriendRequest,
  respondFriendRequest,
  readSettings,
  removeBlock,
  restoreTrash,
  searchLetters,
  threadLength,
  threadLengths,
  updateLetter,
  writeConfig,
  writeSettings,
}
