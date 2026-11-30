// 乐笺邮局页面：收件箱、寄件箱、写信、笔友档案、明信片墙、收藏册、回收站、设置与管理端。
// 页面只提交信件动作，播放/入队全部交给工作区注入的动作。
import { escapeHtml } from '../../shared/html.ts'
import { uiIcons } from '../../shared/ui/icons.ts'
import type { SearchItem } from '../../shared/music.ts'
import {
  createPostOfficeClient,
  deliveryCountdown,
  formatDate,
  formatDateTime,
  letterToSong,
  scheduleBounds,
  statusText,
  type FriendBoard,
  type FriendCandidate,
  type PenPal,
  type PenPalRoute,
  type PostBlock,
  type PostCollection,
  type PostLetter,
  type PostMember,
  type PostCity,
  type PostOfficeClient,
  type PostOverview,
  type PostSettings,
} from '../../services/post-office.ts'
import {
  letterCardMarkup,
  postmarksMarkup,
  stampBadgeMarkup,
  stationeryClass,
  trackMarkup,
  wallCardMarkup,
} from './letter-components.ts'
import { mountCompose, type ComposeInitial } from './compose-view.ts'
import { createRouteMapMarkup } from './route-map.ts'

type Section = 'inbox' | 'letters' | 'compose' | 'friends' | 'gallery' | 'penpals' | 'trash' | 'settings'

// 写信与寄件箱合并成一个“寄信”标签，明信片墙与收藏册合并成“明信片”（面板内仍保留收藏）。
const sections: { id: Section; label: string; english: string }[] = [
  { id: 'inbox', label: '收件箱', english: 'INBOX' },
  { id: 'letters', label: '寄信', english: 'SEND' },
  { id: 'friends', label: '好友', english: 'FRIENDS' },
  { id: 'gallery', label: '明信片', english: 'POSTCARDS' },
  { id: 'penpals', label: '笔友档案', english: 'PEN PALS' },
  { id: 'trash', label: '回收站', english: 'TRASH' },
  { id: 'settings', label: '设置', english: 'SETTINGS' },
]

