import {
  positiveInteger,
  readPlaybackState,
  readRoom,
  readRoomInvite,
  record,
  type RoomPlayback,
  type RoomSignal,
} from './protocol.ts';

const base = '/api/listening-rooms';

export class ListeningRoomRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function invalidResponse(): never {
  throw new Error('服务器返回的房间数据无效');
}

function waitForToken(token: Promise<string>, signal?: AbortSignal) {
  if (!signal) return token;
  return new Promise<string>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void token.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createListeningRoomClient(
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  let csrf: Promise<string> | undefined;
  const roomPath = (id: string) => `${base}/${encodeURIComponent(id)}`;

  async function request(
    path: string,
    signal?: AbortSignal,
    method = 'GET',
    body?: object,
    retryCsrf = true,
  ): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    const headers = new Headers();
    if (method !== 'GET') {
      if (!csrf) {
        const pending = readCsrf();
        csrf = pending;
        void pending.catch(() => {
          if (csrf === pending) csrf = undefined;
        });
      }
      const token = csrf;
      headers.set('X-CSRF-Token', await waitForToken(token, signal));
      const response = await execute(path, signal, method, body, headers);
      if (response.status === 403 && retryCsrf) {
        if (csrf === token) csrf = undefined;
        return request(path, signal, method, body, false);
      }
      return readResponse(response);
    }
    return readResponse(await execute(path, signal, method, body, headers));
  }

  function execute(
    path: string,
    signal: AbortSignal | undefined,
    method: string,
    body: object | undefined,
    headers: Headers,
  ) {
    signal?.throwIfAborted();
    if (body) headers.set('Content-Type', 'application/json');
    return fetcher(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function readResponse(response: Response): Promise<Record<string, unknown>> {
    if (response.status === 204) return {};
    const data = record(await response.json().catch(() => undefined));
    if (!response.ok)
      throw new ListeningRoomRequestError(
        typeof data?.message === 'string' ? data.message : '一起听请求未能完成',
        response.status,
      );
    return data ?? invalidResponse();
  }

  async function readCsrf(): Promise<string> {
    const body = await request('/api/security/csrf-token', AbortSignal.timeout(5000));
    return typeof body.csrfToken === 'string' && body.csrfToken
      ? body.csrfToken
      : invalidResponse();
  }

  return {
    eventsUrl: (id: string) => `${roomPath(id)}/events`,
    async current(signal?: AbortSignal) {
      const { room } = await request(`${base}/current`, signal);
      return room === null ? null : (readRoom(room) ?? invalidResponse());
    },
    async create(signal?: AbortSignal) {
      const response = await request(base, signal, 'POST');
      const room = readRoom(response.room);
      const invite = readRoomInvite(response.invite);
      if (!room || !invite) return invalidResponse();
      return { room, invite };
    },
    async join(id: string, token: string, signal?: AbortSignal) {
      const { room } = await request(`${roomPath(id)}/join`, signal, 'POST', { token });
      return readRoom(room) ?? invalidResponse();
    },
    async leave(id: string, signal?: AbortSignal) {
      await request(`${roomPath(id)}/members/me`, signal, 'DELETE');
    },
    async rotateInvite(id: string, signal?: AbortSignal) {
      const { invite } = await request(`${roomPath(id)}/invite`, signal, 'POST');
      return readRoomInvite(invite) ?? invalidResponse();
    },
    async clock(id: string, signal?: AbortSignal) {
      const { serverTimeMs } = await request(`${roomPath(id)}/clock`, signal);
      return positiveInteger(serverTimeMs) ? serverTimeMs : invalidResponse();
    },
    async heartbeat(id: string, signal?: AbortSignal) {
      await request(`${roomPath(id)}/heartbeat`, signal, 'POST');
    },
    async signal(
      id: string,
      connectionId: string,
      targetConnectionId: string,
      message: RoomSignal,
      signal?: AbortSignal,
    ) {
      await request(`${roomPath(id)}/signals`, signal, 'POST', {
        ...message,
        connectionId,
        targetConnectionId,
      });
    },
    async publish(id: string, connectionId: string, playback: RoomPlayback, signal?: AbortSignal) {
      const response = await request(`${roomPath(id)}/playback`, signal, 'PUT', {
        ...playback,
        connectionId,
      });
      return readPlaybackState(response) ?? invalidResponse();
    },
    async fallback(id: string, connectionId: string, enabled: boolean, signal?: AbortSignal) {
      await request(`${roomPath(id)}/fallback`, signal, 'PUT', { connectionId, enabled });
    },
  };
}

export type ListeningRoomClient = ReturnType<typeof createListeningRoomClient>;
