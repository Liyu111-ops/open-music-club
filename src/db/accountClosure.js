const { createHash } = require('node:crypto');

const digest = (value) => createHash('sha256').update(value).digest('hex');

// 调用方在同一事务内校验当前身份并注销，其他成员的公开审核记录保留。
function deleteAccountData(db, { id, email }) {
  const ownApplications = 'SELECT id FROM access_requests WHERE email = ?';
  db.prepare(`DELETE FROM access_mail_jobs WHERE application_id IN (${ownApplications})`).run(
    email,
  );
  db.prepare(`DELETE FROM access_tokens WHERE application_id IN (${ownApplications})`).run(email);
  db.prepare(`DELETE FROM access_workflow WHERE application_id IN (${ownApplications})`).run(email);
  db.prepare('DELETE FROM access_requests WHERE email = ?').run(email);
  db.prepare('UPDATE access_requests SET reviewed_by = NULL WHERE reviewed_by = ?').run(id);
  db.prepare('DELETE FROM access_resend_limits WHERE email_digest IN (?, ?)').run(
    digest(email),
    digest(`omc:access:activation:${email}`),
  );
  db.prepare('DELETE FROM password_reset_requests WHERE email_digest = ?').run(digest(email));
  db.prepare('DELETE FROM download_logs WHERE user_id = ?').run(id);
  // 外键负责删除个人数据及好友关系，并将保留歌曲的上传者设为空。
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

module.exports = { deleteAccountData };
