// 乐笺邮局运行参数。限额默认值同时写入 post_config 表，管理员可在后台调整；
// 这里只保留“默认值 + 合法取值范围 + 与内容无关的协议常量”。
const DAY_MS = 24 * 60 * 60 * 1000

// 明信片附件：只接受下列类型，服务端会再核对文件头，不能只信扩展名。
const ATTACHMENT_TYPES = Object.freeze({
  'image/jpeg': { ext: '.jpg', kind: 'image', magic: 'jpg' },
  'image/png': { ext: '.png', kind: 'image', magic: 'png' },
  'image/webp': { ext: '.webp', kind: 'image', magic: 'webp' },
  'image/gif': { ext: '.gif', kind: 'image', magic: 'gif' },
  'application/pdf': { ext: '.pdf', kind: 'file', magic: 'pdf' },
  'text/plain': { ext: '.txt', kind: 'file', magic: 'text' },
  'application/zip': { ext: '.zip', kind: 'file', magic: 'zip' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    ext: '.docx', kind: 'file', magic: 'zip',
  },
})

const DEFAULT_LIMITS = Object.freeze({
  // 每人每天最多寄出多少封（草稿不计入）。
  dailySendLimit: 20,
  // 每人每天最多给同一个人寄出多少封。
  dailyRecipientLimit: 5,
  // 同时处于“已预约、尚未送达”状态的信件上限。
  inFlightLimit: 50,
})

const LIMIT_BOUNDS = Object.freeze({
  dailySendLimit: { min: 1, max: 200 },
  dailyRecipientLimit: { min: 1, max: 50 },
  inFlightLimit: { min: 1, max: 500 },
})

const CONFIG_KEYS = Object.freeze({
  dailySendLimit: 'daily_send_limit',
  dailyRecipientLimit: 'daily_recipient_limit',
  inFlightLimit: 'in_flight_limit',
})

const DEFAULT_CONFIG = Object.freeze({
  // 短笺为纯文本，不做富文本，避免新增文件存储。
  noteMaxLength: 300,
  // 定时投递至少 60 秒后，最多一年内；时光信复用同一条协议。
  minDelayMs: 60 * 1000,
  maxDelayMs: 365 * DAY_MS,
  // 列表默认 20 条，最多 50 条（keyset 分页）。
  pageSize: 20,
  maxPageSize: 50,
  wallPageSize: 12,
  // 回收站在 30 天内可恢复；清理采用“访问时顺带清理”的惰性策略。
  trashRetentionMs: 30 * DAY_MS,
  // 站内通知默认开启；邮件通知默认关闭，避免课程演示环境没有 SMTP。
  notifyInApp: true,
  mailEnabled: false,
  // 附件：单封最多 3 个、单个 5MB、合计 10MB；文件落在 storage 下，不通过静态目录暴露。
  attachmentDirectory: 'storage/post-attachments',
  maxAttachments: 3,
  maxAttachmentBytes: 5 * 1024 * 1024,
  maxAttachmentTotalBytes: 10 * 1024 * 1024,
  attachmentTypes: ATTACHMENT_TYPES,
})

function readLimit(value, fallback, bounds) {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < bounds.min || parsed > bounds.max) {
    return fallback
  }
  return parsed
}

function createPostOfficeConfig(overrides = {}) {
  const merged = { ...DEFAULT_CONFIG, ...overrides }
  const limits = {
    dailySendLimit: readLimit(
      overrides.limits?.dailySendLimit,
      DEFAULT_LIMITS.dailySendLimit,
      LIMIT_BOUNDS.dailySendLimit,
    ),
    dailyRecipientLimit: readLimit(
      overrides.limits?.dailyRecipientLimit,
      DEFAULT_LIMITS.dailyRecipientLimit,
      LIMIT_BOUNDS.dailyRecipientLimit,
    ),
    inFlightLimit: readLimit(
      overrides.limits?.inFlightLimit,
      DEFAULT_LIMITS.inFlightLimit,
      LIMIT_BOUNDS.inFlightLimit,
    ),
  }
  return Object.freeze({
    ...merged,
    limits: Object.freeze(limits),
    limitBounds: LIMIT_BOUNDS,
    configKeys: CONFIG_KEYS,
    defaults: DEFAULT_LIMITS,
  })
}

function validateLimitValue(key, value) {
  const bounds = LIMIT_BOUNDS[key]
  if (!bounds) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < bounds.min || parsed > bounds.max) {
    return null
  }
  return parsed
}

module.exports = {
  ATTACHMENT_TYPES,
  CONFIG_KEYS,
  DAY_MS,
  DEFAULT_CONFIG,
  DEFAULT_LIMITS,
  LIMIT_BOUNDS,
  createPostOfficeConfig,
  validateLimitValue,
}
