const { test, expect } = require('./business-test');
const { mockWorkspace } = require('./workspace-fixture');

// 视觉组单独验收弹窗过渡与减少动态效果。
test('共享弹窗与遮罩成对进退场，关闭后还原焦点并遵循减少动态效果', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /点击进入/ }).click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    window.__modalMotionEvents = [];
    document.addEventListener('transitionstart', (event) => {
      const dialog = event.target;
      if (!dialog.matches('[data-application-dialog]') || event.propertyName !== 'opacity') return;
      window.__modalMotionEvents.push({
        target: event.pseudoElement || 'dialog',
        phase: dialog.dataset.modalMotion === 'exit' ? 'exit' : 'enter',
        modal: dialog.matches(':modal'),
        inert: dialog.inert,
        keepsContent: dialog.textContent.includes('申请账号'),
      });
    });
  });
  const events = () => page.evaluate(() => window.__modalMotionEvents);
  const entry = page.getByRole('button', { name: '申请账号', exact: true });
  const dialog = page.locator('[data-application-dialog]');

  await entry.click();
  await expect(dialog.getByLabel('联系邮箱')).toBeFocused();
  await expect.poll(events).toEqual(
    expect.arrayContaining(
      ['dialog', '::backdrop'].map((target) => ({
        target,
        phase: 'enter',
        modal: true,
        inert: false,
        keepsContent: true,
      })),
    ),
  );
  await expect(dialog).toHaveCSS('opacity', '1');
  await page.keyboard.press('Escape');
  await expect.poll(events).toEqual(
    expect.arrayContaining(
      ['dialog', '::backdrop'].map((target) => ({
        target,
        phase: 'exit',
        modal: true,
        inert: true,
        keepsContent: true,
      })),
    ),
  );
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const animatedEvents = (await events()).length;
  await entry.click();
  await expect(dialog).toHaveCSS('opacity', '1');
  expect(await dialog.evaluate((element) => element.getAnimations().length)).toBe(0);
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  expect(await events()).toHaveLength(animatedEvents);
});

test('设置弹窗完成退场后恢复入口焦点，并能用键盘再次打开', async ({ page }) => {
  await mockWorkspace(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const entry = page.locator('[data-nav="settings"]');
  const dialog = page.locator('[data-settings-dialog]');
  await entry.click();
  await expect(dialog).toHaveCSS('opacity', '1');
  await dialog.locator('[data-settings-category="account"]').click();

  await dialog.evaluate((element) => {
    element.addEventListener('transitionstart', (event) => {
      if (
        event.target === element &&
        event.propertyName === 'opacity' &&
        element.dataset.modalMotion === 'exit'
      )
        window.__settingsModalExited = element.matches(':modal') && element.inert;
    });
  });
  await dialog.getByRole('button', { name: '关闭设置' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__settingsModalExited)).toBe(true);
  await expect(entry).toBeFocused();
  await entry.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-settings-category="appearance"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
});
