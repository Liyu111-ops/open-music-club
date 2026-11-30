// 撰写与寄递：双源选歌器、短笺、信纸/邮票、匿名、定时投递与草稿。
// 该视图只产出信件字段，播放动作由工作区注入，不创建第二套播放器。
import { escapeHtml } from '../../shared/html.ts'
import {
  fetchLocalSearchItems,
  fetchNeteaseSearchItems,
  filterSearchItems,
  type SearchItem,
  type SearchSource,
} from '../../services/music/search.ts'
import {
  NOTE_MAX_LENGTH,
  scheduleBounds,
  toDateTimeLocal,
  validateCompose,
  type LetterInput,
  type PostAttachment,
  type PostCollection,
  type PostLetter,
  type PostMember,
  type PostOfficeClient,
} from '../../services/post-office.ts'
import { memberOptionMarkup } from './letter-components.ts'

export type ComposeInitial = {
  recipientId?: number
  parentId?: number
  draftId?: number
  trackKey?: string | null
  trackTitle?: string | null
  trackArtist?: string | null
  note?: string
  stationeryId?: string | null
  stampId?: string | null
  anonymous?: boolean
  deliverAt?: number | null
  // 编辑草稿时带回已保存的附件
  attachments?: PostAttachment[]
  // 收件人可能已经不在好友列表里，编辑草稿时仍要显示原收件人
  recipientName?: string
}

type SelectedTrack = { key: string; title: string; artist: string; source: SearchSource; sourceId: string }

function parseInitialTrack(initial: ComposeInitial): SelectedTrack | null {
  if (!initial.trackKey) return null
  const match = /^(local|netease):([1-9]\d*)$/.exec(initial.trackKey)
  if (!match) return null
  return {
    key: initial.trackKey,
    title: initial.trackTitle || '未知歌曲',
    artist: initial.trackArtist || '未知艺术家',
    source: match[1] as SearchSource,
    sourceId: match[2],
  }
}

function stationeryRuleText(rule: { type: string; n?: number }): string {
  switch (rule.type) {
    case 'always':
      return '默认可用'
    case 'send_count':
      return `寄出 ${rule.n} 封后解锁`
    case 'receive_count':
      return `收到 ${rule.n} 封后解锁`
    case 'night_delivery':
      return '寄出深夜送达的信后解锁'
    case 'thread_length':
      return `长卷达到 ${rule.n} 封后解锁`
    default:
      return '继续寄信即可解锁'
  }
}

function stampRuleText(rule: { type: string; n?: number }): string {
  switch (rule.type) {
    case 'send_count':
      return `寄出 ${rule.n} 封`
    case 'night_delivery':
      return '深夜送达'
    case 'month_first':
      return '本月首封'
    case 'self_letter':
      return '寄一封时光信'
    case 'distinct_pen_pals':
      return `与 ${rule.n} 位笔友通信`
    case 'thread_length':
      return `长卷达到 ${rule.n} 封`
    case 'reply_count':
      return `回 ${rule.n} 封信`
    default:
      return '按规则解锁'
  }
}

