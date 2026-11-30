// 乐笺邮局建表脚本。
// 独立成文件，宿主只需要在 initializeSchema（或各自的 schema 初始化处）末尾调用一次即可。
// 包含：信件、邮票、信纸、拒收名单、个人设置、限额配置、好友关系、明信片附件。
// 所有语句都是 IF NOT EXISTS，重复调用安全。
const { DEFAULT_LIMITS } = require('../config/postOffice')

function initializePostOfficeSchema(database) {
  database.exec(`
-- 乐笺邮局：信件本体。时间统一使用 epoch 毫秒，便于前后端直接比较。
-- deliver_at 是“送达时间”，读写查询都以它为唯一可见性依据（惰性投递）。
CREATE TABLE IF NOT EXISTS post_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES post_letters(id) ON DELETE SET NULL,
  root_id INTEGER,
  track_key TEXT,
  track_title TEXT,
  track_artist TEXT,
  note TEXT NOT NULL DEFAULT '',
  stationery_id TEXT,
  stamp_id TEXT,
  anon_name TEXT,
  deliver_at INTEGER,
  read_at INTEGER,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'delivered', 'read', 'hidden')),
  pub_sender_ok INTEGER NOT NULL DEFAULT 0 CHECK (pub_sender_ok IN (0, 1)),
  pub_recipient_ok INTEGER NOT NULL DEFAULT 0 CHECK (pub_recipient_ok IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS index_post_letters_inbox
  ON post_letters(recipient_id, deliver_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS index_post_letters_outbox
  ON post_letters(sender_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS index_post_letters_root
  ON post_letters(root_id, created_at, id);
CREATE INDEX IF NOT EXISTS index_post_letters_wall
  ON post_letters(pub_sender_ok, pub_recipient_ok, deliver_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS index_post_letters_status
  ON post_letters(status, created_at DESC);

-- 邮票与信纸：主键即幂等，重复结算不会重复发放。
CREATE TABLE IF NOT EXISTS post_user_stamps (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stamp_id TEXT NOT NULL,
  letter_id INTEGER,
  acquired_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, stamp_id)
);

CREATE TABLE IF NOT EXISTS post_user_stationery (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stationery_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, stationery_id)
);

-- 拒收名单：投递时拦截，阻断的是“新的投递”，不删除历史信件。
CREATE TABLE IF NOT EXISTS post_blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

-- 个人偏好用小 JSON 保存；规模小，不为此拆宽表。
CREATE TABLE IF NOT EXISTS post_user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings_json TEXT NOT NULL
    CHECK (json_valid(settings_json) AND length(settings_json) <= 2000),
  updated_at INTEGER NOT NULL
);

-- 管理员可调的限额参数（每日 20 / 单人 5 / 在途 50 的初始值）。
CREATE TABLE IF NOT EXISTS post_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 好友关系：一条记录代表一次好友申请，accepted 即双方互为好友。
-- 邮局只允许好友之间寄信与收信，因此这张表是投递权限的唯一依据。
CREATE TABLE IF NOT EXISTS post_friend_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at INTEGER NOT NULL,
  responded_at INTEGER,
  UNIQUE (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);

CREATE INDEX IF NOT EXISTS index_post_friend_requests_inbox
  ON post_friend_requests(addressee_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS index_post_friend_requests_outbox
  ON post_friend_requests(requester_id, status, created_at DESC);

-- 明信片附件：图片或文件先上传为“未绑定”（letter_id 为空），保存信件时再绑定。
-- 文件本体在 storage/post-attachments 下，数据库只存元数据，下载必须走登录校验接口。
CREATE TABLE IF NOT EXISTS post_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  letter_id INTEGER REFERENCES post_letters(id) ON DELETE CASCADE,
  uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS index_post_attachments_letter
  ON post_attachments(letter_id, id);
CREATE INDEX IF NOT EXISTS index_post_attachments_pending
  ON post_attachments(uploader_id, created_at DESC) WHERE letter_id IS NULL;

INSERT OR IGNORE INTO post_config (key, value) VALUES
  ('daily_send_limit', '${DEFAULT_LIMITS.dailySendLimit}'),
  ('daily_recipient_limit', '${DEFAULT_LIMITS.dailyRecipientLimit}'),
  ('in_flight_limit', '${DEFAULT_LIMITS.inFlightLimit}');
  `)
}

module.exports = {
  initializePostOfficeSchema,
}
