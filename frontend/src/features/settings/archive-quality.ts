const KEY = 'omc:archive-low-quality';

export function readLowArchiveQuality() {
  try {
    return window.localStorage.getItem(KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveLowArchiveQuality(enabled: boolean) {
  try {
    window.localStorage.setItem(KEY, String(enabled));
  } catch {
    /* 存储不可用时仍在当前会话生效。 */
  }
}
