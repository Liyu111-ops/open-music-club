const express = require('express')
const fs = require('node:fs')
const multer = require('multer')
const {
  PostOfficeError,
  createPostOfficeService,
} = require('../services/postOffice.service')
const { createPostOfficeConfig } = require('../config/postOffice')

function readLetterId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new PostOfficeError('信件 ID 无效')
  }
  return Number(value)
}

function readMemberId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new PostOfficeError('成员 ID 无效')
  }
  return Number(value)
}

function queryOf(req) {
  const query = {}
  for (const key of ['limit', 'cursor', 'unread', 'penPalId', 'source', 'status', 'q', 'offset', 'reported']) {
    const value = req.query[key]
    if (typeof value === 'string') query[key] = value
  }
  return query
}

function errorHandler(error, req, res, next) {
  if (error instanceof PostOfficeError) {
    return res.status(error.status).json({ success: false, message: error.message })
  }
  return next(error)
}

function createPostOfficeRouter({
  database,
  notifier = null,
  config = createPostOfficeConfig(),
  clock,
} = {}) {
  const router = express.Router()
  const service = createPostOfficeService({ database, config, notifier, clock })

  // 附件走内存缓冲：先校验文件头再落盘，任何一步失败都不会留下孤儿文件。
  const uploader = multer({
    storage: multer.memoryStorage(),
    // 浏览器以 UTF-8 发送中文文件名，multer 默认按 latin1 解码会变成乱码。
    defParamCharset: 'utf8',
    limits: {
      fileSize: config.maxAttachmentBytes,
      files: config.maxAttachments,
      fields: 8,
      fieldSize: 4096,
      parts: 12,
    },
  })
  const uploadAttachments = (req, res, next) => {
    uploader.array('files', config.maxAttachments)(req, res, (error) => {
      if (!error) return next()
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, message: '单个文件不能超过 5MB' })
      }
      if (error.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({ success: false, message: `一封信最多附 ${config.maxAttachments} 个文件` })
      }
      return res.status(400).json({ success: false, message: '上传内容无效' })
    })
  }

  // 私人信件一律不进入浏览器缓存或共享缓存。
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  router.get('/members', (req, res) => {
    res.json({ success: true, ...service.listMembers(req.user) })
  })

  router.get('/overview', (req, res) => {
    res.json({ success: true, ...service.getOverview(req.user) })
  })

  router.get('/catalog', (req, res) => {
    res.json({ success: true, ...service.getCollection(req.user) })
  })

  router.get('/collection', (req, res) => {
    res.json({ success: true, ...service.getCollection(req.user) })
  })

  router.post('/attachments', uploadAttachments, (req, res) => {
    res.status(201).json({ success: true, ...service.uploadAttachments(req.user, req.files) })
  })

  router.delete('/attachments/:id', (req, res) => {
    res.json({ success: true, ...service.deletePendingAttachment(req.user, readLetterId(req.params.id)) })
  })

  router.get('/attachments/:id', (req, res) => {
    const { row, filePath } = service.attachmentForDownload(req.user, readLetterId(req.params.id))
    if (!fs.existsSync(filePath)) throw new PostOfficeError('附件已丢失', 404)
    res.set('Content-Type', row.mime_type)
    res.set('Content-Length', String(row.file_size))
    const disposition = row.kind === 'image' ? 'inline' : 'attachment'
    res.set(
      'Content-Disposition',
      `${disposition}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    )
    fs.createReadStream(filePath).pipe(res)
  })

  router.get('/inbox', (req, res) => {
    res.json({ success: true, ...service.listInbox(req.user, queryOf(req)) })
  })

  router.get('/outbox', (req, res) => {
    res.json({ success: true, ...service.listOutbox(req.user, queryOf(req)) })
  })

  router.get('/pen-pals', (req, res) => {
    res.json({ success: true, ...service.listPenPals(req.user) })
  })

  // 城市目录 + 笔友航线：前端据此画连线图与里程统计
  router.get('/cities', (req, res) => {
    res.json({ success: true, ...service.listCities() })
  })

  router.get('/pen-pals/:userId/route', (req, res) => {
    const userId = readMemberId(req.params.userId)
    res.json({ success: true, ...service.penPalRoute(req.user, userId) })
  })

  router.get('/wall', (req, res) => {
    res.json({ success: true, ...service.listWall(req.user, queryOf(req)) })
  })

  router.get('/search', (req, res) => {
    res.json({ success: true, ...service.search(req.user, queryOf(req)) })
  })

  router.get('/trash', (req, res) => {
    res.json({ success: true, ...service.listTrash(req.user) })
  })

  router.post('/trash/:id/restore', (req, res) => {
    const letterId = readLetterId(req.params.id)
    res.json({ success: true, ...service.restoreTrash(req.user, letterId) })
  })

  router.delete('/trash/:id', (req, res) => {
    const letterId = readLetterId(req.params.id)
    res.json({ success: true, ...service.purgeTrash(req.user, letterId) })
  })

  router.get('/settings', (req, res) => {
    res.json({ success: true, settings: service.getSettings(req.user.id) })
  })

  router.put('/settings', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new PostOfficeError('设置内容无效')
    }
    res.json({ success: true, settings: service.saveSettings(req.user, req.body) })
  })

  router.get('/blocks', (req, res) => {
    res.json({ success: true, ...service.listBlocks(req.user) })
  })

  router.put('/blocks/:userId', (req, res) => {
    const userId = readMemberId(req.params.userId)
    res.json({ success: true, ...service.blockUser(req.user, userId) })
  })

  router.delete('/blocks/:userId', (req, res) => {
    const userId = readMemberId(req.params.userId)
    res.json({ success: true, ...service.unblockUser(req.user, userId) })
  })

  // ---- 好友：邮箱查找、申请、同意/拒绝、删除 ----
  router.get('/friends', (req, res) => {
    res.json({ success: true, ...service.listFriendBoard(req.user) })
  })

  router.get('/friends/search', (req, res) => {
    const email = typeof req.query.email === 'string' ? req.query.email : ''
    res.json({ success: true, ...service.searchFriend(req.user, email) })
  })

  router.post('/friends/requests', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new PostOfficeError('申请内容无效')
    }
    res.status(201).json({ success: true, ...service.sendFriendRequest(req.user, req.body.email) })
  })

  router.post('/friends/requests/:id/accept', (req, res) => {
    const requestId = readLetterId(req.params.id)
    res.json({ success: true, ...service.respondFriendRequest(req.user, requestId, true) })
  })

  router.post('/friends/requests/:id/reject', (req, res) => {
    const requestId = readLetterId(req.params.id)
    res.json({ success: true, ...service.respondFriendRequest(req.user, requestId, false) })
  })

  router.delete('/friends/:userId', (req, res) => {
    const userId = readMemberId(req.params.userId)
    res.json({ success: true, ...service.removeFriend(req.user, userId) })
  })

  router.post('/letters', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new PostOfficeError('信件内容无效')
    }
    const letter = service.createLetter(req.user, req.body)
    res.status(201).json({ success: true, letter })
  })

  router.get('/letters/:id', (req, res) => {
    const letterId = readLetterId(req.params.id)
    res.json({ success: true, letter: service.getLetter(req.user, letterId) })
  })

  router.patch('/letters/:id', (req, res) => {
    const letterId = readLetterId(req.params.id)
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new PostOfficeError('信件内容无效')
    }
    res.json({ success: true, letter: service.updateLetter(req.user, letterId, req.body) })
  })

  router.delete('/letters/:id', (req, res) => {
    const letterId = readLetterId(req.params.id)
    res.json({ success: true, ...service.deleteLetter(req.user, letterId) })
  })

  router.post('/letters/:id/read', (req, res) => {
    const letterId = readLetterId(req.params.id)
    res.json({ success: true, ...service.markRead(req.user, letterId) })
  })

  router.get('/threads/:rootId', (req, res) => {
    const rootId = readLetterId(req.params.rootId)
    res.json({ success: true, ...service.listThread(req.user, rootId) })
  })

  router.use(errorHandler)
  return router
}

module.exports = {
  createPostOfficeRouter,
  readLetterId,
}
