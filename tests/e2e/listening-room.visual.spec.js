const { test, expect } = require('./business-test');
const { mockWorkspace } = require('./workspace-fixture');

test('一起听菜单定位和创建、加入弹窗在桌面及窄屏上的布局', async ({ page }) => {
  await mockWorkspace(page);
  await page.locator('[data-player-open]').press('Enter');
  const desktop = page.viewportSize();
  const more = page.getByRole('button', { name: '更多选项' });
  const menu = page.locator('[data-expanded-more-menu]');
  const progress = page.locator('[data-expanded-progress]');
  await more.click();
  const desktopMenu = await menu.boundingBox();
  const desktopTrigger = await more.boundingBox();
  const desktopProgress = await progress.boundingBox();
  expect(desktopMenu.x).toBeGreaterThan(desktopTrigger.x + desktopTrigger.width);
  expect(desktopMenu.x).toBeGreaterThanOrEqual(desktopProgress.x + desktopProgress.width);
  expect(desktopMenu.x + desktopMenu.width).toBeLessThanOrEqual(desktop.width);
  expect(desktopMenu.y + desktopMenu.height / 2).toBeCloseTo(
    desktopTrigger.y + desktopTrigger.height / 2,
    0,
  );

  await more.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await more.click();
  const menuBox = await menu.boundingBox();
  const triggerBox = await more.boundingBox();
  const progressBox = await progress.boundingBox();
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeCloseTo(triggerBox.x + triggerBox.width, 0);
  expect(menuBox.y).toBeGreaterThanOrEqual(0);
  expect(menuBox.y + menuBox.height).toBeLessThan(triggerBox.y);
  expect(menuBox.y + menuBox.height).toBeLessThan(progressBox.y);

  await menu.getByRole('button', { name: '一起听', exact: true }).click();
  await page.setViewportSize(desktop);
  const dialog = page.getByRole('dialog', { name: '一起听' });
  const create = dialog.getByRole('button', { name: '创建房间' });
  const join = dialog.getByRole('button', { name: '加入房间' });
  const field = dialog.getByRole('textbox', { name: '邀请链接' });
  for (const action of [create, join]) {
    await expect(action.getByText(/房间$/)).toHaveCSS('text-decoration-line', 'underline');
    await expect(action.locator('[data-ui-icon="right"]')).toHaveCount(1);
    await expect(action).toHaveCSS('border-top-width', '0px');
    await expect(action).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
  expect(await field.evaluate((input) => getComputedStyle(input.form).borderTopWidth)).toBe('0px');

  for (const viewport of [desktop, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        dialog.evaluate((element) => {
          const panel = element.getBoundingClientRect();
          const field = element.querySelector('input').getBoundingClientRect();
          const [create, join] = [...element.querySelectorAll('form [data-modal-action]')].map(
            (button) => button.getBoundingClientRect(),
          );
          const padding = Number.parseFloat(getComputedStyle(element).paddingBottom);
          const gap = join.top - field.bottom;
          return {
            withinViewport: panel.left >= 0 && panel.right <= window.innerWidth,
            sameRow: Math.abs(create.top - join.top) < 1 && create.right < join.left,
            atRight: Math.abs(join.right - field.right) < 1,
            atBottom: Math.abs(panel.bottom - join.bottom - padding - element.clientTop) < 1,
            compactGap: gap > 0 && gap <= 16,
          };
        }),
      )
      .toEqual({
        withinViewport: true,
        sameRow: true,
        atRight: true,
        atBottom: true,
        compactGap: true,
      });
  }
});
