const { test, expect } = require('./business-test');
const { mockWorkspace } = require('./workspace-fixture');
const { wave } = require('./fixtures');

const nav = (page, name) => page.locator(`[data-nav="${name}"]`);
const focused = (page) => page.locator(':focus');
const press = (page, key) => page.keyboard.press(key);

async function prepare(page) {
  const { tracks } = await mockWorkspace(page);
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-entry-phase', 'ready');
  await page.route('**/api/me/likes?**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get('offset'));
    return route.fulfill({
      json: { tracks: tracks.slice(offset, offset + Number(query.get('limit'))) },
    });
  });
  await page.route('**/api/local/music/9/stream', (route) =>
    route.fulfill({ contentType: 'audio/wav', body: wave() }),
  );
}

async function openFavorites(page, mobile = false) {
  for (let index = 0; index < 3; index++) await press(page, 'ArrowRight');
  await expect(nav(page, 'user')).toBeFocused();
  await press(page, 'Enter');
  await expect(page).toHaveURL(/\/user$/);
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-view', 'user');
  await press(page, 'ArrowDown');
  await expect(page.locator('[data-user-tab="playlists"]')).toBeFocused();
  await press(page, mobile ? 'ArrowRight' : 'ArrowDown');
  const favorites = page.locator('[data-user-tab="favorites"]');
  await expect(favorites).toBeFocused();
  await press(page, 'Enter');
  await expect(favorites).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-user-play]')).toHaveCount(8);
  await expect(page.locator('[data-user-play]').first()).toBeEnabled();
}

test('从顶部导航进入档案墙，回车开专辑，逐层退出后给喜爱翻页和播放', async ({ page }) => {
  await prepare(page);
  const wall = page.locator('[data-wave-field]');
  const counter = page.locator('[data-album-counter]');
  const original = await counter.textContent();
  await press(page, 'ArrowRight');
  await expect(nav(page, 'library')).toBeFocused();
  await expect(counter).toHaveText(original);
  await press(page, 'ArrowDown');
  await expect(wall).toBeFocused();
  await press(page, 'ArrowRight');
  await expect(counter).not.toHaveText(original);
  await press(page, 'Enter');
  await expect(page.locator('[data-back-to-archive]')).toBeFocused();
  await page.keyboard.down('Escape');
  await expect(wall).toBeFocused();
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(wall).toBeFocused();
  await press(page, 'Escape');
  await expect(nav(page, 'library')).toBeFocused();

  await press(page, 'ArrowRight');
  await press(page, 'ArrowRight');
  await expect(nav(page, 'footprint')).toBeFocused();
  await press(page, 'Enter');
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-view', 'footprint');
  await press(page, 'ArrowDown');
  await expect(page.locator('[data-fp-tab="timeline"]')).toBeFocused();
  await press(page, 'Escape');
  await expect(nav(page, 'library')).toBeFocused();
  await expect(page.locator('[data-album-archive]')).toHaveAttribute('data-view', 'archive');

  await openFavorites(page);
  await press(page, 'ArrowRight');
  const play = page.locator('[data-user-play]');
  await expect(focused(page)).toHaveAttribute('data-user-play', /^(local|netease):/);
  const firstIndex = await play.evaluateAll((items) => items.indexOf(document.activeElement));
  for (let index = firstIndex; index < 7; index++) {
    await press(page, 'ArrowDown');
    await expect(play.nth(index + 1)).toBeFocused();
  }
  await press(page, 'ArrowRight');
  await expect(page.locator('[data-user-enqueue="netease:8"]')).toBeFocused();
  await press(page, 'ArrowLeft');
  await expect(play.nth(7)).toBeFocused();
  await press(page, 'ArrowDown');
  await expect(page.getByRole('button', { name: '下一页' })).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('navigation', { name: '个人音乐翻页' })).toContainText('第 2 页');
  await expect(page.locator('[data-user-play="local:9"]')).toBeFocused();
  await press(page, 'Enter');
  await expect
    .poll(() => page.evaluate(() => window.__migrationAudios[0].src))
    .toContain('/api/local/music/9/stream');
});

test('窄屏在喜爱列表移焦时滚动歌曲区域，外层页面保持原布局', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await prepare(page);
  await press(page, 'ArrowRight');
  await openFavorites(page, true);
  const workspace = page.locator('[data-album-archive]');
  const before = await workspace.evaluate((element) => element.scrollTop);
  await press(page, 'ArrowDown');
  await expect(focused(page)).toHaveAttribute('data-user-play', /^(local|netease):/);
  const list = page.locator('[data-user-track-list]');
  const play = list.locator('[data-user-play]');
  const index = await play.evaluateAll((items) => items.indexOf(document.activeElement));
  for (let row = index; row < 7; row++) await press(page, 'ArrowDown');
  await expect(play.last()).toBeFocused();
  await expect(play.last()).toBeInViewport({ ratio: 1 });
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await workspace.evaluate((element) => element.scrollTop)).toBe(before);
  await press(page, 'Escape');
  await expect(page).toHaveURL(/\/library$/);
  await expect(nav(page, 'library')).toBeFocused();
});

test('方向键在设置弹窗内移动，输入框保留光标操作，队列与播放器各自消耗一次 Esc', async ({
  page,
}) => {
  await prepare(page);
  for (let index = 0; index < 5; index++) await press(page, 'ArrowRight');
  await expect(nav(page, 'settings')).toBeFocused();
  await press(page, 'Enter');
  const settings = page.locator('[data-settings-dialog]');
  await expect(settings).toBeVisible();
  const previous = await focused(page).evaluateHandle((element) => element);
  await press(page, 'ArrowDown');
  await expect(settings.locator(':focus')).toHaveCount(1);
  expect(await focused(page).evaluate((element, before) => element === before, previous)).toBe(
    false,
  );
  await press(page, 'Escape');
  await expect(settings).toBeHidden();
  await expect(nav(page, 'settings')).toBeFocused();
  for (let index = 0; index < 3; index++) await press(page, 'ArrowLeft');
  await expect(nav(page, 'search')).toBeFocused();
  await press(page, 'Enter');
  const input = page.getByRole('searchbox', { name: '搜索音乐' });
  await expect(input).toBeFocused();
  await page.keyboard.type('abc');
  await press(page, 'ArrowLeft');
  await expect(input).toBeFocused();
  expect(await input.evaluate((element) => element.selectionStart)).toBe(2);
  await press(page, 'Escape');
  await expect(nav(page, 'search')).toBeFocused();

  await page.locator('[data-player-open]').focus();
  await press(page, 'Enter');
  const expanded = page.locator('[data-player-expanded]');
  await expect(page.locator('[data-player-close]')).toBeFocused();
  await press(page, 'ArrowDown');
  await expect(expanded.locator(':focus')).toHaveCount(1);
  await page.locator('[data-expanded-queue-toggle]').focus();
  await press(page, 'Enter');
  const queue = page.locator('[data-player-queue-panel]');
  await expect(queue.locator('[data-queue-close]')).toBeFocused();
  await press(page, 'ArrowDown');
  await expect(queue.locator(':focus')).toHaveCount(1);
  await press(page, 'Escape');
  await expect(queue).toBeHidden();
  await expect(page.locator('[data-expanded-queue-toggle]')).toBeFocused();
  await press(page, 'Escape');
  await expect(expanded).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('[data-player-open]')).toBeFocused();
});
