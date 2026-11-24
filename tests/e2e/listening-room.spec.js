const { test, expect, installBusinessScene } = require('./business-test');
const { useIsolatedBusinessServer } = require('./isolated-server');
const { AVATAR, AVATAR_OTHER, CLOUD, wave } = require('./fixtures');
const { generateSync } = require('otplib');

const port = 4344;
const origin = `http://127.0.0.1:${port}`;
useIsolatedBusinessServer(test, port);

async function csrf(api) {
  const response = await api.get('/api/security/csrf-token');
  expect(response.ok()).toBe(true);
  return { Origin: origin, 'X-CSRF-Token': (await response.json()).csrfToken };
}

async function login(api, account) {
  const response = await api.post('/api/auth/login', { headers: await csrf(api), data: account });
  expect(response.status()).toBe(200);
  return response.json();
}

async function secondFactorFixture(api, account) {
  await login(api, account);
  const setup = await api.post('/api/auth/2fa/setup', {
    headers: await csrf(api),
    data: { password: account.password },
  });
  expect(setup.ok()).toBe(true);
  const { secret } = await setup.json();
  const confirmed = await api.post('/api/auth/2fa/confirm', {
    headers: await csrf(api),
    data: { code: generateSync({ secret }) },
  });
  expect(confirmed.ok()).toBe(true);
  const { recoveryCodes } = await confirmed.json();
  const logout = await api.post('/api/auth/logout', { headers: await csrf(api) });
  expect(logout.ok()).toBe(true);
  return recoveryCodes[0];
}

async function installAudioProbe(context) {
  await context.addInitScript(() => {
    const Audio = window.Audio;
    window.__roomAudio = [];
    window.Audio = new Proxy(Audio, {
      construct(target, args) {
        const audio = Reflect.construct(target, args);
        window.__roomAudio.push(audio);
        return audio;
      },
    });
  });
  await context.route('https://*.music.126.net/**', (route) => {
    if (route.request().url().endsWith('/audio.wav'))
      return route.fulfill({
        contentType: 'audio/wav',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: wave(),
      });
    return route.fulfill({ status: 404 });
  });
}

async function mouseAtPlayer(page) {
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-entry-phase', 'ready');
  const { width, height } = page.viewportSize();
  await page.mouse.move(width / 2, height - 2);
}

const roomDialog = (page) => page.getByRole('dialog', { name: '一起听' });
const audioState = (page) =>
  page.evaluate(() => {
    const audio = window.__roomAudio[0];
    return {
      count: window.__roomAudio.length,
      paused: audio?.paused,
      time: audio?.currentTime ?? 0,
      src: audio?.getAttribute('src') ?? '',
    };
  });

const rtcSignal = (page, type) =>
  page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === 'POST' &&
      response.url().endsWith('/signals') &&
      request.postDataJSON()?.type === type
    );
  });

