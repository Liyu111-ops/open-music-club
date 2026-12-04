const { test, expect } = require('./business-test');
const { useIsolatedBusinessServer } = require('./isolated-server');
const { AVATAR, PASSWORD, wave } = require('./fixtures');

const port = 4346;
const origin = `http://127.0.0.1:${port}`;
useIsolatedBusinessServer(test, port);

async function secureHeaders(api) {
  const token = await api.get('/api/security/csrf-token');
  expect(token.ok()).toBe(true);
  return { Origin: origin, 'X-CSRF-Token': (await token.json()).csrfToken };
}

async function login(api, account) {
  return api.post('/api/auth/login', { headers: await secureHeaders(api), data: account });
}

test('注销确认可取消，永久注销后返回登录且匿名歌曲仍可播放', async ({ page, browser }) => {
  const other = await browser.newContext({ baseURL: origin });
  try {
    const owner = page.request;
    expect((await login(owner, AVATAR)).status()).toBe(200);
    expect((await login(other.request, PASSWORD)).status()).toBe(200);
    const upload = await owner.post('/api/local/music', {
      headers: await secureHeaders(owner),
      multipart: {
        title: '注销后保留的音乐',
        artist: '合成歌手',
        file: { name: 'isolated.wav', mimeType: 'audio/wav', buffer: wave() },
      },
    });
    expect(upload.status()).toBe(201);
    const track = (await upload.json()).track;
    await page.goto('/user');
    await page.locator('[data-nav="settings"]').click();
    await page.getByRole('button', { name: '账号与安全', exact: true }).click();
    const entry = page.getByRole('button', { name: '注销账号', exact: true });
    await entry.click();
    const dialog = page.getByRole('dialog', { name: '永久注销账号' });
    const confirm = dialog.getByRole('button', { name: '确认永久注销' });
    const approval = dialog.getByRole('checkbox', { name: /不可撤回/ });
    await expect(dialog).toContainText('注销后无法恢复');
    await expect(dialog).toContainText(AVATAR.email);
    await expect(dialog).toContainText('已上传的音乐和封面会保留');
    await expect(confirm).toBeDisabled();
    await approval.check();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(entry).toBeFocused();
    expect((await (await owner.get('/api/auth/me')).json()).authenticated).toBe(true);

    await entry.click();
    await expect(approval).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('当前密码').fill(AVATAR.password);
    await approval.check();
    const deletion = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/me/account' &&
        response.request().method() === 'DELETE',
    );
    await confirm.click();
    expect((await deletion).status()).toBe(204);
    await expect(page).toHaveURL(/\/login(?:[?]|$)/);
    await expect(page.locator('[data-login-form]')).toBeVisible();
    expect((await owner.get('/api/protected')).status()).toBe(401);
    expect((await login(owner, AVATAR)).status()).toBe(401);
    const retained = await other.request.get(`/api/local/music/${track.id}`);
    expect(retained.status()).toBe(200);
    expect((await retained.json()).track.uploadedBy).toBeNull();
    const stream = await other.request.get(track.streamUrl, { headers: { Range: 'bytes=0-43' } });
    expect(stream.status()).toBe(206);
    expect((await stream.body()).length).toBe(44);
  } finally {
    await other.close();
  }
});
