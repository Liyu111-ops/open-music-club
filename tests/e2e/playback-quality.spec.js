const { test, expect } = require('./business-test');
const { mockWorkspace, showQueue } = require('./workspace-fixture');
const { wave } = require('./fixtures');

test('展开播放器切换音质保留进度，刷新后按偏好播放网易云歌曲', async ({ page }) => {
  await mockWorkspace(page);
  const requests = [];
  await page.route('**/api/netease/song/url/v1?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const level = params.get('level');
    requests.push([params.get('id'), level]);
    return route.fulfill({
      json: { code: 200, data: [{ url: `https://e2e.music.126.net/quality-${level}.wav`, level }] },
    });
  });
  const audioBody = wave();
  await page.route('https://e2e.music.126.net/quality-*.wav', (route) => {
    const range = route
      .request()
      .headers()
      .range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2]
      ? Math.min(Number(range[2]), audioBody.length - 1)
      : audioBody.length - 1;
    return route.fulfill({
      status: range ? 206 : 200,
      contentType: 'audio/wav',
      headers: {
        'Accept-Ranges': 'bytes',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${audioBody.length}` } : {}),
      },
      body: audioBody.subarray(start, end + 1),
    });
  });
  const play = async (id) => {
    await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-entry-phase', 'ready');
    await page.mouse.move(700, 800);
    await showQueue(page);
    await page.locator(`[data-player-queue-panel] [data-queue-play="netease:${id}"]`).click();
    await expect.poll(() => page.evaluate(() => window.__migrationAudios[0].paused)).toBe(false);
  };

  await play(2);
  await expect.poll(() => requests.at(-1)).toEqual(['2', 'standard']);
  await page.mouse.move(700, 998);
  await page.locator('[data-player-open]').click();
  await page.locator('[data-expanded-toggle]').click();
  await page.evaluate(() => {
    window.__migrationAudios[0].currentTime = 18;
  });
  const more = page.getByRole('button', { name: '更多选项' });
  await more.click();
  await expect(page.getByRole('button', { name: '一起听', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '音质', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '网易云音质' });
  await expect(dialog.locator('[data-quality-level]')).toHaveCount(8);
  await expect(dialog.getByRole('button', { name: '标准', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await dialog.getByRole('button', { name: '无损', exact: true }).click();
  await expect(dialog.locator('[data-player-current-quality]')).toContainText('无损');
  const mediaState = await page.evaluate(() => {
    const [audio] = window.__migrationAudios;
    return {
      time: audio.currentTime,
      paused: audio.paused,
      count: window.__migrationAudios.length,
    };
  });
  expect(mediaState).toEqual({ time: 18, paused: true, count: 1 });
  await dialog.getByRole('button', { name: '关闭弹窗' }).press('Escape');
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();
  await page.reload();
  await play(4);
  await expect.poll(() => requests.at(-1)).toEqual(['4', 'lossless']);
});
