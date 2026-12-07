// 站外邮件提醒：只依赖一个注入的 sendMail 函数，不把 SMTP 实现写死在业务里。
// 没有配置邮件通道时整体降级为“静默跳过”，寄信事务不会因为邮件失败而回滚。
function createPostOfficeNotifier({ sendMail, logger = console } = {}) {
  const available = typeof sendMail === 'function'
  return {
    available,
    async letterDelivered({ letter, sender, recipient }) {
      if (!available) return { sent: false, reason: 'mail_not_configured' }
      // 主题头不能带入换行，避免昵称被用作邮件头注入。
      const safeNickname = String(sender.nickname).replace(/[\r\n]+/g, ' ').trim().slice(0, 60)
      try {
        await sendMail({
          to: recipient.email,
          subject: `乐笺邮局：${safeNickname} 给你寄来一封信`,
          text: [
            `${recipient.nickname}，你好：`,
            '',
            `${sender.nickname} 在 Open Music Club 的乐笺邮局给你寄来一封信。`,
            letter.trackTitle ? `随信歌曲：${letter.trackTitle}${letter.trackArtist ? ` - ${letter.trackArtist}` : ''}` : '',
            letter.note ? `短笺：${letter.note}` : '',
            '',
            '登录站点后即可在收件箱里读信。',
          ]
            .filter((line) => line !== '')
            .join('\n'),
        })
        return { sent: true }
      } catch (error) {
        // 日志只记录事件与信件编号，不记录邮箱、短笺或任何凭据。
        logger.warn?.({
          event: 'post_office_mail_failed',
          letterId: letter.id,
          errorName: error?.name,
        })
        return { sent: false, reason: 'mail_failed' }
      }
    },
  }
}

module.exports = { createPostOfficeNotifier }
