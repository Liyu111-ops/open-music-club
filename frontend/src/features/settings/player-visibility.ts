const KEY = 'omc:player-always-visible';

export function readKeepPlayerVisible() {
  try {
    return window.localStorage.getItem(KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveKeepPlayerVisible(enabled: boolean) {
  try {
    window.localStorage.setItem(KEY, String(enabled));
  } catch {
    /* 存储不可用时仍在当前会话生效。 */
  }
}
