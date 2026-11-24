const { findUserById } = require('../db/users');
const { sessionIsValid } = require('./twoFactor.service');

const HEARTBEAT_MS = 10_000;
const AUTH_TIMEOUT_MS = 5_000;
const MAX_PENDING_EVENTS = 32;

function eventFrame(event, data) {
  if (!event) return ': heartbeat\n\n';
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function createListeningRoomEventStream(req, res) {
  const { app, sessionID, user } = req;
  const queue = [];
  let heartbeat, drainTimeout, unsubscribe, started, flushing, closed;

  function finish(reason, destroy = false) {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(drainTimeout);
    queue.length = 0;
    unsubscribe?.();
    if (res.destroyed || res.writableEnded) return;
    if (destroy) res.destroy();
    else if (reason) res.end(eventFrame('closed', { reason }));
    else res.end();
  }

  function authorized() {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), AUTH_TIMEOUT_MS);
      timeout.unref();
      app.locals.sessionStore.get(sessionID, (error, session) => {
        clearTimeout(timeout);
        if (error || closed || session?.userId !== user.id) return resolve(false);
        const deadline = session.rememberUntil;
        if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= Date.now())) {
          return resolve(false);
        }
        try {
          const current = findUserById(app.locals.database, user.id);
          return resolve(current?.status === 'active' && sessionIsValid({ app, session }, current));
        } catch {
          return resolve(false);
        }
      });
    });
  }

  async function flush() {
    if (!started || closed || flushing || res.writableNeedDrain) return;
    flushing = true;
    try {
      while (queue.length && !closed) {
        if (!(await authorized())) {
          finish('access-revoked');
          return;
        }
        if (closed) return;
        const [event, data] = queue.shift();
        if (!res.write(eventFrame(event, data))) {
          // 慢连接可重连获取最新快照，避免持续积压消息。
          drainTimeout = setTimeout(() => finish(undefined, true), AUTH_TIMEOUT_MS);
          drainTimeout.unref();
          return;
        }
      }
    } catch {
      finish('access-revoked');
    } finally {
      flushing = false;
    }
  }

  function send(event, data) {
    if (closed) return;
    if (queue.length >= MAX_PENDING_EVENTS) {
      finish(undefined, true);
      return;
    }
    queue.push([event, data]);
    void flush();
  }

  return {
    send,
    close: finish,
    start(detach) {
      unsubscribe = detach;
      res.once('close', () => finish());
      res.once('error', () => finish(undefined, true));
      res.on('drain', () => {
        clearTimeout(drainTimeout);
        void flush();
      });
      // 长连接只读 Session Store，结束时避免用旧请求续期。
      req.session = null;
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      started = true;
      heartbeat = setInterval(() => send(), HEARTBEAT_MS);
      heartbeat.unref();
      void flush();
    },
  };
}

module.exports = { createListeningRoomEventStream };
