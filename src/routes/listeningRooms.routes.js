const express = require('express');
const { requireLogin } = require('../middleware/requireLogin');
const { sendSecurityError } = require('../middleware/security');
const { ListeningRoomError } = require('../services/listeningRoom.service');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function createListeningRoomsRouter({ service, limiter, joinLimiter }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, requireLogin);
  if (limiter) router.use(limiter);

  router.param('id', (req, res, next, id) => {
    if (!UUID.test(id)) return sendSecurityError(res, 404, '房间不存在');
    return next();
  });

  router.post('/', (req, res) => {
    return res.status(201).json({ success: true, ...service.create(req.user) });
  });

  router.get('/current', (req, res) => {
    return res.json({ success: true, room: service.getCurrent(req.user.id) });
  });

  router.get('/:id', (req, res) => {
    return res.json({ success: true, room: service.get(req.params.id, req.user.id) });
  });

  router.post('/:id/join', ...(joinLimiter ? [joinLimiter] : []), (req, res) => {
    // URL 只携带房间编号，邀请凭证通过请求体提交。
    const token = req.body?.token;
    if (typeof token !== 'string' || !INVITE_TOKEN.test(token)) {
      return sendSecurityError(res, 400, '邀请凭证格式无效');
    }
    return res.json({ success: true, room: service.join(req.params.id, token, req.user) });
  });

  router.post('/:id/invite', (req, res) => {
    return res.json({ success: true, invite: service.rotateInvite(req.params.id, req.user.id) });
  });

  router.post('/:id/heartbeat', (req, res) => {
    return res.json({ success: true, room: service.heartbeat(req.params.id, req.user.id) });
  });

  router.delete('/:id/members/me', (req, res) => {
    service.leave(req.params.id, req.user.id);
    return res.status(204).end();
  });

  router.use((error, req, res, next) => {
    if (error instanceof ListeningRoomError)
      return sendSecurityError(res, error.status, error.message);
    return next(error);
  });
  return router;
}

module.exports = { createListeningRoomsRouter };