export function createPostOfficeMarkup(role: 'user' | 'admin'): string {
  // 左侧编号导航：编号 + 细线 + 名称，对应参考稿的“01 —— Overview”式目录。
  return `<section class="post-office-page" data-post-page data-role="${role}" hidden inert aria-label="乐笺邮局">
    <aside class="post-rail">
      <p class="post-rail-brand">MUSIC POST OFFICE / 乐笺邮局</p>
      <nav class="post-tabs" aria-label="邮局功能">${sections
      .map((section, index) => `<button type="button" class="post-tab" data-post-tab="${section.id}"${section.id === 'inbox' ? ' aria-current="page"' : ''}><span class="post-tab-index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><span class="post-tab-copy"><strong>${section.label}</strong><small>${section.english}</small></span><span class="post-tab-arrow" aria-hidden="true">↗</span></button>`)
      .join('')}
        <p class="post-tabs-foot"><i aria-hidden="true"></i>把一首歌和一句话，<br />寄给具体的人。</p></nav>
    </aside>
    <div class="post-content">
      <header class="post-page-head">
        <div class="post-page-copy"><p>PERSONAL MAIL / 私人信件</p><h2>乐笺邮局</h2><small>把一首歌和一句话，只寄给指定的人。可预约，可回信，可在多年后重新打开。</small></div>
        <div class="post-page-stats">
          <span><b data-post-unread>0</b><small>未读来信</small></span>
          <span><b data-post-quota>—</b><small>今日额度</small></span>
          <span><b data-post-stamps>—</b><small>收藏邮票</small></span>
          <button type="button" class="post-primary-button" data-post-new>${uiIcons.plus} 写一封信</button>
        </div>
      </header>
      <div class="post-body">
      <section class="post-list-panel" data-post-list-panel aria-label="信件列表">
        <header class="post-toolbar">
          <div class="post-toolbar-title"><p data-post-list-eyebrow>INBOX / 收件箱</p><h3 data-post-list-title>收件箱</h3><p class="post-list-note" data-post-list-note role="status"></p></div>
          <div class="post-toolbar-controls">
            <form class="post-search" data-post-search-form role="search"><input type="search" data-post-search maxlength="80" placeholder="检索我的信件" aria-label="检索我的信件" autocomplete="off" /><button type="submit" aria-label="提交检索">${uiIcons.search}</button></form>
            <select data-post-filter aria-label="筛选信件"><option value="">全部</option></select>
          </div>
        </header>
        <ul class="post-letter-list" data-post-list></ul>
        <div class="post-list-more" data-post-more-box></div>
      </section>
      <section class="post-detail-panel" data-post-detail-panel aria-label="信件内容"><div data-post-detail></div></section>
      <section class="post-extra" data-post-extra hidden></section>
      </div>
    </div>
  </section>`
}

function detailActions(letter: PostLetter): string {
  const actions: string[] = []
  if (letter.track) {
    actions.push(`<button type="button" class="post-primary-button" data-detail-play="${letter.id}"${letter.track.playable ? '' : ' disabled'}>${uiIcons.play} 播放这首歌</button>`)
    actions.push(`<button type="button" class="post-ghost-button" data-detail-enqueue="${letter.id}"${letter.track.playable ? '' : ' disabled'}>${uiIcons.plus} 加入队列</button>`)
  }
  if (letter.permissions.reply) actions.push(`<button type="button" class="post-ghost-button" data-detail-reply="${letter.id}">回一封信</button>`)
  if (letter.threadLength > 1 || letter.parentId) actions.push(`<button type="button" class="post-ghost-button" data-detail-thread="${letter.rootId}">往来长卷 · ${letter.threadLength} 封</button>`)
  return actions.join('')
}

function manageActions(letter: PostLetter): string {
  const actions: string[] = []
  if (letter.permissions.edit) actions.push('<button type="button" class="post-ghost-button" data-detail-edit>继续编辑草稿</button>')
  if (letter.permissions.withdraw) actions.push('<button type="button" class="post-ghost-button" data-detail-withdraw>撤回为草稿</button>')
  if (letter.permissions.reschedule) {
    const bounds = scheduleBounds()
    actions.push(`<span class="post-reschedule"><input type="datetime-local" data-detail-deliver min="${bounds.min}" max="${bounds.max}" aria-label="新的送达时间" /><button type="button" class="post-ghost-button" data-detail-reschedule>改期</button></span>`)
  }
  if (letter.permissions.publishSender) {
    actions.push(`<button type="button" class="post-ghost-button" data-detail-publish-sender aria-pressed="${letter.published.senderOk}">${letter.published.senderOk ? '撤回我的上墙同意' : '我同意上墙'}</button>`)
  }
  if (letter.permissions.publishRecipient) {
    actions.push(`<button type="button" class="post-ghost-button" data-detail-publish-recipient aria-pressed="${letter.published.recipientOk}">${letter.published.recipientOk ? '撤回我的上墙同意' : '我同意上墙'}</button>`)
  }
  if (letter.permissions.delete) {
    actions.push(`<button type="button" class="post-danger-button" data-detail-delete="${letter.id}">${letter.status === 'draft' ? '删除草稿' : '移入回收站'}</button>`)
  }
  return actions.join('')
}

function detailMarkup(letter: PostLetter): string {
  const anonymousNote = letter.direction === 'in' && letter.sender.anonymous
    ? `<p class="post-anon-note">这是一封匿名信，寄件人笔名：<b>${escapeHtml(letter.sender.nickname)}</b>。真实身份只允许管理员追溯。</p>`
    : letter.direction === 'out' && letter.sender.anonymous
      ? '<p class="post-anon-note">你以匿名笔名寄出了这封信。</p>'
      : ''
  const hiddenNote = letter.removedByAdmin
    ? '<p class="post-hidden-note">这封信已被管理员移除，收件人不再能看到它。</p>'
    : ''
  const wallNote = letter.published.onWall
    ? '<p class="post-wall-note">双方都已同意，这封信正在明信片墙展出。</p>'
    : letter.published.senderOk || letter.published.recipientOk
      ? '<p class="post-wall-note">已有一方同意上墙，还需另一方同意才展示。</p>'
      : ''
  return `<article class="post-detail-letter ${stationeryClass(letter)}">
    <header class="post-detail-head">
      <button type="button" class="post-ghost-button" data-detail-back>${uiIcons.left} 返回列表</button>
      <span class="post-letter-status" data-status="${letter.status}">${escapeHtml(statusText(letter.status))}</span>
      <time>${letter.deliverAt ? `送达 ${escapeHtml(formatDateTime(letter.deliverAt))}` : '尚未安排送达'}</time>
    </header>
    <div class="post-detail-meta">
      <p>NO.${String(letter.id).padStart(4, '0')} · ${letter.direction === 'out' ? `寄给 ${escapeHtml(letter.recipient.nickname)}` : `来自 ${escapeHtml(letter.sender.nickname)}`}</p>
      <p>${escapeHtml(formatDateTime(letter.createdAt))} 写好${letter.readAt ? ` · ${escapeHtml(formatDateTime(letter.readAt))} 已读` : ''}</p>
      <p class="post-detail-postmarks">${postmarksMarkup(letter.postmarks)}${stampBadgeMarkup(letter.stamp)}</p>
    </div>
    ${hiddenNote}${anonymousNote}
    <div class="post-detail-body">${trackMarkup(letter.track)}<p class="post-letter-note">${escapeHtml(letter.note || '（这封信没有短笺）')}</p>
      ${(letter.attachments ?? []).length ? `<div class="post-detail-attachments">${(letter.attachments ?? []).map((item) => item.kind === 'image'
        ? `<a class="post-detail-image" href="${item.url}" target="_blank" rel="noreferrer"><img src="${item.url}" alt="${escapeHtml(item.name)}" /><small>${escapeHtml(item.name)}</small></a>`
        : `<a class="post-detail-file" href="${item.url}" download="${escapeHtml(item.name)}"><span aria-hidden="true">▤</span><span><strong>${escapeHtml(item.name)}</strong><small>${Math.max(1, Math.round(item.size / 1024))} KB</small></span></a>`).join('')}</div>` : ''}
    </div>
    ${letter.status === 'scheduled' ? `<p class="post-detail-countdown">${escapeHtml(deliveryCountdown(letter.deliverAt))}</p>` : ''}
    ${wallNote}
    <footer class="post-detail-foot">
      <div class="post-detail-actions">${detailActions(letter)}</div>
      <div class="post-detail-manage">${manageActions(letter)}</div>
      <p class="post-detail-status" data-detail-status role="status"></p>
    </footer>
  </article>`
}

function threadMarkup(rootId: number, letters: PostLetter[]): string {
  // 数据量小，直接在 JS 里按 parent_id 组树，支链用缩进表达，便于调试。
  const depth = new Map<number, number>()
  for (const letter of letters) {
    depth.set(letter.id, letter.parentId && depth.has(letter.parentId) ? (depth.get(letter.parentId) ?? 0) + 1 : 0)
  }
  return `<article class="post-detail-letter post-thread">
    <header class="post-detail-head"><button type="button" class="post-ghost-button" data-thread-back>${uiIcons.left} 返回信件</button><strong>往来长卷</strong><time>${letters.length} 封</time></header>
    <div class="post-thread-actions"><button type="button" class="post-primary-button" data-thread-play-all="${rootId}">${uiIcons.play} 整卷连听</button><small>按时间顺序逐封解析，自动跳过不可播放的歌曲。</small></div>
    <ol class="post-thread-list">${letters.map((letter) => `<li style="--thread-depth:${depth.get(letter.id) ?? 0}">
      <button type="button" class="post-thread-letter" data-thread-letter="${letter.id}">
        <header><span>NO.${String(letter.id).padStart(4, '0')}</span><time>${escapeHtml(formatDateTime(letter.deliverAt ?? letter.createdAt))}</time></header>
        <p>${escapeHtml(letter.note || '（无短笺）')}</p>
        <small>${escapeHtml(letter.direction === 'out' ? '我寄出' : letter.sender.anonymous ? `匿名 · ${letter.sender.nickname}` : `来自 ${letter.sender.nickname}`)}${letter.track ? ` · ${escapeHtml(letter.track.title)}` : ''}</small>
      </button>
      ${letter.track ? `<button type="button" class="post-ghost-button" data-detail-play="${letter.id}"${letter.track.playable ? '' : ' disabled'}>播放</button>` : ''}
    </li>`).join('')}</ol>
    <p class="post-detail-status" data-thread-status role="status"></p>
  </article>`
}

function collectionMarkup(collection: PostCollection): string {
  return `<section class="post-collection">
    <header class="post-section-head"><div><p>COLLECTION / 收藏册</p><h3>邮票、信纸与邮戳</h3><small>邮票与信纸由寄信、读信、长卷等行为解锁；邮戳完全由信件时间派生。</small></div>
      <div class="post-collection-stats"><span><b>${collection.stats.sent}</b>寄出</span><span><b>${collection.stats.received}</b>收到</span><span><b>${collection.stats.distinctPenPals}</b>笔友</span><span><b>${collection.stats.maxThreadLength}</b>最长长卷</span></div></header>
    <h4 class="post-section-subtitle">邮票 ${collection.stamps.filter((stamp) => stamp.acquired).length} / ${collection.stamps.length}</h4>
    <ul class="post-collection-stamps">${collection.stamps.map((stamp) => `<li class="${stamp.acquired ? 'is-acquired' : 'is-locked'}">
      <b aria-hidden="true">${escapeHtml(stamp.glyph)}</b><strong>${escapeHtml(stamp.name)}</strong><small>${escapeHtml(stamp.english)}</small>
      <span>${stamp.acquired ? '已收藏' : '尚未获得'}</span>
    </li>`).join('')}</ul>
    <h4 class="post-section-subtitle">信纸 ${collection.stationery.filter((item) => item.unlocked).length} / ${collection.stationery.length}</h4>
    <ul class="post-collection-stationery">${collection.stationery.map((item) => `<li class="${item.className}${item.unlocked ? ' is-acquired' : ' is-locked'}">
      <span class="post-stationery-swatch" aria-hidden="true"></span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.english)}</small><span>${item.unlocked ? '已解锁' : '未解锁'}</span>
    </li>`).join('')}</ul>
    <h4 class="post-section-subtitle">邮戳</h4>
    <ul class="post-collection-postmarks">${collection.postmarks.map((mark) => `<li><b aria-hidden="true">${escapeHtml(mark.glyph)}</b><strong>${escapeHtml(mark.name)}</strong><small>${escapeHtml(mark.english)}</small></li>`).join('')}</ul>
  </section>`
}

function settingsMarkup(settings: PostSettings, blocks: PostBlock[], members: PostMember[], cities: PostCity[]): string {
  const blocked = new Set(blocks.map((block) => block.id))
  return `<section class="post-settings">
    <header class="post-section-head"><div><p>SETTINGS / 收信偏好</p><h3>提醒与拒收</h3><small>邮件提醒默认关闭；拒收只拦截新的投递，不删除历史信件。</small></div></header>
    <form class="post-settings-form" data-post-settings-form>
      <label class="post-check"><input type="checkbox" data-post-setting="notifyInApp"${settings.notifyInApp ? ' checked' : ''} /> 站内提醒 <small>收件箱红点与概览未读数</small></label>
      <label class="post-check"><input type="checkbox" data-post-setting="emailDigest"${settings.emailDigest ? ' checked' : ''} /> 邮件提醒 <small>需要服务端配置邮件通道；失败不会影响寄信</small></label>
      <label class="post-field post-city-field">所在城市 <small>只用于笔友航线的里程统计，可以随时改</small>
        <select data-post-city aria-label="所在城市">
          <option value="">未设置</option>
          ${cities.map((city) => `<option value="${city.id}"${settings.cityId === city.id ? ' selected' : ''}>${escapeHtml(city.name)} · ${escapeHtml(city.country)}</option>`).join('')}
        </select>
      </label>
      <button type="submit" class="post-primary-button">保存设置</button>
      <p data-post-settings-status role="status"></p>
    </form>
    <h4 class="post-section-subtitle">拒收名单</h4>
    <ul class="post-block-list">${blocks.length
      ? blocks.map((block) => `<li><span>${escapeHtml(block.nickname)}</span><small>${escapeHtml(formatDate(block.createdAt))} 加入</small><button type="button" class="post-ghost-button" data-post-unblock="${block.id}">解除拒收</button></li>`).join('')
      : '<li class="post-empty">还没有拒收任何成员。</li>'}</ul>
    <div class="post-block-add"><label>拒收一位成员<select data-post-block-select><option value="">选择成员</option>${members.filter((member) => !blocked.has(member.id)).map((member) => `<option value="${member.id}">${escapeHtml(member.nickname)}</option>`).join('')}</select></label><button type="button" class="post-ghost-button" data-post-block-add>加入拒收名单</button><p data-post-block-status role="status"></p></div>
  </section>`
}

function penPalsMarkup(penPals: PenPal[]): string {
  if (!penPals.length) return '<p class="post-empty">还没有笔友往来。寄出第一封信后，这里会记录你们互相寄过的歌。</p>'
  return `<ul class="post-penpal-list">${penPals.map((penPal) => `<li>
    <button type="button" class="post-penpal" data-post-penpal="${penPal.userId ?? ''}"${penPal.hiddenIdentity ? ' disabled' : ''}>
      <span class="post-penpal-avatar" aria-hidden="true">${escapeHtml((penPal.nickname || '笔').slice(0, 1))}</span>
      <span class="post-penpal-copy"><strong>${escapeHtml(penPal.nickname)}</strong><small>寄出 ${penPal.sent} 封 · 收到 ${penPal.received} 封${penPal.anonymousReceived ? ` · 神秘来信 ${penPal.anonymousReceived} 封` : ''}</small><small>${escapeHtml(formatDate(penPal.firstAt))} — ${escapeHtml(formatDate(penPal.lastAt))}</small></span>
      <span class="post-penpal-action">${penPal.hiddenIdentity ? '身份未揭示' : '查看往来'}</span>
    </button>
  </li>`).join('')}</ul>`
}

const FRIEND_STATE_TEXT: Record<FriendCandidate['state'], string> = {
  none: '还不是好友',
  pending_out: '申请已发出，等待对方同意',
  pending_in: '对方已向你发出申请，可在“待我处理”里同意',
  friend: '你们已经是好友',
}

function friendsMarkup(board: FriendBoard | null, candidate: FriendCandidate | null, error: string): string {
  if (!board) {
    return `<section class="post-friends"><p class="post-empty" data-error="${error ? 'true' : 'false'}">${escapeHtml(error || '好友列表读取中…')}</p></section>`
  }
  const candidateCard = candidate
    ? `<article class="post-friend-candidate" data-state="${candidate.state}">
        <div class="post-friend-candidate-copy"><strong>${escapeHtml(candidate.nickname)}</strong><small>${escapeHtml(candidate.email)}</small></div>
        <p>${escapeHtml(FRIEND_STATE_TEXT[candidate.state])}${candidate.blocked ? '（对方设置了拒收）' : ''}</p>
        ${candidate.state === 'none' ? `<button type="button" class="post-primary-button" data-friend-add="${escapeHtml(candidate.email)}">加为好友</button>` : ''}
      </article>`
    : ''
  const incoming = board.incoming.length
    ? board.incoming.map((item) => `<li class="post-friend-row">
        <div><strong>${escapeHtml(item.nickname)}</strong><small>${escapeHtml(item.email)}</small></div>
        <span class="post-friend-actions">
          <button type="button" class="post-primary-button" data-friend-accept="${item.id}">同意</button>
          <button type="button" class="post-ghost-button" data-friend-reject="${item.id}">拒绝</button>
        </span>
      </li>`).join('')
    : '<li class="post-empty">暂时没有待处理的申请。</li>'
  const friends = board.friends.length
    ? board.friends.map((item) => `<li class="post-friend-row">
        <div><strong>${escapeHtml(item.nickname)}</strong><small>${escapeHtml(item.email)}</small></div>
        <span class="post-friend-actions">
          <button type="button" class="post-ghost-button" data-friend-write="${item.id}">写封信</button>
          <button type="button" class="post-danger-button" data-friend-remove="${item.id}">删除好友</button>
        </span>
      </li>`).join('')
    : '<li class="post-empty">还没有好友。输入对方注册邮箱，先发出申请吧。</li>'
  const outgoing = board.outgoing.length
    ? board.outgoing.map((item) => `<li class="post-friend-row">
        <div><strong>${escapeHtml(item.nickname)}</strong><small>${escapeHtml(item.email)}</small></div>
        <span class="post-friend-pending">等待对方同意</span>
      </li>`).join('')
    : '<li class="post-empty">没有尚未处理的申请。</li>'
  return `<section class="post-friends">
    <header class="post-section-head"><div><p>FRIENDS / 好友</p><h3>只有好友之间才能寄信</h3><small>输入对方注册邮箱查找并申请；对方同意后，你们才能互相寄信、回信。每天最多寄出 20 封。</small></div></header>
    <form class="post-friend-search" data-friend-search>
      <input type="email" name="email" maxlength="254" autocomplete="off" placeholder="输入对方的注册邮箱" aria-label="输入对方的注册邮箱" />
      <button type="submit" class="post-primary-button">查找</button>
    </form>
    <p class="post-friend-status" data-friend-status role="status" data-error="${error ? 'true' : 'false'}">${escapeHtml(error)}</p>
    ${candidateCard}
    <div class="post-friend-columns">
      <section><h4>待我处理（${board.incoming.length}）</h4><ul class="post-friend-list">${incoming}</ul></section>
      <section><h4>我的好友（${board.friends.length}）</h4><ul class="post-friend-list">${friends}</ul></section>
      <section><h4>我发出的申请（${board.outgoing.length}）</h4><ul class="post-friend-list">${outgoing}</ul></section>
    </div>
  </section>`
}

export function mountPostOfficePage(host: HTMLElement, options: {
  play: (song: SearchItem) => Promise<void> | void
  enqueue: (song: SearchItem) => void
  role?: 'user' | 'admin'
  client?: PostOfficeClient
}) {
  const role = options.role === 'admin' ? 'admin' : 'user'
  const client = options.client ?? createPostOfficeClient()
  host.innerHTML = createPostOfficeMarkup(role)
  const root = host.querySelector<HTMLElement>('[data-post-page]')!
  const unreadLabel = root.querySelector<HTMLElement>('[data-post-unread]')!
  const quotaLabel = root.querySelector<HTMLElement>('[data-post-quota]')!
  const stampsLabel = root.querySelector<HTMLElement>('[data-post-stamps]')!
  const listPanel = root.querySelector<HTMLElement>('[data-post-list-panel]')!
  const listTitle = root.querySelector<HTMLElement>('[data-post-list-title]')!
  const listEyebrow = root.querySelector<HTMLElement>('[data-post-list-eyebrow]')!
  const listNote = root.querySelector<HTMLElement>('[data-post-list-note]')!
  const list = root.querySelector<HTMLUListElement>('[data-post-list]')!
  const moreBox = root.querySelector<HTMLElement>('[data-post-more-box]')!
  const detailBox = root.querySelector<HTMLElement>('[data-post-detail]')!
  const extra = root.querySelector<HTMLElement>('[data-post-extra]')!
  const searchInput = root.querySelector<HTMLInputElement>('[data-post-search]')!
  const filterSelect = root.querySelector<HTMLSelectElement>('[data-post-filter]')!
  const controller = new AbortController()
  const { signal } = controller

  // 侧栏距离感应：鼠标越靠近某一项，标签向右偏移越多，颜色向琥珀过渡。
  const tabList = root.querySelector<HTMLElement>('.post-tabs')
  const tabButtons = [...root.querySelectorAll<HTMLElement>('.post-tab')]
  const resetTabEffects = () => {
    for (const button of tabButtons) button.style.setProperty('--effect', '0')
  }
  tabList?.addEventListener('pointermove', (event) => {
    const view = root.ownerDocument.defaultView
    if (!view || view.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const top = tabList.getBoundingClientRect().top
    for (const button of tabButtons) {
      const center = button.offsetTop + button.offsetHeight / 2
      const proximity = Math.max(0, 1 - Math.abs(event.clientY - top - center) / 130)
      // smoothstep：近处变化慢、中段快，和参考组件的手感一致
      button.style.setProperty('--effect', (proximity * proximity * (3 - 2 * proximity)).toFixed(3))
    }
  }, { signal })
  tabList?.addEventListener('pointerleave', resetTabEffects, { signal })
  root.addEventListener('focusin', (event) => {
    const active = event.target instanceof Element ? event.target.closest('.post-tab') : null
    for (const button of tabButtons) button.style.setProperty('--effect', button === active ? '1' : '0')
  }, { signal })
  root.addEventListener('focusout', resetTabEffects, { signal })

  let disposed = false
  let composeController: ReturnType<typeof mountCompose> | null = null
  let loadSerial = 0
  let pollTimer = 0
  let overview: PostOverview | null = null
  let members: PostMember[] = []
  let collection: PostCollection | null = null
  let settings: PostSettings | null = null
  let blocks: PostBlock[] = []
  let currentLetters: PostLetter[] = []
  let currentCursor: string | null = null
  let currentMode: 'inbox' | 'outbox' | 'search' = 'inbox'
  let currentLetter: PostLetter | null = null
  let currentThread: PostLetter[] | null = null
  let section: Section = 'inbox'
  let previousSection: Section = 'inbox'
  let penPalId: number | null = null
  let penPalName = ''
  let searchKeyword = ''
  let wallLetters: PostLetter[] = []
  let wallCursor: string | null = null
  let friendBoard: FriendBoard | null = null
  let friendCandidate: FriendCandidate | null = null
  let friendError = ''
  let cities: PostCity[] = []
  let route: PenPalRoute | null = null
  let penPals: PenPal[] = []
  let trashLetters: PostLetter[] = []

  const sectionMeta = (id: Section) => sections.find((item) => item.id === id)!
  const setStatus = (element: HTMLElement | null, message: string, error = false) => {
    if (!element || disposed) return
    element.textContent = message
    element.dataset.error = String(error)
  }

  const renderHeader = () => {
    unreadLabel.textContent = String(overview?.unread ?? '—')
    quotaLabel.textContent = overview ? `${overview.quota.remainingToday} 封` : '—'
    stampsLabel.textContent = overview ? `${overview.collection.stamps} / ${overview.collection.totalStamps}` : '—'
  }

  const markTabs = () => {
    const activeTab = section === 'compose' ? 'letters' : section
    root.querySelectorAll<HTMLButtonElement>('[data-post-tab]').forEach((button) => {
      if (button.dataset.postTab === activeTab) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    })
  }

  const setLayout = (layout: 'mail' | 'wide') => {
    root.dataset.layout = layout
    listPanel.hidden = layout !== 'mail'
    root.querySelector<HTMLElement>('[data-post-detail-panel]')!.hidden = layout !== 'mail'
    extra.hidden = layout === 'mail'
    extra.replaceChildren()
  }

  const updateFilterOptions = () => {
    const options = section === 'inbox'
      ? [['', '全部来信'], ['unread', '只看未读']]
      : section === 'letters'
        ? [['', '全部'], ['draft', '草稿'], ['scheduled', '在途'], ['delivered', '已送达'], ['read', '已读'], ['hidden', '已被移除']]
        : [['', '全部']]
    filterSelect.innerHTML = options.map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join('')
    filterSelect.disabled = section !== 'inbox' && section !== 'letters'
    searchInput.disabled = section !== 'inbox'
    searchInput.value = ''
    // “寄信”标签下，把写信入口放在列表工具条里，和寄件箱共用一个面板。
    const newButton = root.querySelector<HTMLElement>('.post-toolbar-new')
    if (newButton) newButton.hidden = section !== 'letters'
  }

  const renderList = () => {
    list.innerHTML = currentLetters.map((letter) => letterCardMarkup(letter, currentLetter?.id === letter.id)).join('')
    if (!currentLetters.length) {
      list.innerHTML = `<li class="post-empty">${currentMode === 'search'
        ? '没有找到匹配的信件。'
        : section === 'inbox'
          ? '收件箱还是空的。等一封来信，或先寄出一首歌。'
          : '寄件箱还是空的。'}</li>`
    }
    moreBox.innerHTML = currentCursor
      ? '<button type="button" class="post-ghost-button" data-post-more>加载更多</button>'
      : ''
    listNote.textContent = currentMode === 'search'
      ? `检索“${searchKeyword}” · ${currentLetters.length} 封`
      : penPalId
        ? `只看与 ${penPalName} 的往来 · ${currentLetters.length} 封`
        : `${currentLetters.length} 封`
  }

  const refreshDetail = () => {
    if (!currentLetter) {
      detailBox.innerHTML = `<div class="post-detail-empty"><span>${uiIcons.mail ?? '✉'}</span><h3>选择一封信</h3><p>左侧点开一封信，阅读短笺、播放随信歌曲，或接着回一封信。</p></div>`
      return
    }
    detailBox.innerHTML = currentThread ? threadMarkup(currentLetter.rootId, currentThread) : detailMarkup(currentLetter)
  }

  const loadOverview = async () => {
    try {
      overview = await client.overview()
      if (disposed) return
      renderHeader()
    } catch {
      // 概览失败不阻塞读信；下一次轮询会自动重试。
    }
  }

  const ensureMembers = async () => {
    if (members.length) return members
    members = await client.members()
    return members
  }

  const ensureCollection = async () => {
    if (collection) return collection
    collection = await client.collection()
    if (overview) {
      overview = {
        ...overview,
        collection: {
          ...overview.collection,
          stamps: collection.stamps.filter((stamp) => stamp.acquired).length,
          stationery: collection.stationery.filter((item) => item.unlocked).length,
        },
      }
      renderHeader()
    }
    return collection
  }

  const loadInbox = async (append = false) => {
    currentMode = 'inbox'
    const serial = ++loadSerial
    list.setAttribute('aria-busy', 'true')
    try {
      const page = await client.inbox({
        cursor: append ? currentCursor ?? undefined : undefined,
        unread: filterSelect.value === 'unread',
        penPalId: penPalId ?? undefined,
      })
      if (disposed || serial !== loadSerial) return
      currentLetters = append ? [...currentLetters, ...page.letters] : page.letters
      currentCursor = page.nextCursor
      renderList()
      overview = overview ? { ...overview, unread: page.unread } : overview
      renderHeader()
    } catch (error) {
      if (!disposed && serial === loadSerial) setStatus(listNote, error instanceof Error ? error.message : '收件箱读取失败', true)
    } finally {
      if (!disposed) list.removeAttribute('aria-busy')
    }
  }

  const loadOutbox = async (append = false) => {
    currentMode = 'outbox'
    const serial = ++loadSerial
    list.setAttribute('aria-busy', 'true')
    try {
      const page = await client.outbox({
        cursor: append ? currentCursor ?? undefined : undefined,
        status: filterSelect.value || undefined,
      })
      if (disposed || serial !== loadSerial) return
      currentLetters = append ? [...currentLetters, ...page.letters] : page.letters
      currentCursor = page.nextCursor
      renderList()
      if (overview) {
        overview = { ...overview, outbox: page.counts }
        renderHeader()
      }
    } catch (error) {
      if (!disposed && serial === loadSerial) setStatus(listNote, error instanceof Error ? error.message : '寄件箱读取失败', true)
    } finally {
      if (!disposed) list.removeAttribute('aria-busy')
    }
  }

  const runSearch = async (keyword: string, append = false) => {
    searchKeyword = keyword
    currentMode = 'search'
    const serial = ++loadSerial
    list.setAttribute('aria-busy', 'true')
    try {
      const page = await client.search(keyword, append ? currentCursor ?? undefined : undefined)
      if (disposed || serial !== loadSerial) return
      currentLetters = append ? [...currentLetters, ...page.letters] : page.letters
      currentCursor = page.nextCursor
      renderList()
    } catch (error) {
      if (!disposed && serial === loadSerial) setStatus(listNote, error instanceof Error ? error.message : '检索失败', true)
    } finally {
      if (!disposed) list.removeAttribute('aria-busy')
    }
  }

  const loadMailSection = async () => {
    const meta = sectionMeta(section)
    currentMode = section === 'letters' ? 'outbox' : 'inbox'
    listTitle.textContent = penPalId && section === 'inbox' ? `与 ${penPalName} 的往来` : meta.label
    listEyebrow.textContent = `${meta.english} / ${meta.label}`
    setLayout('mail')
    currentLetter = null
    currentThread = null
    currentCursor = null
    currentLetters = []
    renderList()
    refreshDetail()
    if (section === 'inbox') await loadInbox()
    else await loadOutbox()
    await loadOverview()
  }

  const openLetter = async (letterId: number) => {
    try {
      let letter = await client.letter(letterId)
      let stampsGained: string[] = []
      if (letter.permissions.read) {
        const result = await client.markRead(letter.id)
        letter = result.letter
        stampsGained = result.stampsGained
        await loadOverview()
        if (collection) collection = null
      }
      if (disposed) return
      currentLetter = letter
      currentThread = null
      renderList()
      refreshDetail()
      if (stampsGained.length) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), `读信后获得邮票：${stampsGained.join('、')}`)
      }
    } catch (error) {
      setStatus(listNote, error instanceof Error ? error.message : '信件读取失败', true)
    }
  }

  const openThread = async (rootId: number) => {
    try {
      const thread = await client.thread(rootId)
      if (disposed) return
      currentLetter = thread.letters[0] ?? currentLetter
      currentThread = thread.letters
      refreshDetail()
    } catch (error) {
      setStatus(detailBox.querySelector('[data-detail-status]'), error instanceof Error ? error.message : '长卷读取失败', true)
    }
  }

  const playSong = async (song: SearchItem | null) => {
    if (!song) return
    try {
      await options.play(song)
      setStatus(detailBox.querySelector('[data-detail-status]') as HTMLElement | null, '正在播放')
    } catch (error) {
      setStatus(detailBox.querySelector('[data-detail-status]') as HTMLElement | null, error instanceof Error ? error.message : '歌曲暂不可播放', true)
    }
  }

  const enqueueSong = (song: SearchItem | null) => {
    if (!song) return
    options.enqueue(song)
    setStatus(detailBox.querySelector('[data-detail-status]') as HTMLElement | null, '已加入播放队列')
  }

  const openCompose = async (initial: ComposeInitial | null = null) => {
    if (section !== 'compose') previousSection = section
    section = 'compose'
    currentLetter = null
    currentThread = null
    markTabs()
    setLayout('wide')
    try {
      const [allMembers, allCollection] = await Promise.all([ensureMembers(), ensureCollection()])
      if (!overview) await loadOverview()
      if (!overview) throw new Error('无法读取邮局信息，请刷新后重试')
      if (disposed) return
      composeController?.destroy()
      composeController = mountCompose(extra, {
        client,
        members: allMembers,
        collection: allCollection,
        selfId: overview?.userId ?? 0,
        initial: initial ?? {},
        onSent: (letter) => {
          composeController?.destroy()
          composeController = null
          currentLetter = null
          currentThread = null
          penPalId = null
          penPalName = ''
          section = 'letters'
          markTabs()
          searchInput.value = ''
          filterSelect.value = ''
          updateFilterOptions()
          void loadMailSection()
          setStatus(listNote, letter.status === 'scheduled' ? '已预约，到点会自动出现在对方收件箱。' : letter.status === 'draft' ? '草稿已保存。' : '信件已寄出。')
          void loadOverview()
        },
        onCancel: () => {
          composeController?.destroy()
          composeController = null
          section = previousSection
          markTabs()
          void (section === 'inbox' || section === 'letters' ? loadMailSection() : openWideSection(section))
        },
      })
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '写信界面加载失败')}</p>`
    }
  }

  // 明信片墙 + 收藏册合并成一个面板：上半部分墙上卡片，下半部分邮票/信纸/邮戳。
  const wallSectionMarkup = () => `<section class="post-wall">
      <header class="post-section-head"><div><p>POSTCARD WALL / 明信片墙</p><h3>双方同意才出现的信</h3><small>没有点赞、没有评论，只有播放和回一张。任一方撤回同意，信件立即下墙。</small></div><button type="button" class="post-primary-button" data-post-new>${uiIcons.playlistAdd} 写一封信</button></header>
      <div class="post-wall-grid">${wallLetters.map(wallCardMarkup).join('') || '<p class="post-empty">墙上还没有信。读完一封信后，双方都同意，就能把它贴上来。</p>'}</div>
      <p class="post-wall-status" data-post-wall-status role="status"></p>
      ${wallCursor ? '<button type="button" class="post-ghost-button" data-post-wall-more>加载更多</button>' : ''}
    </section>`

  const renderGallery = () => {
    extra.innerHTML = `<div class="post-gallery">
      ${wallSectionMarkup()}
      <div class="post-gallery-collection">${collection ? collectionMarkup(collection) : '<p class="post-empty">收藏册读取中…</p>'}</div>
    </div>`
  }

  const loadGallery = async (append = false) => {
    section = 'gallery'
    markTabs()
    setLayout('wide')
    try {
      const [page, nextCollection] = await Promise.all([
        client.wall(append ? wallCursor ?? undefined : undefined),
        append ? Promise.resolve(collection) : client.collection(),
      ])
      if (disposed) return
      wallLetters = append ? [...wallLetters, ...page.letters] : page.letters
      wallCursor = page.nextCursor
      collection = nextCollection
      renderGallery()
      if (collection && overview) {
        overview = {
          ...overview,
          collection: {
            ...overview.collection,
            stamps: collection.stamps.filter((stamp) => stamp.acquired).length,
            stationery: collection.stationery.filter((item) => item.unlocked).length,
          },
        }
        renderHeader()
      }
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '明信片读取失败')}</p>`
    }
  }

  // —— 笔友航线：城市 → 连线图 → 里程统计 → 最近往来 ——
  const routeMarkup = (data: PenPalRoute) => {
    const km = data.stats.distanceKm
    const recent = data.letters.length
      ? data.letters.map((letter) => `<li class="post-route-letter">
          <span class="post-route-direction" data-direction="${letter.direction}">${letter.direction === 'out' ? '寄出' : '收到'}</span>
          <div class="post-route-letter-copy">
            <strong>${escapeHtml(letter.note || letter.trackTitle || '（无短笺）')}</strong>
            <small>${escapeHtml(formatDate(letter.deliverAt))} · ${letter.distanceKm.toLocaleString('zh-CN')} 公里${letter.trackTitle ? ` · ${escapeHtml(letter.trackTitle)}` : ''}</small>
          </div>
        </li>`).join('')
      : '<li class="post-empty">你们还没有往来信件。</li>'
    return `<section class="post-route">
      <header class="post-section-head">
        <div><p>ROUTE / 笔友航线</p><h3>与 ${escapeHtml(data.penPal.nickname)} 的连线</h3><small>每寄出一封信，这条航线上就多飞过一次；里程按两座城市的球面距离累加。</small></div>
        <button type="button" class="post-ghost-button" data-post-route-back>返回档案</button>
      </header>
      <div class="post-route-map-wrap">${createRouteMapMarkup(data)}</div>
      <div class="post-route-stats">
        <article><b>${km.toLocaleString('zh-CN')}</b><small>累计里程（公里）</small></article>
        <article><b>${data.stats.letters}</b><small>往来次数</small></article>
        <article><b>${data.stats.cities}</b><small>城市</small></article>
        <article><b>${data.stats.countries}</b><small>国家 / 地区</small></article>
      </div>
      <h4 class="post-section-subtitle">最近往来</h4>
      <ul class="post-route-recent">${recent}</ul>
      <div class="post-route-actions">
        <button type="button" class="post-primary-button" data-post-route-letters="${data.penPal.id}">查看往来信件</button>
      </div>
    </section>`
  }

  const openPenPalRoute = async (userId: number) => {
    section = 'penpals'
    markTabs()
    setLayout('wide')
    extra.innerHTML = '<p class="post-empty">航线计算中…</p>'
    try {
      const data = await client.penPalRoute(userId)
      if (disposed) return
      route = data
      extra.innerHTML = routeMarkup(data)
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '航线读取失败')}</p>`
    }
  }

  const renderPenPals = () => {
    extra.innerHTML = `<section class="post-penpals">
      <header class="post-section-head"><div><p>PEN PALS / 往来档案</p><h3>谁和谁互相寄过歌</h3><small>只统计，不揭示匿名寄件人；点开一位笔友可以回看你们的收件箱。</small></div></header>
      ${penPalsMarkup(penPals)}
    </section>`
  }

  const loadPenPals = async () => {
    section = 'penpals'
    markTabs()
    setLayout('wide')
    try {
      penPals = await client.penPals()
      if (!disposed) renderPenPals()
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '笔友档案读取失败')}</p>`
    }
  }

  const renderFriends = () => {
    extra.innerHTML = friendsMarkup(friendBoard, friendCandidate, friendError)
  }

  const loadFriends = async () => {
    section = 'friends'
    markTabs()
    setLayout('wide')
    try {
      friendBoard = await client.friends()
      friendError = ''
      if (!disposed) renderFriends()
    } catch (error) {
      friendError = error instanceof Error ? error.message : '好友列表读取失败'
      if (!disposed) renderFriends()
    }
  }

  const renderTrash = () => {
    extra.innerHTML = `<section class="post-trash">
      <header class="post-section-head"><div><p>TRASH / 回收站</p><h3>可恢复的信</h3><small>删除的来信会在这里保留 30 天；超期后访问回收站时顺带清理。</small></div></header>
      <ul class="post-trash-list">${trashLetters.map((letter) => `<li>
        <div><strong>${escapeHtml(letter.note || '（无短笺）')}</strong><small>${escapeHtml(letter.direction === 'in' ? `来自 ${letter.sender.nickname}` : `寄给 ${letter.recipient.nickname}`)} · 删除于 ${escapeHtml(formatDateTime(letter.deletedAt))}</small></div>
        <div><button type="button" class="post-ghost-button" data-post-restore="${letter.id}">恢复</button><button type="button" class="post-danger-button" data-post-purge="${letter.id}">彻底删除</button></div>
      </li>`).join('') || '<li class="post-empty">回收站是空的。</li>'}</ul>
    </section>`
  }

  const loadTrash = async () => {
    section = 'trash'
    markTabs()
    setLayout('wide')
    try {
      const page = await client.trash()
      trashLetters = page.letters
      if (!disposed) renderTrash()
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '回收站读取失败')}</p>`
    }
  }

  const renderSettings = () => {
    if (!settings) return
    extra.innerHTML = settingsMarkup(settings, blocks, members, cities)
  }

  const loadSettings = async () => {
    section = 'settings'
    markTabs()
    setLayout('wide')
    try {
      const [nextSettings, nextBlocks, allMembers, nextCities] = await Promise.all([
        client.settings(),
        client.blocks(),
        ensureMembers(),
        client.cities().catch(() => []),
      ])
      settings = nextSettings
      blocks = nextBlocks
      members = allMembers
      cities = nextCities
      if (!disposed) renderSettings()
    } catch (error) {
      extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '设置读取失败')}</p>`
    }
  }

  const openWideSection = (id: Section) => {
    composeController?.destroy()
    composeController = null
    section = id
    currentLetter = null
    currentThread = null
    markTabs()
    setLayout('wide')
    switch (id) {
      case 'gallery': void loadGallery(); break
      case 'friends': void loadFriends(); break
      case 'penpals': void loadPenPals(); break
      case 'trash': void loadTrash(); break
      case 'settings': void loadSettings(); break
      default: void loadMailSection()
    }
  }

  const openSection = (id: Section) => {
    if (id === 'compose') { void openCompose(null); return }
    composeController?.destroy()
    composeController = null
    section = id
    markTabs()
    if (id === 'inbox' || id === 'letters') {
      penPalId = null
      penPalName = ''
      searchKeyword = ''
      updateFilterOptions()
      void loadMailSection()
    } else {
      openWideSection(id)
    }
  }

  const afterDelete = async () => {
    currentLetter = null
    currentThread = null
    refreshDetail()
    if (section === 'inbox') await loadInbox()
    else if (section === 'letters') await loadOutbox()
    await loadOverview()
  }

  const handleDetailAction = async (target: Element) => {
    const letter = currentLetter
    if (!letter) return
    const playButton = target.closest<HTMLElement>('[data-detail-play]')
    if (playButton) {
      const id = Number(playButton.dataset.detailPlay)
      const source = currentThread?.find((item) => item.id === id) ?? letter
      await playSong(letterToSong(source))
      return
    }
    const enqueueButton = target.closest<HTMLElement>('[data-detail-enqueue]')
    if (enqueueButton) {
      const id = Number(enqueueButton.dataset.detailEnqueue)
      const source = currentThread?.find((item) => item.id === id) ?? letter
      enqueueSong(letterToSong(source))
      return
    }
    if (target.closest('[data-detail-reply]')) {
      void openCompose({
        parentId: letter.id,
        recipientId: letter.sender.id ?? undefined,
        trackKey: letter.track?.key ?? null,
        trackTitle: letter.track?.title ?? null,
        trackArtist: letter.track?.artist ?? null,
      })
      return
    }
    const threadButton = target.closest<HTMLElement>('[data-detail-thread]')
    if (threadButton) { await openThread(Number(threadButton.dataset.detailThread)); return }
    if (target.closest('[data-detail-back]')) {
      currentLetter = null
      currentThread = null
      renderList()
      refreshDetail()
      return
    }
    if (target.closest('[data-thread-back]')) {
      currentThread = null
      refreshDetail()
      return
    }
    const threadLetter = target.closest<HTMLElement>('[data-thread-letter]')
    if (threadLetter) {
      const found = currentThread?.find((item) => item.id === Number(threadLetter.dataset.threadLetter))
      if (found) {
        currentLetter = found
        currentThread = null
        renderList()
        refreshDetail()
      }
      return
    }
    const playAll = target.closest<HTMLElement>('[data-thread-play-all]')
    if (playAll) {
      // 整卷连听：只把可播放的歌曲按时间顺序交给同一队列，失效曲目自动跳过。
      const playable = (currentThread ?? [])
        .filter((item) => item.track?.playable)
        .map(letterToSong)
        .filter((song): song is SearchItem => Boolean(song))
      playable.forEach((song) => options.enqueue(song))
      const status = detailBox.querySelector<HTMLElement>('[data-thread-status]')
      if (playable.length) {
        setStatus(status, `已按顺序入队 ${playable.length} 首可播放歌曲。`)
        await playSong(playable[0])
      } else {
        setStatus(status, '这一卷里没有可播放的歌曲，正文仍可阅读。', true)
      }
      return
    }
    if (target.closest('[data-detail-edit]')) {
      void openCompose({
        draftId: letter.id,
        recipientId: letter.recipient.id,
        trackKey: letter.track?.key ?? null,
        trackTitle: letter.track?.title ?? null,
        trackArtist: letter.track?.artist ?? null,
        note: letter.note,
        stationeryId: letter.stationery?.id ?? null,
        stampId: letter.stamp?.id ?? null,
        anonymous: letter.sender.anonymous,
        deliverAt: letter.deliverAt,
        attachments: letter.attachments ?? [],
        recipientName: letter.recipient.nickname,
      })
      return
    }
    if (target.closest('[data-detail-withdraw]')) {
      try {
        currentLetter = await client.updateLetter(letter.id, { withdraw: true })
        refreshDetail()
      } catch (error) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), error instanceof Error ? error.message : '撤回失败', true)
      }
      return
    }
    if (target.closest('[data-detail-reschedule]')) {
      const input = detailBox.querySelector<HTMLInputElement>('[data-detail-deliver]')
      const value = input?.value ? new Date(input.value).getTime() : NaN
      if (!Number.isFinite(value)) { setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), '请选择新的送达时间', true); return }
      try {
        currentLetter = await client.updateLetter(letter.id, { deliverAt: value })
        refreshDetail()
      } catch (error) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), error instanceof Error ? error.message : '改期失败', true)
      }
      return
    }
    if (target.closest('[data-detail-publish-sender]')) {
      try {
        currentLetter = await client.updateLetter(letter.id, { pubSenderOk: !letter.published.senderOk })
        refreshDetail()
      } catch (error) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), error instanceof Error ? error.message : '上墙同意更新失败', true)
      }
      return
    }
    if (target.closest('[data-detail-publish-recipient]')) {
      try {
        currentLetter = await client.updateLetter(letter.id, { pubRecipientOk: !letter.published.recipientOk })
        refreshDetail()
      } catch (error) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), error instanceof Error ? error.message : '上墙同意更新失败', true)
      }
      return
    }
    const deleteButton = target.closest<HTMLElement>('[data-detail-delete]')
    if (deleteButton) {
      const isDraft = letter.status === 'draft'
      if (!window.confirm(isDraft ? '删除这份草稿？此操作不可撤销。' : '把来信移入回收站？30 天内可以恢复。')) return
      try {
        await client.deleteLetter(letter.id)
        await afterDelete()
      } catch (error) {
        setStatus(detailBox.querySelector<HTMLElement>('[data-detail-status]'), error instanceof Error ? error.message : '删除失败', true)
      }
    }
  }

  const refreshFriends = (board: FriendBoard | null, error = '') => {
    if (board) friendBoard = board
    friendError = error
    if (!disposed) renderFriends()
  }

  const searchFriendCandidate = async (email: string) => {
    try {
      friendCandidate = await client.searchFriend(email)
      friendError = ''
      renderFriends()
    } catch (error) {
      friendCandidate = null
      friendError = error instanceof Error ? error.message : '查找失败'
      renderFriends()
    }
  }

  const addFriend = async (email: string) => {
    try {
      await client.requestFriend(email)
      if (friendCandidate) friendCandidate = { ...friendCandidate, state: 'pending_out' }
      refreshFriends(await client.friends(), '好友申请已发出，等对方同意')
    } catch (error) {
      refreshFriends(null, error instanceof Error ? error.message : '申请失败')
    }
  }

  const respondFriend = async (requestId: number, accept: boolean) => {
    try {
      refreshFriends(await client.respondFriend(requestId, accept), accept ? '已通过对方的申请' : '已拒绝这条申请')
    } catch (error) {
      refreshFriends(null, error instanceof Error ? error.message : '操作失败')
    }
  }

  const removeFriend = async (friendId: number) => {
    try {
      refreshFriends(await client.removeFriend(friendId), '已解除好友关系')
    } catch (error) {
      refreshFriends(null, error instanceof Error ? error.message : '操作失败')
    }
  }

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (target.closest('[data-post-new]')) { void openCompose(null); return }
    const wallPlay = target.closest<HTMLElement>('[data-post-play]')
    if (wallPlay) {
      const letter = wallLetters.find((item) => item.id === Number(wallPlay.dataset.postPlay))
      const song = letter ? letterToSong(letter) : null
      const status = extra.querySelector<HTMLElement>('[data-post-wall-status]')
      if (!song) return
      if (!letter?.track?.playable) {
        setStatus(status, letter?.track?.reason || '这首歌已失联', true)
        return
      }
      void Promise.resolve(options.play(song)).then(() => {
        setStatus(status, '正在播放')
      }).catch((error: unknown) => {
        setStatus(status, error instanceof Error ? error.message : '歌曲暂不可播放', true)
      })
      return
    }
    const wallReply = target.closest<HTMLElement>('[data-post-reply]')
    if (wallReply) {
      const letter = wallLetters.find((item) => item.id === Number(wallReply.dataset.postReply))
      if (letter?.permissions.reply) {
        void openCompose({
          parentId: letter.id,
          recipientId: letter.sender.id ?? undefined,
          trackKey: letter.track?.key ?? null,
          trackTitle: letter.track?.title ?? null,
          trackArtist: letter.track?.artist ?? null,
        })
      }
      return
    }
    const friendAdd = target.closest<HTMLElement>('[data-friend-add]')
    if (friendAdd) { void addFriend(friendAdd.dataset.friendAdd ?? ''); return }
    const friendAccept = target.closest<HTMLElement>('[data-friend-accept]')
    if (friendAccept) { void respondFriend(Number(friendAccept.dataset.friendAccept), true); return }
    const friendReject = target.closest<HTMLElement>('[data-friend-reject]')
    if (friendReject) { void respondFriend(Number(friendReject.dataset.friendReject), false); return }
    const friendRemove = target.closest<HTMLElement>('[data-friend-remove]')
    if (friendRemove) { void removeFriend(Number(friendRemove.dataset.friendRemove)); return }
    const friendWrite = target.closest<HTMLElement>('[data-friend-write]')
    if (friendWrite) { void openCompose({ recipientId: Number(friendWrite.dataset.friendWrite) }); return }
    const tab = target.closest<HTMLButtonElement>('[data-post-tab]')
    if (tab) { openSection(tab.dataset.postTab as Section); return }
    const letterButton = target.closest<HTMLButtonElement>('[data-letter-open]')
    if (letterButton) { void openLetter(Number(letterButton.dataset.letterOpen)); return }
    if (target.closest('[data-post-more]')) {
      if (currentMode === 'search') void runSearch(searchKeyword, true)
      else if (currentMode === 'outbox') void loadOutbox(true)
      else void loadInbox(true)
      return
    }
    if (target.closest('[data-post-wall-more]')) { void loadGallery(true); return }
    const penpal = target.closest<HTMLButtonElement>('[data-post-penpal]')
    if (penpal && penpal.dataset.postPenpal) {
      void openPenPalRoute(Number(penpal.dataset.postPenpal))
      return
    }
    if (target.closest('[data-post-route-back]')) { void loadPenPals(); return }
    const routeLetters = target.closest<HTMLElement>('[data-post-route-letters]')
    if (routeLetters && routeLetters.dataset.postRouteLetters) {
      penPalId = Number(routeLetters.dataset.postRouteLetters)
      penPalName = route?.penPal.nickname ?? '笔友'
      previousSection = 'penpals'
      section = 'inbox'
      markTabs()
      searchInput.value = ''
      filterSelect.value = ''
      updateFilterOptions()
      void loadMailSection()
      return
    }
    if (target.closest('[data-post-restore]')) {
      const id = Number(target.closest<HTMLElement>('[data-post-restore]')!.dataset.postRestore)
      void client.restoreTrash(id).then(() => loadTrash()).catch((error: unknown) => {
        extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '恢复失败')}</p>`
      })
      return
    }
    if (target.closest('[data-post-purge]')) {
      const id = Number(target.closest<HTMLElement>('[data-post-purge]')!.dataset.postPurge)
      if (!window.confirm('彻底删除这封信？此操作不可撤销。')) return
      void client.purgeTrash(id).then(() => loadTrash()).catch((error: unknown) => {
        extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '删除失败')}</p>`
      })
      return
    }
    if (target.closest('[data-post-unblock]')) {
      const id = Number(target.closest<HTMLElement>('[data-post-unblock]')!.dataset.postUnblock)
      void client.unblock(id).then(() => loadSettings()).catch((error: unknown) => {
        extra.innerHTML = `<p class="post-empty" data-error="true">${escapeHtml(error instanceof Error ? error.message : '解除拒收失败')}</p>`
      })
      return
    }
    if (target.closest('[data-post-block-add]')) {
      const select = extra.querySelector<HTMLSelectElement>('[data-post-block-select]')
      const id = Number(select?.value)
      if (!Number.isSafeInteger(id) || id < 1) {
        setStatus(extra.querySelector<HTMLElement>('[data-post-block-status]'), '请选择一位成员', true)
        return
      }
      void client.block(id).then(() => loadSettings()).catch((error: unknown) => {
        setStatus(extra.querySelector<HTMLElement>('[data-post-block-status]'), error instanceof Error ? error.message : '加入拒收失败', true)
      })
      return
    }
    void handleDetailAction(target)
  }, { signal })

  root.querySelector<HTMLFormElement>('[data-post-search-form]')!.addEventListener('submit', (event) => {
    event.preventDefault()
    const keyword = searchInput.value.trim()
    if (!keyword) {
      penPalId = null
      penPalName = ''
      void loadInbox()
      return
    }
    section = 'inbox'
    markTabs()
    setLayout('mail')
    currentLetter = null
    currentThread = null
    refreshDetail()
    void runSearch(keyword)
  }, { signal })

  filterSelect.addEventListener('change', () => {
    if (section === 'inbox') void loadInbox()
    else if (section === 'letters') void loadOutbox()
  }, { signal })

  extra.addEventListener('submit', (event) => {
    const form = event.target instanceof HTMLFormElement ? event.target : null
    if (!form) return
    if (form.matches('[data-friend-search]')) {
      event.preventDefault()
      const input = form.querySelector<HTMLInputElement>('input[name="email"]')
      void searchFriendCandidate(input?.value ?? '')
      return
    }
    if (!form.matches('[data-post-settings-form]')) return
    event.preventDefault()
    const next: Partial<PostSettings> = {}
    form.querySelectorAll<HTMLInputElement>('[data-post-setting]').forEach((input) => {
      next[input.dataset.postSetting as 'notifyInApp' | 'emailDigest'] = input.checked
    })
    const citySelect = form.querySelector<HTMLSelectElement>('[data-post-city]')
    if (citySelect) next.cityId = citySelect.value || null
    const status = form.querySelector<HTMLElement>('[data-post-settings-status]')
    setStatus(status, '正在保存…')
    void client.saveSettings(next).then((saved) => {
      settings = saved
      setStatus(status, '设置已保存')
    }).catch((error: unknown) => {
      setStatus(status, error instanceof Error ? error.message : '保存失败', true)
    })
  }, { signal })

  const keyboard = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if (section === 'compose') {
      event.preventDefault()
      composeController?.destroy()
      composeController = null
      section = previousSection
      markTabs()
      void (section === 'inbox' || section === 'letters' ? loadMailSection() : openWideSection(section))
    } else if (currentLetter) {
      event.preventDefault()
      currentLetter = null
      currentThread = null
      renderList()
      refreshDetail()
    }
  }
  window.addEventListener('keydown', keyboard, { signal })

  const disposePage = () => {
    if (disposed) return
    disposed = true
    window.clearInterval(pollTimer)
    controller.abort()
    composeController?.destroy()
    host.replaceChildren()
  }

  // 首屏先取概览，拿不到时页面仍能打开，读信时会再次请求。
  refreshDetail()
  void loadOverview()
  void loadInbox()
  pollTimer = window.setInterval(() => {
    if (!disposed && document.visibilityState === 'visible' && !currentLetter) void loadOverview()
  }, 10000)

  return {
    element: root,
    focus: () => searchInput.focus(),
    refresh: () => {
      if (section === 'inbox') void loadInbox()
      else if (section === 'letters') void loadOutbox()
      if (section !== 'compose') void loadOverview()
    },
    get hasOpenDialog() {
      return section === 'compose' || Boolean(currentLetter)
    },
    ownsKeyboardTarget: (target: EventTarget | null) => target === searchInput,
    destroy: disposePage,
  }
}
