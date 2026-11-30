// 明信片附件的落盘与校验：只接受白名单类型，落盘前核对文件头，下载必须经过权限判断。
// 文件不进静态目录，也不信任客户端给的扩展名与 Content-Type。
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const repository = require('../db/postOffice')

const PENDING_TTL_MS = 24 * 60 * 60 * 1000

class AttachmentError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function sniffMagic(buffer, magic) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false
  if (magic === 'jpg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  if (magic === 'png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (magic === 'gif') return buffer.subarray(0, 4).toString('latin1') === 'GIF8'
  if (magic === 'webp') {
    return buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  }
  if (magic === 'pdf') return buffer.subarray(0, 4).toString('latin1') === '%PDF'
  if (magic === 'zip') return buffer[0] === 0x50 && buffer[1] === 0x4b && [0x03, 0x05, 0x07].includes(buffer[2])
  if (magic === 'text') {
    // 纯文本：前 8KB 不允许出现 NUL，避免把二进制伪装成 txt。
    const head = buffer.subarray(0, Math.min(buffer.length, 8192))
    return !head.includes(0)
  }
  return false
}

function safeOriginalName(name) {
  const base = path.basename(String(name || '')).replace(/[\r\n\t]/g, ' ').trim()
  return (base || '附件').slice(0, 120)
}

function serializeAttachment(row) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.original_name,
    mime: row.mime_type,
    size: row.file_size,
    url: `/api/post/attachments/${row.id}`,
  }
}

function createAttachmentStore({ database, config, clock = () => Date.now() }) {
  const directory = path.resolve(config.attachmentDirectory)

  function filePathOf(row) {
    return path.join(directory, row.stored_name)
  }

  function unlinkQuietly(row) {
    try {
      fs.unlinkSync(filePathOf(row))
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // 文件删除失败不阻断数据库清理，但记录下来便于排查。
        console.warn('[post-office] 附件删除失败', row.stored_name, error.code)
      }
    }
  }

  function dropRows(rows) {
    for (const row of rows) {
      unlinkQuietly(row)
      repository.deleteAttachment(database, row.id)
    }
  }

  function cleanupStale() {
    const stale = repository.listStalePendingAttachments(database, clock() - PENDING_TTL_MS)
    if (stale.length) dropRows(stale)
  }

  // 先落盘再写库；任一步失败就把已写入的文件回滚掉，避免产生孤儿文件。
  function save(user, files) {
    const list = Array.isArray(files) ? files : []
    if (!list.length) throw new AttachmentError('请选择要上传的图片或文件')
    if (list.length > config.maxAttachments) {
      throw new AttachmentError(`一封信最多附 ${config.maxAttachments} 个文件`)
    }
    const total = list.reduce((sum, file) => sum + (file.size ?? file.buffer?.length ?? 0), 0)
    if (total > config.maxAttachmentTotalBytes) {
      throw new AttachmentError('附件总大小超过 10MB')
    }

    const created = []
    const written = []
    try {
      fs.mkdirSync(directory, { recursive: true })
      for (const file of list) {
        const type = config.attachmentTypes[file.mimetype]
        if (!type) throw new AttachmentError('不支持的文件类型（仅支持图片、PDF、TXT、ZIP、DOCX）')
        if (!file.buffer || file.buffer.length === 0) throw new AttachmentError('文件内容为空')
        if (file.buffer.length > config.maxAttachmentBytes) {
          throw new AttachmentError('单个文件不能超过 5MB', 413)
        }
        if (!sniffMagic(file.buffer, type.magic)) {
          throw new AttachmentError('文件内容与扩展名不匹配')
        }
        const storedName = `${randomUUID()}${type.ext}`
        fs.writeFileSync(path.join(directory, storedName), file.buffer, { flag: 'wx' })
        written.push(storedName)
        const id = repository.insertAttachment(database, {
          letterId: null,
          uploaderId: user.id,
          kind: type.kind,
          originalName: safeOriginalName(file.originalname),
          storedName,
          mimeType: file.mimetype,
          fileSize: file.buffer.length,
          createdAt: clock(),
        })
        created.push({
          id,
          kind: type.kind,
          name: safeOriginalName(file.originalname),
          mime: file.mimetype,
          size: file.buffer.length,
          url: `/api/post/attachments/${id}`,
        })
      }
      cleanupStale()
      return { attachments: created }
    } catch (error) {
      for (const name of written) {
        try {
          fs.unlinkSync(path.join(directory, name))
        } catch {}
      }
      for (const item of created) repository.deleteAttachment(database, item.id)
      throw error
    }
  }

  function removePending(user, attachmentId) {
    const row = repository.findAttachment(database, attachmentId)
    if (!row || row.uploader_id !== user.id || row.letter_id !== null) {
      throw new AttachmentError('附件不存在', 404)
    }
    dropRows([row])
    return { deleted: true }
  }

  // 只把当前用户名下、尚未绑定的附件绑定到信上；数量与总大小再校验一次。
  function syncLetterAttachments(user, letterId, ids) {
    const wanted = [...new Set((ids ?? []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
    if (wanted.length > config.maxAttachments) {
      throw new AttachmentError(`一封信最多附 ${config.maxAttachments} 个文件`)
    }
    const current = repository.listAttachmentsOfLetter(database, letterId)
    const keep = new Set(wanted)
    const removed = current.filter((row) => !keep.has(row.id))
    if (removed.length) dropRows(removed)

    const existingIds = new Set(current.map((row) => row.id))
    const toLink = wanted.filter((id) => !existingIds.has(id))
    if (!toLink.length) return
    const pending = repository.listPendingAttachments(database, user.id, toLink)
    if (pending.length !== toLink.length) throw new AttachmentError('附件不存在或已被使用')
    const total = [...current.filter((row) => keep.has(row.id)), ...pending].reduce(
      (sum, row) => sum + row.file_size,
      0,
    )
    if (total > config.maxAttachmentTotalBytes) throw new AttachmentError('附件总大小超过 10MB')
    repository.linkAttachments(database, toLink, letterId)
  }

  function removeLetterAttachments(letterId) {
    dropRows(repository.listAttachmentsOfLetter(database, letterId))
  }

  function getForDownload(user, attachmentId) {
    const row = repository.findAttachment(database, attachmentId)
    if (!row) throw new AttachmentError('附件不存在', 404)
    if (row.letter_id === null) {
      if (row.uploader_id !== user.id) throw new AttachmentError('附件不存在', 404)
      return row
    }
    const letter = repository.findLetter(database, row.letter_id)
    if (!letter || letter.status === 'hidden') throw new AttachmentError('附件不存在', 404)
    const isSender = letter.sender_id === user.id
    const isRecipient = letter.recipient_id === user.id
    if (!isSender && !isRecipient) throw new AttachmentError('附件不存在', 404)
    if (
      isRecipient &&
      !(letter.deliver_at !== null && letter.deliver_at <= clock() && letter.deleted_at === null)
    ) {
      throw new AttachmentError('附件不存在', 404)
    }
    return row
  }

  return {
    cleanupStale,
    filePathOf,
    getForDownload,
    removeLetterAttachments,
    removePending,
    save,
    serializeAttachment,
    syncLetterAttachments,
  }
}

module.exports = {
  AttachmentError,
  createAttachmentStore,
  safeOriginalName,
  serializeAttachment,
  sniffMagic,
}