test('两位成员通过邀请交换 WebRTC 信令，刷新后用 SSE 跟播并保留个人队列', async ({
  context,
  page,
  browser,
}) => {
  const guestContext = await browser.newContext({ baseURL: origin, reducedMotion: 'reduce' });
  await installBusinessScene(guestContext);
  await Promise.all([installAudioProbe(context), installAudioProbe(guestContext)]);
  try {
    await login(context.request, AVATAR);
    const upload = await context.request.post('/api/local/music', {
      headers: await csrf(context.request),
      multipart: {
        file: { name: 'room-host.wav', mimeType: 'audio/wav', buffer: wave() },
        title: '房间验收上传音乐',
      },
    });
    expect(upload.status()).toBe(201);
    const { track } = await upload.json();
    const originalQueue = [
      { source: 'local', sourceId: String(track.sourceId) },
      { source: 'netease', sourceId: String(CLOUD.id) },
    ];
    const queue = await context.request.put('/api/me/queue', {
      headers: await csrf(context.request),
      data: { tracks: originalQueue },
    });
    expect(queue.ok()).toBe(true);
    await page.goto('/library');
    await mouseAtPlayer(page);
    await page.locator('[data-player-queue-toggle]').click();
    await page.locator('[data-player-queue-panel] [data-queue-play]').first().click();
    await expect.poll(async () => (await audioState(page)).paused).toBe(false);
    await page.locator('[data-player-listening-room]').click();
    await roomDialog(page).getByRole('button', { name: '创建房间' }).click();
    const link = roomDialog(page).getByRole('textbox', { name: '邀请链接' });
    await expect(link).toHaveValue(/\/listen-together#room=.+&token=.+/);
    const invitation = await link.inputValue();
    const recoveryCode = await secondFactorFixture(guestContext.request, AVATAR_OTHER);
    const guest = await guestContext.newPage();
    const invitationLogin = /\/login\?next=%2Flisten-together#room=.+&token=.+/;
    await guest.goto(invitation);
    await expect(guest).toHaveURL(invitationLogin);
    expect((await login(guestContext.request, AVATAR_OTHER)).requiresTwoFactor).toBe(true);
    await guest.reload();
    await expect(guest).toHaveURL(invitationLogin);
    const verified = await guestContext.request.post('/api/auth/2fa/recovery', {
      headers: await csrf(guestContext.request),
      data: { code: recoveryCode },
    });
    expect(verified.ok()).toBe(true);
    await guest.reload();
    const offer = rtcSignal(page, 'offer');
    const answer = rtcSignal(guest, 'answer');
    await roomDialog(guest).getByRole('button', { name: '加入并开始听歌' }).click();
    const signals = await Promise.all([offer, answer]);
    expect(signals.map((response) => response.status())).toEqual([204, 204]);
    // 实际 ICE 成败受验收机网络影响；此处验证原生信令与可播放的最终连接。
    await expect(roomDialog(guest).locator('[data-listening-room-status]')).toHaveAttribute(
      'data-listening-room-status',
      /^(direct|fallback)$/,
    );
    await expect.poll(async () => (await audioState(guest)).paused).toBe(false);
    expect((await audioState(guest)).count).toBe(1);
    await expect
      .poll(async () => Math.abs((await audioState(page)).time - (await audioState(guest)).time))
      .toBeLessThan(1.2);
    await roomDialog(page).getByRole('button', { name: '关闭弹窗' }).click();
    await mouseAtPlayer(page);
    await page.locator('[data-player-toggle]').click();
    await expect.poll(async () => (await audioState(guest)).paused).toBe(true);
    await guestContext.addInitScript(() => {
      Object.defineProperty(window, 'RTCPeerConnection', { value: undefined });
    });
    await guest.reload();
    await mouseAtPlayer(guest);
    await guest.locator('[data-player-listening-room]').click();
    await expect(roomDialog(guest).locator('[data-listening-room-status]')).toHaveAttribute(
      'data-listening-room-status',
      'fallback',
    );
    await expect.poll(async () => (await audioState(guest)).src).toContain('/api/local/music/');
    await roomDialog(guest).getByRole('button', { name: '关闭弹窗' }).click();
    await mouseAtPlayer(guest);
    await expect(guest.locator('[data-player-toggle]')).toBeDisabled();
    await mouseAtPlayer(page);
    await page.locator('[data-player-next]').click();
    await expect
      .poll(async () => (await audioState(guest)).src)
      .toContain('e2e.music.126.net/audio.wav');
    await expect.poll(async () => (await audioState(guest)).paused).toBe(false);
    await expect
      .poll(async () => {
        const response = await context.request.get('/api/me/recent-played');
        return (await response.json()).tracks?.[0]?.source;
      })
      .toBe('netease');
    expect((await (await guestContext.request.get('/api/me/recent-played')).json()).tracks).toEqual(
      [],
    );
    expect(
      (await (await guestContext.request.get('/api/footprint/timeline')).json()).events,
    ).toEqual([]);
    await page.locator('[data-player-queue-toggle]').click();
    await page.locator('[data-player-queue-panel] [data-queue-clear]').click();
    const personal = (await (await context.request.get('/api/me/queue')).json()).tracks;
    expect(personal.map(({ source, sourceId }) => ({ source, sourceId }))).toEqual(originalQueue);
    await page.locator('[data-player-listening-room]').click();
    await roomDialog(page).getByRole('button', { name: '结束房间' }).click();
    await expect.poll(async () => (await audioState(guest)).paused).toBe(true);
    await expect(guest.getByRole('status').filter({ hasText: /^房间已结束$/ })).toBeVisible();
    await expect(guest.locator('[data-player-toggle]')).toBeEnabled();
  } finally {
    await guestContext.close();
  }
});
