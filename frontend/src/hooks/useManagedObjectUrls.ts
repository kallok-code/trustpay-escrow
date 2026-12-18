import { useCallback, useEffect, useMemo, useRef } from 'react';

export interface ManagedObjectUrls {
  /** Allocates a new object URL and tracks it for deterministic release. */
  create: (blob: Blob) => string;
  /** Revokes a tracked URL at most once; untracked or already-released URLs are ignored. */
  release: (url: string | null | undefined) => void;
  /** Revokes every URL still tracked (idempotent). */
  releaseAll: () => void;
}

/**
 * Deterministic `URL.createObjectURL` lifecycle for React components (#439).
 * Tracks every allocated URL so a component can never double-revoke a URL or leak
 * one across rapid file replacements: call `release(oldUrl)` then `create(newBlob)`.
 * All remaining URLs are revoked on unmount.
 */
export function useManagedObjectUrls(): ManagedObjectUrls {
  const urlsRef = useRef<Set<string>>(new Set());

  const create = useCallback((blob: Blob): string => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    return url;
  }, []);

  const release = useCallback((url: string | null | undefined): void => {
    if (!url) return;
    // Only revoke URLs this hook allocated, and only once.
    if (!urlsRef.current.delete(url)) return;
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  const releaseAll = useCallback((): void => {
    const urls = Array.from(urlsRef.current);
    urlsRef.current.clear();
    if (typeof URL.revokeObjectURL !== 'function') return;
    urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  useEffect(() => releaseAll, [releaseAll]);

  return useMemo(() => ({ create, release, releaseAll }), [create, release, releaseAll]);
}

export default useManagedObjectUrls;
