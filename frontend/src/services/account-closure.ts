export async function readAccountClosure(signal: AbortSignal) {
  const response = await fetch('/api/me/account', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) throw new Error('无法确认当前账号');
  const { id, email, requiresTwoFactor } = await response.json();
  if (
    !Number.isSafeInteger(id) ||
    typeof email !== 'string' ||
    typeof requiresTwoFactor !== 'boolean'
  ) {
    throw new Error('无法确认当前账号');
  }
  return { id: Number(id), email, requiresTwoFactor };
}

export async function closeAccount(
  accountId: number,
  password: string,
  code: string,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const options = { credentials: 'same-origin', cache: 'no-store', signal: deadline } as const;
  let response: Response;
  try {
    const csrf = await fetch('/api/security/csrf-token', options);
    const data = await csrf.json();
    if (!csrf.ok || typeof data?.csrfToken !== 'string' || !data.csrfToken) {
      throw new Error('无法获取安全校验凭证');
    }
    response = await fetch('/api/me/account', {
      ...options,
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrfToken },
      body: JSON.stringify({ accountId, password, code, confirmation: true }),
    });
  } catch {
    throw new Error('未能确认注销结果，请重新登录查看');
  }
  if (response.status === 204) return;
  if (response.status === 400) throw new Error('请确认已填写密码及所需验证码');
  if (response.status === 401) throw new Error('密码或验证码有误，或登录已失效');
  if (response.status === 403) throw new Error('安全校验失败，请刷新后重试');
  if (response.status === 409) throw new Error('当前登录账号已变化，请关闭弹窗后重新确认');
  if (response.status === 429) throw new Error('尝试过于频繁，请稍后再试');
  throw new Error('未能确认注销结果，请重新登录查看');
}
