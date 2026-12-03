const express = require('express');
const bcrypt = require('bcrypt');
const { findUserById } = require('../db/users');
const { deleteAccountData } = require('../db/accountClosure');
const { clearSessionCookie } = require('../middleware/requireLogin');
const { sendSecurityError } = require('../middleware/security');
const { sessionIsValid } = require('../services/twoFactor.service');

function createAccountClosureRouter({ database, factor, listeningRooms, limiter, logger }) {
  const router = express.Router();
  const closeAccount = database.transaction((req, passwordMatches, code) => {
    const user = findUserById(database, req.user.id);
    if (
      user?.status !== 'active' ||
      user.password_hash !== req.user.password_hash ||
      !sessionIsValid(req, user)
    ) {
      return [401, '安全状态已变化，请重新登录'];
    }
    if (!factor.checkUnlocked(user.id)) return [429, '尝试过于频繁，请稍后再试'];
    const enabled = factor.state(user.id)?.enabled;
    if (enabled && !/^\d{6}$/.test(code)) return [400, '请输入六位认证器验证码'];
    if (!passwordMatches || (enabled && !factor.consume(user.id, code))) {
      factor.fail(user.id);
      return [401, '密码或两步验证未通过'];
    }
    deleteAccountData(database, user);
    return null;
  });

  router.get('/account', (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({
      id: req.user.id,
      email: req.user.email,
      requiresTwoFactor: factor.state(req.user.id)?.enabled === 1,
    });
  });

  router.delete('/account', ...(limiter ? [limiter] : []), async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { accountId, password, confirmation, code = '' } = req.body || {};
    if (
      !Number.isSafeInteger(accountId) ||
      confirmation !== true ||
      typeof password !== 'string' ||
      !password ||
      typeof code !== 'string' ||
      code.length > 6
    ) {
      return sendSecurityError(res, 400, '请确认永久注销并输入当前密码');
    }
    if (accountId !== req.user.id) return sendSecurityError(res, 409, '当前登录账号已变化');
    if (!factor.checkUnlocked(req.user.id)) {
      return sendSecurityError(res, 429, '尝试过于频繁，请稍后再试');
    }
    const matches = await bcrypt.compare(password, req.user.password_hash);
    const failure = closeAccount.immediate(req, matches, code);
    if (failure) return sendSecurityError(res, ...failure);

    clearSessionCookie(req, res);
    try {
      listeningRooms.removeUser(req.user.id);
    } catch {
      logger.warn?.({ event: 'account_closed_room_cleanup_failed', requestId: req.requestId });
    }
    return req.session.destroy((error) => {
      // 删除生效后，其他会话均无法通过实时身份检查。
      if (error)
        logger.warn?.({ event: 'account_closed_session_cleanup_failed', requestId: req.requestId });
      res.status(204).end();
    });
  });
  return router;
}

module.exports = { createAccountClosureRouter };
