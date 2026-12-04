const { test, expect } = require('@playwright/test');
const { mockWorkspace: prepareWorkspace } = require('./workspace-fixture');
const { installBusinessScene } = require('./business-test');
const mockWorkspace = (page) => prepareWorkspace(page, 'user', undefined, false, true);

test('顶部 Dock 键盘焦点复用悬停弹跳并显示实线', async ({ page }) => {
  await installBusinessScene(page.context());
  await prepareWorkspace(page);
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-entry-phase', 'ready');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const nav = (name) => page.locator(`[data-nav="${name}"]`);
  const user = nav('user');
  const icon = user.locator('.ui-icon');
  const animation = (locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return [
        style.animationName,
        style.animationDuration,
        style.animationTimingFunction,
        style.animationIterationCount,
      ];
    });
  const underline = (locator) =>
    locator.evaluate((element) => getComputedStyle(element, '::after').borderBottomStyle);
  await user.hover();
  const hover = await animation(icon);
  expect(hover).toEqual(['ui-icon-bob', '0.42s', 'ease-in-out', '1']);
  await page.mouse.move(0, 0);

  for (const tab of ['library', 'search', 'footprint', 'user']) {
    await page.keyboard.press('ArrowRight');
    await expect(nav(tab)).toBeFocused();
    await expect(nav(tab)).toHaveCSS('outline-style', 'none');
    expect(await underline(nav(tab))).toBe('solid');
    expect(await animation(nav(tab).locator('.ui-icon'))).toEqual(hover);
  }
  await page.keyboard.press('Enter');
  await expect(user).toHaveAttribute('aria-current', 'page');
  await expect(user).toBeFocused();
  expect(await underline(user)).toBe('solid');
  await page.keyboard.press('ArrowRight');
  await expect(nav('settings')).toBeFocused();
  expect(await underline(user)).toBe('solid');
  expect(await animation(nav('settings').locator('.ui-icon'))).toEqual(hover);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await underline(nav('settings'))).toBe('solid');
  await expect(nav('settings').locator('.ui-icon')).toHaveCSS('animation-name', 'none');
});

async function expectFocusTint(page, control, property, sample = control) {
  await page.keyboard.press('Tab');
  await control.blur();
  const color = () =>
    sample.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), property);
  const before = await color();
  await control.focus();
  await expect(control).toBeFocused();
  await expect(control).toHaveCSS('outline-style', 'none');
  await expect.poll(color).not.toBe(before);
}

test('三维墙、歌曲操作、设置开关和音量滑块通过颜色呈现键盘焦点', async ({ page }) => {
  await installBusinessScene(page.context());
  await prepareWorkspace(page);
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-entry-phase', 'ready');
  await expectFocusTint(
    page,
    page.locator('[data-wave-field]'),
    'color',
    page.locator('[data-album-counter]'),
  );
  await page.locator('[data-nav="user"]').click();
  const uploads = page.locator('[data-user-tab="uploads"]');
  await expectFocusTint(page, uploads, 'color', uploads.locator('strong'));
  await uploads.click();
  const play = page.locator('[data-user-play]').first();
  await expect(play).toBeEnabled();
  await expectFocusTint(page, play, 'color');

  await page.locator('[data-nav="settings"]').click();
  const quality = page.getByRole('switch', { name: '降低三维档案墙画质' });
  const thumb = quality.locator('.squish-switch__thumb');
  for (const theme of ['light', 'dark']) {
    await page.locator(`button[data-theme-preference="${theme}"]`).click();
    await expectFocusTint(page, quality, 'background-color', thumb);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-dialog]')).toBeHidden();
  await page.locator('[data-player-open]').press('Enter');
  const expanded = page.locator('[data-player-expanded]');
  const volume = expanded.getByRole('slider', { name: '音量' });
  await expectFocusTint(
    page,
    volume,
    'background-color',
    expanded.locator('.wake-slider__bar').first(),
  );
});

test('登录输入和复选框通过颜色呈现键盘焦点', async ({ page }) => {
  await page.goto('/login');
  await expectFocusTint(page, page.locator('#email'), 'background-color');
  const remember = page.getByRole('checkbox', { name: '保持登录状态' });
  await expectFocusTint(page, remember, 'background-color', remember.locator('..'));
});

test('工坊预览对齐、原版色块及窄屏配色', async ({ page }, info) => {
  await mockWorkspace(page);
  await page.locator('[data-nav="user"]').click();
  await page.locator('[data-user-tab="avatar"]').click();
  const studio = page.locator('[data-avatar-studio]');
  const preview = await studio.locator('.preview-stage').boundingBox();
  const equipped = await studio.locator('.preview-meta').boundingBox();
  const swatches = await studio.locator('.preview-colors').boundingBox();
  expect(Math.abs(preview.y - equipped.y)).toBeLessThanOrEqual(1);
  expect(swatches.y).toBeGreaterThanOrEqual(preview.y + preview.height);
  const chip = studio.locator('.palette-chip').first();
  await expect(chip).toHaveCSS('width', '40px');
  await expect(chip).toHaveCSS('height', '40px');
  expect(await chip.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain(
    'linear-gradient',
  );
  await studio.screenshot({ path: info.outputPath('avatar-layout.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('omc:theme-preference', { detail: 'dark' })),
  );
  await expect(studio).toHaveCSS('background-color', 'rgb(236, 229, 218)');
  expect(await studio.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await studio.screenshot({ path: info.outputPath('avatar-layout-mobile.png') });
});

test('时光轴视觉与动态效果', async ({ page }, info) => {
  await mockWorkspace(page);
  await page.route('**/api/footprint/timeline?**', (route) =>
    route.fulfill({
      json: {
        events: [
          {
            id: 1,
            source: 'local',
            sourceId: '1',
            trackKey: 'local:1',
            title: '视觉验收歌曲',
            artist: '隔离歌手',
            album: '隔离专辑',
            coverUrl: null,
            durationMs: 180000,
            playedAt: new Date().toISOString(),
            note: { id: 1, content: '时光轴视觉样本', updatedAt: new Date().toISOString() },
          },
        ],
        total: 1,
        timezoneOffsetMinutes: 480,
      },
    }),
  );
  await page.locator('[data-nav="footprint"]').click();
  const entry = page.locator('.fp-entry').first();
  await expect(entry).toHaveCSS('animation-name', 'none');
  await page.screenshot({ path: info.outputPath('timeline-layout.png') });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('[data-fp-tab="milestone"]').click();
  await page.locator('[data-fp-tab="timeline"]').click();
  await expect(entry).toHaveCSS('animation-name', 'fp-timeline-rise');
});

test('真实档案模型首帧与键盘选择', async ({ page }) => {
  await mockWorkspace(page);
  // 软件 WebGL 首次加载模型和编译材质比普通 DOM 更新慢，单独等待真实场景就绪。
  await expect
    .poll(
      () =>
        page
          .locator('[data-three-scene]')
          .getAttribute('data-render-quality')
          .then((value) => value && JSON.parse(value).superPerformance),
      { timeout: 60000 },
    )
    .toBe(true);
  await expect(page.locator('[data-three-scene] canvas')).toBeVisible();
  // 独立验证原模型确实绘制和响应选择，不用仅有 canvas DOM 冒充场景已渲染。
  const scene = page.locator('[data-three-scene]');
  await expect
    .poll(async () => Number(await scene.getAttribute('data-acceptance-frames')))
    .toBeGreaterThan(0);
  const selection = await scene.getAttribute('data-acceptance-selection');
  await page.locator('[data-wave-field]').focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => scene.getAttribute('data-acceptance-selection')).not.toBe(selection);
});
