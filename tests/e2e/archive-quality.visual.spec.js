const { test, expect } = require('@playwright/test');
const { mockWorkspace } = require('./workspace-fixture');
const { graphicsProfile } = require('./graphics-profile');

test('三维档案墙使用原始画质开场，拖动切到流畅画质并在刷新后记住选择', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // 使用真实模型、渲染参数和 WebGL，只按需绘图以节省软件渲染时间。
  await page.route('**/assets/scene-*.js*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('acceptance-original')) return route.continue();
    url.searchParams.set('acceptance-original', '1');
    return route.fulfill({
      contentType: 'application/javascript',
      body: graphicsProfile(url.href, { nativeQuality: true }),
    });
  });
  await mockWorkspace(page);

  const wall = page.locator('[data-three-scene]');
  const canvas = wall.locator('canvas');
  const currentQuality = () => wall.evaluate((node) => JSON.parse(node.dataset.renderQuality));
  const currentFrames = async () => Number(await wall.getAttribute('data-acceptance-frames'));
  const toggle = page.getByRole('switch', { name: '降低三维档案墙画质' });
  const motion = page.getByRole('switch', { name: '播放动效', exact: true });
  const openSettings = () => page.locator('[data-nav="settings"]').click();
  const closeSettings = () => page.getByRole('button', { name: '关闭设置', exact: true }).click();

  await expect.poll(currentFrames, { timeout: 60000 }).toBeGreaterThan(0);
  const originalCanvas = await canvas.elementHandle();
  const original = await currentQuality();
  expect(original).toMatchObject({
    aoSamples: 32,
    depthOfField: 100,
    shadows: 2048,
    transmission: 1,
    superPerformance: false,
  });
  await openSettings();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(toggle).toHaveClass('squish-switch');
  const track = toggle.locator('.squish-switch__track');
  const motionTrack = motion.locator('.squish-switch__track');
  for (const control of [track, motionTrack]) {
    await expect(control).toHaveCSS('width', '64px');
    await expect(control).toHaveCSS('height', '32px');
  }

  const previousFrames = await currentFrames();
  const { x, y, width, height } = await track.boundingBox();
  await page.mouse.move(x + width / 4, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + (width * 3) / 4, y + height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(motion).toHaveAttribute('aria-checked', 'true');
  await expect(track).toHaveCSS(
    'background-color',
    await motionTrack.evaluate((track) => getComputedStyle(track).backgroundColor),
  );
  await expect.poll(currentFrames).toBeGreaterThan(previousFrames);
  const lowered = await currentQuality();
  expect(lowered).toMatchObject({
    aoSamples: 0,
    depthOfField: 0,
    shadows: 1024,
    transmission: 0.5,
    superPerformance: false,
  });
  expect(lowered.width).toBeLessThan(original.width);
  await expect(canvas).toHaveJSProperty('width', lowered.width);
  expect(await canvas.evaluate((node, original) => node === original, originalCanvas)).toBe(true);

  await closeSettings();
  await expect(toggle).toBeHidden();
  const selection = await wall.getAttribute('data-acceptance-selection');
  await page.locator('[data-wave-field]').focus();
  await page.keyboard.press('ArrowDown');
  await expect(wall).not.toHaveAttribute('data-acceptance-selection', selection);

  await page.reload();
  await expect.poll(currentFrames, { timeout: 60000 }).toBeGreaterThan(0);
  expect(await currentQuality()).toEqual(lowered);
  await openSettings();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(currentQuality).toEqual(original);
  await expect(canvas).toHaveJSProperty('width', original.width);
  expect(errors).toEqual([]);
});