export function createComposeMarkup(options: {
  members: PostMember[]
  collection: PostCollection
  initial?: ComposeInitial
  selfId: number
}): string {
  const { members, collection, initial = {}, selfId } = options
  const editing = Boolean(initial.draftId)
  return `<section class="post-compose" data-post-compose aria-label="撰写信件">
    <header class="post-compose-head">
      <div><p>WRITE / LETTER</p><h3 data-compose-title>${editing ? '继续写这封草稿' : '写一封新信'}</h3><small>一首歌，一段话，只寄给指定的人。</small></div>
      <button type="button" class="post-ghost-button" data-compose-cancel>返回</button>
    </header>
    <div class="post-compose-grid">
      <div class="post-compose-main">
        <label class="post-field">收信人 <b>*</b>
          <select data-compose-recipient${initial.parentId ? ' disabled' : ''}>
            <option value="">选择一位成员</option>
            ${initial.recipientId && !members.some((member) => member.id === initial.recipientId)
              ? `<option value="${initial.recipientId}" selected>${escapeHtml(initial.recipientName || '原收件人')}（原收件人）</option>`
              : ''}
            ${members.filter((member) => !member.blocked).map((member) => memberOptionMarkup(member, initial.recipientId)).join('')}
            <option value="${selfId}"${initial.recipientId === selfId ? ' selected' : ''}>寄给未来的自己（时光信）</option>
          </select>
          <small data-compose-recipient-note>${initial.parentId ? '回信只能寄给原信的作者。' : '只会出现在对方的收件箱，不会进入任何公开时间线。'}</small>
        </label>
        <div class="post-field"><span>随信歌曲 <b>*</b></span>
          <div class="post-track-picker">
            <div class="post-track-search">
              <div class="post-track-tabs" role="group" aria-label="歌曲来源">
                <button type="button" data-compose-source="local" aria-pressed="true">本地音乐</button>
                <button type="button" data-compose-source="netease" aria-pressed="false">网易云</button>
              </div>
              <label class="sr-only" for="post-track-query">搜索歌曲</label>
              <input id="post-track-query" type="search" data-compose-query maxlength="80" autocomplete="off" placeholder="输入歌名、歌手或专辑" />
            </div>
            <div class="post-track-selected" data-compose-selected><span>还没有选歌</span></div>
            <ul class="post-track-results" data-compose-results></ul>
            <p class="post-compose-status" data-compose-track-status role="status">正在读取本地音乐…</p>
          </div>
        </div>
        <label class="post-field">短笺 <span class="post-counter" data-compose-counter>0 / ${NOTE_MAX_LENGTH}</span>
          <textarea data-compose-note rows="6" maxlength="${NOTE_MAX_LENGTH}" placeholder="写一句话，随歌曲一起寄出。换行会被保留。">${escapeHtml(initial.note || '')}</textarea>
          <small>纯文本，最多 ${NOTE_MAX_LENGTH} 字；不会渲染 HTML。</small>
        </label>
        <div class="post-field post-attachment-field">
          <span>图片与文件 <small>最多 3 个：图片 / PDF / TXT / ZIP / DOCX，单个 5MB、合计 10MB</small></span>
          <div class="post-attachment-list" data-compose-attachments></div>
          <label class="post-attachment-add">
            <input type="file" data-compose-files multiple hidden
              accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,application/zip,.docx" />
            <span>+ 添加图片或文件</span>
          </label>
          <p class="post-compose-status" data-compose-attachment-status role="status"></p>
        </div>
      </div>
      <aside class="post-compose-side">
        <fieldset class="post-fieldset">
          <legend>信纸</legend>
          <div class="post-stationery-grid">
            ${collection.stationery.map((item) => `<label class="post-stationery-option ${item.className}${item.unlocked ? '' : ' is-locked'}" title="${escapeHtml(stationeryRuleText(item.rule))}">
              <input type="radio" name="post-stationery" value="${item.id}"${(initial.stationeryId || 'plain') === item.id ? ' checked' : ''}${item.unlocked ? '' : ' disabled'} />
              <span><b>${escapeHtml(item.name)}</b><small>${escapeHtml(item.english)}</small></span>
            </label>`).join('')}
          </div>
        </fieldset>
        <fieldset class="post-fieldset">
          <legend>邮票</legend>
          <div class="post-stamp-grid">
            <label class="post-stamp-option"><input type="radio" name="post-stamp" value=""${initial.stampId ? '' : ' checked'} /><span><b>不贴</b><small>NO STAMP</small></span></label>
            ${collection.stamps.map((stamp) => `<label class="post-stamp-option${stamp.acquired ? '' : ' is-locked'}" title="${stamp.acquired ? escapeHtml(stamp.name) : `尚未获得：${stampRuleText(stamp.rule)}`}">
              <input type="radio" name="post-stamp" value="${stamp.id}"${initial.stampId === stamp.id ? ' checked' : ''}${stamp.acquired ? '' : ' disabled'} />
              <span><b>${escapeHtml(stamp.glyph)}</b><small>${escapeHtml(stamp.name)}</small></span>
            </label>`).join('')}
          </div>
        </fieldset>
        <div class="post-compose-options">
          <label class="post-check"><input type="checkbox" data-compose-anonymous${initial.anonymous ? ' checked' : ''} /> 匿名寄出 <small>收件人只会看到随机笔名</small></label>
          <label class="post-check"><input type="checkbox" data-compose-publish /> 寄出后允许上明信片墙 <small>仍需对方也同意</small></label>
          <label class="post-check"><input type="checkbox" data-compose-schedule${initial.deliverAt ? ' checked' : ''} /> 定时送达 <small>最少 60 秒后，最多一年内</small></label>
          <input type="datetime-local" data-compose-deliver aria-label="选择送达时间" value="${initial.deliverAt ? toDateTimeLocal(initial.deliverAt) : ''}"${initial.deliverAt ? '' : ' disabled'} />
        </div>
        <div class="post-compose-actions">
          <button type="button" class="post-ghost-button" data-compose-draft>${editing ? '保存草稿' : '存为草稿'}</button>
          <button type="button" class="post-primary-button" data-compose-send>${editing ? '寄出这封信' : '寄出'}</button>
        </div>
        <p class="post-compose-feedback" data-compose-feedback role="status" aria-live="polite"></p>
      </aside>
    </div>
  </section>`
}

