/**
 * Delay (ms) before revoking a transient `blob:` URL used to trigger a file download.
 * Revoking synchronously can abort the download in some browsers (#439).
 */
export const OBJECT_URL_REVOKE_DELAY_MS = 1000;

/**
 * Revokes a temporary object URL after the browser has had time to start reading it.
 * Safe to call in non-browser environments (no-op when URL.revokeObjectURL is absent).
 */
export function revokeObjectUrlLater(url: string, delayMs: number = OBJECT_URL_REVOKE_DELAY_MS): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* already revoked */
    }
  }, delayMs);
}
