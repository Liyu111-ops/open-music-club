const express = require('express');
const { requireLogin } = require('../middleware/requireLogin');
const { sendSecurityError } = require('../middleware/security');
const { ListeningRoomError } = require('../services/listeningRoom.service');
const { createListeningRoomEventStream } = require('../services/listeningRoomEventStream');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function isUuid(value) {
  return typeof value === 'string' && UUID.test(value);
}

function readCandidate(input) {
  const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment = null } = input || {};
  if (
    typeof candidate !== 'string' ||
    candidate.length > 2048 ||
    (candidate && !candidate.startsWith('candidate:')) ||
    (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) ||
    (sdpMLineIndex !== null &&
      (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 65535)) ||
    (usernameFragment !== null &&
      (typeof usernameFragment !== 'string' || usernameFragment.length > 256)) ||
    (candidate && sdpMid === null && sdpMLineIndex === null)
  ) {
    return null;
  }
  return { candidate, sdpMid, sdpMLineIndex, usernameFragment };
}

function readSignal(body) {
  const { type, negotiationId, sdp, candidates } = body || {};
  if (!isUuid(negotiationId)) return null;
  if (
    (type === 'offer' || type === 'answer') &&
    typeof sdp === 'string' &&
    sdp.length <= 32_768 &&
    /^v=0\r?\n/.test(sdp)
  ) {
    return { type, negotiationId, sdp };
  }
  if (
    type !== 'ice' ||
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length > 16
  ) {
    return null;
  }
  const batch = candidates.map(readCandidate);
  return batch.every(Boolean) ? { type, negotiationId, candidates: batch } : null;
}

function readPlayback(body) {
  const { track, playing, positionMs, anchorTimeMs, version } = body || {};
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !Number.isSafeInteger(anchorTimeMs) ||
    anchorTimeMs < 1 ||
    !Number.isSafeInteger(positionMs) ||
    positionMs < 0 ||
    typeof playing !== 'boolean'
  ) {
    return null;
  }
  if (track === null && !playing && positionMs === 0) {
    return { track, playing, positionMs, anchorTimeMs, version };
  }
  const { source, sourceId } = track || {};
  if (
    !['local', 'netease'].includes(source) ||
    typeof sourceId !== 'string' ||
    !/^[1-9]\d*$/.test(sourceId) ||
    !Number.isSafeInteger(Number(sourceId))
  ) {
    return null;
  }
  return { track: { source, sourceId }, playing, positionMs, anchorTimeMs, version };
}

function streamIdentity(req) {
  return { userId: req.user.id, sessionId: req.sessionID, connectionId: req.body?.connectionId };
}

function createListeningRoomsRouter({ service, limiter, joinLimiter }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  }, requireLogin);
  if (limiter) router.use(limiter);

  router.param('id', (req, res, next, id) => {
    if (!isUuid(id)) return sendSecurityError(res, 404, '房间不存在');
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

  router.get('/:id/clock', (req, res) => {
    service.get(req.params.id, req.user.id);
    return res.json({ success: true, serverTimeMs: Date.now() });
  });

  router.head('/:id/events', (req, res) => res.set('Allow', 'GET').status(405).end());
  router.get('/:id/events', (req, res) => {
    if (res.destroyed) return;
    // 普通导航携带的 Cookie 不能替换已连接的事件流。
    const acceptsEvents = req
      .get('Accept')
      ?.split(',')
      .some((value) => value.trim().toLowerCase() === 'text/event-stream');
    if (!acceptsEvents) return sendSecurityError(res, 406, '请使用事件流连接');
    const stream = createListeningRoomEventStream(req, res);
    stream.start(service.subscribe(req.params.id, streamIdentity(req), stream));
  });

  router.post('/:id/signals', (req, res) => {
    const sender = streamIdentity(req);
    const target = req.body?.targetConnectionId;
    const signal = readSignal(req.body);
    if (!isUuid(sender.connectionId) || !isUuid(target) || !signal) {
      return sendSecurityError(res, 400, '信令格式无效');
    }
    service.relaySignal(req.params.id, sender, target, signal);
    return res.status(204).end();
  });

  router.put('/:id/playback', (req, res) => {
    const sender = streamIdentity(req);
    const playback = readPlayback(req.body);
    if (!isUuid(sender.connectionId) || !playback) {
      return sendSecurityError(res, 400, '播放状态格式无效');
    }
    return res.json({ success: true, ...service.publishPlayback(req.params.id, sender, playback) });
  });

  router.put('/:id/fallback', (req, res) => {
    const sender = streamIdentity(req);
    const enabled = req.body?.enabled;
    if (!isUuid(sender.connectionId) || typeof enabled !== 'boolean') {
      return sendSecurityError(res, 400, '兜底设置格式无效');
    }
    service.setFallback(req.params.id, sender, enabled);
    return res.status(204).end();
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
