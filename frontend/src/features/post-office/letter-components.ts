// 四个可复用视觉组件：信件卡片、邮票、邮戳、信纸框。
// 所有用户内容一律经 escapeHtml 后写入模板，禁止 innerHTML 直接拼接原始短笺。
import { escapeHtml } from '../../shared/html.ts'
import { FALLBACK_COVER, safeCoverUrl } from '../../shared/music.ts'
import {
  formatDateTime,
  statusText,
  type PostLetter,
  type PostPostmark,
  type PostStamp,
  type PostTrack,
} from '../../services/post-office.ts'

export function stationeryClass(letter: Pick<PostLetter, 'stationery'>): string {
  return letter.stationery?.className || 'stationery-plain'
}

export function stampBadgeMarkup(stamp: PostStamp | null): string {
  if (!stamp) return ''
  return `<span class="post-stamp" title="${escapeHtml(stamp.name)}" aria-label="邮票：${escapeHtml(stamp.name)}"><b aria-hidden="true">${escapeHtml(stamp.glyph)}</b><span>${escapeHtml(stamp.name)}</span></span>`
}

export function postmarksMarkup(postmarks: PostPostmark[]): string {
  return postmarks
    .map(
      (mark) =>
        `<span class="post-postmark" title="${escapeHtml(mark.name)}"><b aria-hidden="true">${escapeHtml(mark.glyph)}</b>${escapeHtml(mark.name)}</span>`,
    )
    .join('')
}

function sourceLabel(track: PostTrack): string {
  return track.source === 'local' ? 'LOCAL' : 'NETEASE'
}

export function trackMarkup(track: PostTrack | null): string {
  if (!track) {
    return '<p class="post-track-empty">这封信没有附带歌曲，只留下了一段话。</p>'
  }
  const cover = track.coverUrl ? safeCoverUrl(track.coverUrl) : FALLBACK_COVER
  return `<div class="post-track-line" data-post-track>
    <img src="${escapeHtml(cover)}" alt="" loading="lazy" />
    <div class="post-track-copy"><strong>${escapeHtml(track.title)}</strong><small>${escapeHtml(track.artist)}</small></div>
    <b class="post-source-tag" data-source="${track.source}">${sourceLabel(track)}</b>
    ${track.playable ? '' : `<span class="post-track-lost">${escapeHtml(track.reason || '此曲已失联')}</span>`}
  </div>`
}

function peerLabel(letter: PostLetter): string {
  if (letter.direction === 'out') return `寄给 ${letter.recipient.nickname}`
  if (letter.sender.anonymous) return `匿名来信 · ${letter.sender.nickname}`
  return `来自 ${letter.sender.nickname}`
}

function previewText(letter: PostLetter): string {
  const note = letter.note.trim()
  if (!note) return letter.track ? '只寄来一首歌，没有写短笺。' : '这封信还没有写内容。'
  return note.length > 64 ? `${note.slice(0, 64)}…` : note
}

export function letterCardMarkup(letter: PostLetter, selected = false): string {
  const time = letter.deliverAt ?? letter.createdAt
  const unread = letter.status === 'delivered' ? ' is-unread' : ''
  return `<li class="post-letter-list-item${unread}">
    <button type="button" class="post-letter-card ${stationeryClass(letter)}" data-letter-open="${letter.id}"${selected ? ' aria-current="true"' : ''}>
      <header class="post-letter-card-head">
        <span class="post-letter-index">NO.${String(letter.id).padStart(4, '0')}</span>
        <span class="post-letter-status" data-status="${letter.status}">${escapeHtml(statusText(letter.status))}</span>
        <time>${escapeHtml(formatDateTime(time))}</time>
      </header>
      <div class="post-letter-card-body">
        <strong>${escapeHtml(previewText(letter))}</strong>
        <small>${escapeHtml(peerLabel(letter))}${letter.track ? ` · ${escapeHtml(letter.track.title)}` : ''}</small>
      </div>
      <footer class="post-letter-card-foot">
        <span>${escapeHtml(letter.stamp ? letter.stamp.name : '无邮票')}</span>
        <span class="post-letter-marks">${postmarksMarkup(letter.postmarks.slice(0, 2))}</span>
      </footer>
    </button>
  </li>`
}

export function wallCardMarkup(letter: PostLetter): string {
  return `<article class="post-wall-card ${stationeryClass(letter)}">
    <header><span>NO.${String(letter.id).padStart(4, '0')}</span><time>${escapeHtml(formatDateTime(letter.deliverAt))}</time></header>
    <p class="post-wall-note">${escapeHtml(letter.note || '（只寄来一首歌）')}</p>
    ${trackMarkup(letter.track)}
    <footer>
      <span class="post-wall-peer">${letter.sender.anonymous ? '匿名寄件人' : escapeHtml(letter.sender.nickname)} → ${escapeHtml(letter.recipient.nickname)}</span>
      <span class="post-wall-actions"><button type="button" data-post-play="${letter.id}"${letter.track?.playable ? '' : ' disabled'}>播放</button><button type="button" data-post-reply="${letter.id}"${letter.permissions.reply ? '' : ' disabled'}>回一张</button></span>
    </footer>
    ${postmarksMarkup(letter.postmarks)}
  </article>`
}

export function memberOptionMarkup(member: { id: number; nickname: string }, selectedId?: number | null): string {
  return `<option value="${member.id}"${member.id === selectedId ? ' selected' : ''}>${escapeHtml(member.nickname)}</option>`
}
