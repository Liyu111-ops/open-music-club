const { test, expect } = require('./business-test');
const { mockWorkspace } = require('./workspace-fixture');

test('个人音乐列表每页 8 首，桌面完整显示，矮屏滚动后可继续翻页', async ({ page }) => {
  await page.setViewportSize({ width: 1467, height: 830 });
  const { tracks } = await mockWorkspace(page);
  const list = { id: 1, name: '紧凑列表验收歌单', trackCount: tracks.length };
  const likesRequests = [];
  await page.route('**/api/me/likes?**', (route) => {
    const { searchParams } = new URL(route.request().url());
    const offset = Number(searchParams.get('offset'));
    const limit = Number(searchParams.get('limit'));
    likesRequests.push({ offset, limit });
    return route.fulfill({ json: { tracks: tracks.slice(offset, offset + limit) } });
  });
  await page.route('**/api/me/playlists?**', (route) =>
    route.fulfill({ json: { playlists: [list] } }),
  );
  await page.route('**/api/me/playlists/1', (route) =>
    route.fulfill({ json: { playlist: list, tracks } }),
  );

  await page.locator('[data-nav="user"]').click();
  const section = (name) => page.locator(`[data-user-tab="${name}"]`).click();
  const songs = page.locator('.user-track-list');
  const rows = songs.locator('.user-track-row');
  const pagination = page.getByRole('navigation', { name: '个人音乐翻页' });
  const prev = pagination.getByRole('button', { name: '上一页' });
  const next = pagination.getByRole('button', { name: '下一页' });

  async function expectFullPage() {
    await expect(rows).toHaveCount(8);
    await expect(rows.first()).toBeInViewport({ ratio: 1 });
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
    await expect(pagination).toBeInViewport({ ratio: 1 });
    expect((await rows.first().boundingBox()).height).toBeGreaterThanOrEqual(56);
    expect(await songs.evaluate((node) => node.scrollHeight)).toBe(
      await songs.evaluate((node) => node.clientHeight),
    );
  }

  await section('favorites');
  await expectFullPage();
  await expect(prev).toBeDisabled();
  await next.click();
  await expect(rows.first()).toContainText('迁移曲目 9');
  await expect(rows.last()).toContainText('迁移曲目 16');
  await next.click();
  await expect(rows.first()).toContainText('迁移曲目 17');
  await expect(rows.last()).toContainText('迁移曲目 24');
  await expectFullPage();
  await expect(next).toBeDisabled();
  expect(likesRequests.slice(-3)).toEqual([
    { offset: 0, limit: 9 },
    { offset: 8, limit: 9 },
    { offset: 16, limit: 9 },
  ]);
  await prev.click();
  await expect(rows.first()).toContainText('迁移曲目 9');
  await expectFullPage();

  await section('uploads');
  await expectFullPage();
  await next.click();
  await expect(rows).toHaveCount(4);
  await expect(next).toBeDisabled();

  await section('playlists');
  await page.locator('[data-user-list="1"]').click();
  await expectFullPage();
  await page.setViewportSize({ width: 390, height: 640 });
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  await expect(rows.last()).not.toBeInViewport();
  await expect(pagination).toBeInViewport({ ratio: 1 });
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  await next.click();
  await expect(pagination).toContainText('第 2 页');
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toContainText('迁移曲目 9');
  expect(await songs.evaluate((node) => node.scrollTop)).toBe(0);
});