export function mountCompose(host: HTMLElement, options: {
  client: PostOfficeClient
  members: PostMember[]
  collection: PostCollection
  selfId: number
  initial?: ComposeInitial
  onSent(letter: PostLetter): void
  onCancel(): void
}) {
  const initial = options.initial || {}
  host.innerHTML = createComposeMarkup({
    members: options.members,
    collection: options.collection,
    initial,
    selfId: options.selfId,
  })
  const root = host.querySelector<HTMLElement>('[data-post-compose]')!
  const recipient = root.querySelector<HTMLSelectElement>('[data-compose-recipient]')!
  const query = root.querySelector<HTMLInputElement>('[data-compose-query]')!
  const results = root.querySelector<HTMLUListElement>('[data-compose-results]')!
  const selectedBox = root.querySelector<HTMLElement>('[data-compose-selected]')!
  const trackStatus = root.querySelector<HTMLElement>('[data-compose-track-status]')!
  const note = root.querySelector<HTMLTextAreaElement>('[data-compose-note]')!
  const counter = root.querySelector<HTMLElement>('[data-compose-counter]')!
  const feedback = root.querySelector<HTMLElement>('[data-compose-feedback]')!
  const schedule = root.querySelector<HTMLInputElement>('[data-compose-schedule]')!
  const deliverAtInput = root.querySelector<HTMLInputElement>('[data-compose-deliver]')!
  const anonymous = root.querySelector<HTMLInputElement>('[data-compose-anonymous]')!
  const publish = root.querySelector<HTMLInputElement>('[data-compose-publish]')!
  const draftButton = root.querySelector<HTMLButtonElement>('[data-compose-draft]')!
  const sendButton = root.querySelector<HTMLButtonElement>('[data-compose-send]')!
  const attachmentList = root.querySelector<HTMLElement>('[data-compose-attachments]')!
  const fileInput = root.querySelector<HTMLInputElement>('[data-compose-files]')!
  const attachmentStatus = root.querySelector<HTMLElement>('[data-compose-attachment-status]')!
  const controller = new AbortController()
  const { signal } = controller
  const bounds = scheduleBounds()
  deliverAtInput.min = bounds.min
  deliverAtInput.max = bounds.max

  let source: SearchSource = 'local'
  let localItems: SearchItem[] = []
  let neteaseItems: SearchItem[] = []
  let selected: SelectedTrack | null = parseInitialTrack(initial)
  let localLoading = true
  let neteaseLoading = false
  let localError = ''
  let neteaseError = ''
  let neteaseTimer = 0
  let requestSerial = 0
  let neteaseController: AbortController | null = null
  let busy = false
  let disposed = false
  // pending=true 表示刚上传、尚未绑定到信；编辑草稿时带回的附件直接随信件保存。
  let attachments: { id: number; name: string; kind: 'image' | 'file'; size: number; url: string; pending?: boolean }[] =
    (initial.attachments || []).map((item) => ({ ...item, pending: false }))

  const formatSize = (bytes: number) => bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`

  const renderAttachments = () => {
    attachmentList.innerHTML = attachments.map((item) => `<div class="post-attachment-chip" data-attachment-id="${item.id}">
      ${item.kind === 'image'
        ? `<img src="${item.url}" alt="${escapeHtml(item.name)}" loading="lazy" />`
        : '<span class="post-attachment-icon" aria-hidden="true">▤</span>'}
      <span class="post-attachment-copy"><strong>${escapeHtml(item.name)}</strong><small>${formatSize(item.size)}</small></span>
      <button type="button" data-compose-remove-attachment="${item.id}" aria-label="移除 ${escapeHtml(item.name)}">×</button>
    </div>`).join('')
    if (!attachments.length) attachmentList.innerHTML = '<p class="post-attachment-empty">还没有添加附件。</p>'
  }

  const setAttachmentStatus = (message: string, error = false) => {
    attachmentStatus.textContent = message
    attachmentStatus.dataset.error = String(error)
  }

  renderAttachments()

  const updateCounter = () => {
    counter.textContent = `${[...note.value].length} / ${NOTE_MAX_LENGTH}`
  }

  const setFeedback = (message: string, error = false) => {
    feedback.textContent = message
    feedback.dataset.error = String(error)
  }

  const currentItems = () => source === 'local' ? localItems : neteaseItems

  const renderSelected = () => {
    if (!selected) {
      selectedBox.innerHTML = '<span>还没有选歌</span>'
      return
    }
    selectedBox.innerHTML = `<span class="post-source-tag" data-source="${selected.source}">${selected.source === 'local' ? 'LOCAL' : 'NETEASE'}</span>
      <strong>${escapeHtml(selected.title)}</strong><small>${escapeHtml(selected.artist)}</small>
      <button type="button" data-compose-clear-track aria-label="取消已选歌曲">×</button>`
  }

  const renderResults = () => {
    const matches = filterSearchItems(currentItems(), query.value, source, 'song').slice(0, 30)
    results.innerHTML = matches.map((item, index) => `<li>
      <button type="button" class="post-track-result${selected?.key === item.key ? ' is-selected' : ''}" data-compose-track="${escapeHtml(item.key)}">
        <span>${String(index + 1).padStart(2, '0')}</span>
        <span class="post-track-result-copy"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist)} · ${escapeHtml(item.album)}</small></span>
        <b class="post-source-tag" data-source="${item.source}">${item.source === 'local' ? 'LOCAL' : 'NETEASE'}</b>
      </button>
    </li>`).join('')
    const loading = localLoading || neteaseLoading
    const error = source === 'local' ? localError : neteaseError
    trackStatus.textContent = error || (loading
      ? '正在检索歌曲…'
      : matches.length
        ? `找到 ${matches.length} 首歌曲，点选即可随信寄出。`
        : source === 'netease' && !query.value.trim()
          ? '输入关键词搜索网易云音乐。'
          : '没有匹配的歌曲。')
    trackStatus.dataset.error = String(Boolean(error))
  }

  const render = () => {
    renderSelected()
    renderResults()
    updateCounter()
  }

  const loadLocal = () => {
    localLoading = true
    localError = ''
    render()
    void fetchLocalSearchItems(undefined, signal).then((items) => {
      if (disposed || signal.aborted) return
      localItems = items.filter((item) => item.kind === 'song')
      localLoading = false
      render()
    }).catch(() => {
      if (disposed || signal.aborted) return
      localLoading = false
      localError = '本地音乐暂时无法加载'
      render()
    })
  }

  const searchNetease = (immediate = false) => {
    requestSerial += 1
    const serial = requestSerial
    window.clearTimeout(neteaseTimer)
    neteaseController?.abort()
    neteaseItems = []
    neteaseError = ''
    if (source !== 'netease' || !query.value.trim()) {
      neteaseLoading = false
      render()
      return
    }
    neteaseLoading = true
    render()
    neteaseTimer = window.setTimeout(() => {
      const current = new AbortController()
      neteaseController = current
      void fetchNeteaseSearchItems(query.value, 'song', undefined, current.signal).then((items) => {
        if (disposed || serial !== requestSerial || current.signal.aborted) return
        neteaseItems = items.filter((item) => item.kind === 'song')
        neteaseLoading = false
        render()
      }).catch(() => {
        if (disposed || current.signal.aborted) return
        neteaseLoading = false
        neteaseError = '网易云搜索暂时不可用'
        render()
      })
    }, immediate ? 0 : 320)
  }

  const applyScheduleState = () => {
    const self = Number(recipient.value) === options.selfId
    if (self) schedule.checked = true
    schedule.disabled = self
    deliverAtInput.disabled = !schedule.checked
    if (schedule.checked && !deliverAtInput.value) {
      deliverAtInput.value = toDateTimeLocal(Date.now() + 60 * 60 * 1000)
    }
  }

  const buildPayload = (): LetterInput => {
    const deliverAt = schedule.checked && deliverAtInput.value
      ? new Date(deliverAtInput.value).getTime()
      : null
    const payload: LetterInput = {
      recipientId: Number(recipient.value) || undefined,
      trackKey: selected?.key ?? null,
      trackTitle: selected?.title ?? null,
      trackArtist: selected?.artist ?? null,
      note: note.value,
      stationeryId: (root.querySelector<HTMLInputElement>('input[name="post-stationery"]:checked')?.value) || 'plain',
      stampId: (root.querySelector<HTMLInputElement>('input[name="post-stamp"]:checked')?.value) || null,
      anonymous: anonymous.checked,
      deliverAt,
    }
    if (initial.parentId) payload.parentId = initial.parentId
    if (attachments.length) payload.attachmentIds = attachments.map((item) => item.id)
    else if (initial.draftId) payload.attachmentIds = []
    return payload
  }

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length || busy || disposed) return
    const incoming = [...files]
    if (attachments.length + incoming.length > 3) {
      setAttachmentStatus('一封信最多附 3 个文件', true)
      fileInput.value = ''
      return
    }
    if (incoming.some((file) => file.size > 5 * 1024 * 1024)) {
      setAttachmentStatus('单个文件不能超过 5MB', true)
      fileInput.value = ''
      return
    }
    const total = attachments.reduce((sum, item) => sum + item.size, 0) +
      incoming.reduce((sum, file) => sum + file.size, 0)
    if (total > 10 * 1024 * 1024) {
      setAttachmentStatus('附件合计不能超过 10MB', true)
      fileInput.value = ''
      return
    }
    setAttachmentStatus('正在上传…')
    try {
      const uploaded = await options.client.uploadAttachments(incoming)
      attachments = [...attachments, ...uploaded.map((item) => ({ ...item, pending: true }))]
      renderAttachments()
      setAttachmentStatus(`已上传 ${uploaded.length} 个附件`)
    } catch (error) {
      setAttachmentStatus(error instanceof Error ? error.message : '上传失败，请重试', true)
    } finally {
      fileInput.value = ''
    }
  }

  fileInput.addEventListener('change', () => { void uploadFiles(fileInput.files) }, { signal })

  const setBusy = (value: boolean) => {
    busy = value
    draftButton.disabled = value
    sendButton.disabled = value
    root.setAttribute('aria-busy', String(value))
  }

  const submit = async (mode: 'draft' | 'send') => {
    if (busy || disposed) return
    const recipientId = Number(recipient.value) || null
    const validation = validateCompose({
      recipientId,
      trackKey: selected?.key ?? null,
      note: note.value,
      mode,
      scheduled: schedule.checked,
      deliverAt: schedule.checked && deliverAtInput.value ? new Date(deliverAtInput.value).getTime() : null,
      isSelf: recipientId === options.selfId,
    })
    if (validation) {
      setFeedback(validation, true)
      return
    }
    setBusy(true)
    setFeedback(mode === 'send' ? '正在封装这封信…' : '正在保存草稿…')
    try {
      const payload = buildPayload()
      let letter
      if (initial.draftId) {
        letter = await options.client.updateLetter(initial.draftId, mode === 'send' ? { ...payload, send: true } : payload)
      } else {
        letter = await options.client.createLetter({ ...payload, action: mode })
      }
      if (mode === 'send' && publish.checked) {
        try {
          letter = await options.client.updateLetter(letter.id, { pubSenderOk: true })
        } catch {
          // 上墙同意是附加动作，失败不改变“已寄出”的结果。
        }
      }
      options.onSent(letter)
    } catch (error) {
      if (disposed) return
      setFeedback(error instanceof Error ? error.message : '寄信失败，请稍后再试', true)
      setBusy(false)
    }
  }

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null
    const removeButton = target ? target.closest<HTMLElement>('[data-compose-remove-attachment]') : null
    if (removeButton) {
      const id = Number(removeButton.dataset.composeRemoveAttachment)
      const item = attachments.find((entry) => entry.id === id)
      attachments = attachments.filter((entry) => entry.id !== id)
      renderAttachments()
      setAttachmentStatus(item?.pending ? '已移除这个附件' : '保存草稿后会一并移除')
      if (item?.pending) void options.client.removeAttachment(id).catch(() => undefined)
      return
    }
    if (!target) return
    if (target.closest('[data-compose-cancel]')) { options.onCancel(); return }
    if (target.closest('[data-compose-draft]')) { void submit('draft'); return }
    if (target.closest('[data-compose-send]')) { void submit('send'); return }
    if (target.closest('[data-compose-clear-track]')) {
      selected = null
      render()
      return
    }
    const sourceButton = target.closest<HTMLButtonElement>('[data-compose-source]')
    if (sourceButton) {
      source = sourceButton.dataset.composeSource as SearchSource
      root.querySelectorAll<HTMLButtonElement>('[data-compose-source]').forEach((button) => {
        button.setAttribute('aria-pressed', String(button === sourceButton))
      })
      searchNetease(true)
      render()
      return
    }
    const trackButton = target.closest<HTMLButtonElement>('[data-compose-track]')
    if (trackButton) {
      const item = currentItems().find((entry) => entry.key === trackButton.dataset.composeTrack)
      if (!item) return
      selected = {
        key: item.key,
        title: item.title,
        artist: item.artist,
        source: item.source,
        sourceId: item.sourceId,
      }
      render()
      setFeedback('已选好随信歌曲。')
    }
  }, { signal })

  query.addEventListener('input', () => {
    if (source === 'netease') searchNetease()
    renderResults()
  }, { signal })

  recipient.addEventListener('change', applyScheduleState, { signal })
  schedule.addEventListener('change', applyScheduleState, { signal })
  note.addEventListener('input', () => {
    updateCounter()
    if (feedback.dataset.error === 'true') setFeedback('')
  }, { signal })

  applyScheduleState()
  render()
  loadLocal()

  return {
    element: root,
    focus: () => recipient.focus(),
    destroy() {
      if (disposed) return
      disposed = true
      window.clearTimeout(neteaseTimer)
      controller.abort()
      neteaseController?.abort()
      host.replaceChildren()
    },
  }
}
