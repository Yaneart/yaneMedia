const storageKey = 'yanemedia:support-shown';
let supportShown = false;

export function shouldShowSupport() {
  if (supportShown) return false;
  try {
    return localStorage.getItem(storageKey) !== '1';
  } catch {
    return true;
  }
}

export function rememberSupportShown() {
  supportShown = true;
  try {
    localStorage.setItem(storageKey, '1');
  } catch {
    // Keep the in-memory flag when storage is unavailable.
  }
}
