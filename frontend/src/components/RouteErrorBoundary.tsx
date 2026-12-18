'use client';

import React from 'react';
import Link from 'next/link';
import { decodeSorobanError, type DecodedSorobanError } from '@/lib/soroban-error-decoder';

export type RouteErrorScope = 'application' | 'project' | 'dispute';

export interface RouteErrorFallbackProps {
  error: (Error & { digest?: string }) | unknown;
  reset: () => void;
  scope?: RouteErrorScope;
  title?: string;
}

const SCOPE_COPY: Record<RouteErrorScope, { eyebrow: string; heading: string; backHref: string; backLabel: string }> = {
  application: {
    eyebrow: 'Application error',
    heading: 'This page hit an unexpected error',
    backHref: '/projects',
    backLabel: 'Back to Dashboard',
  },
  project: {
    eyebrow: 'Project view',
    heading: 'This project could not be displayed',
    backHref: '/projects',
    backLabel: 'Back to Dashboard',
  },
  dispute: {
    eyebrow: 'Dispute view',
    heading: 'This dispute could not be displayed',
    backHref: '/projects',
    backLabel: 'Back to Dashboard',
  },
};

function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name || 'Unknown error';
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'Unknown error';
  }
}

function safeDecode(error: unknown): DecodedSorobanError | null {
  try {
    return decodeSorobanError(toMessage(error));
  } catch {
    return null;
  }
}

/**
 * Accessible recovery surface rendered by App Router `error.tsx` segments.
 * It never touches `walletStore`, so the wallet session survives the crash and
 * only the failing segment is replaced.
 */
export function RouteErrorFallback({ error, reset, scope = 'application', title }: RouteErrorFallbackProps) {
  const copy = SCOPE_COPY[scope];
  const decoded = safeDecode(error);
  const digest = error && typeof error === 'object' && 'digest' in error
    ? (error as { digest?: string }).digest
    : undefined;
  const details = decoded?.message ?? toMessage(error);
  const fix = decoded?.suggestedFix;

  return (
    <main
      id="main-content"
      tabIndex={-1}
      role="alert"
      aria-live="assertive"
      data-testid="route-error-fallback"
      data-scope={scope}
      className="min-h-[70vh] bg-[#09090b] text-[#f4f4f5] flex flex-col items-center justify-center px-6 py-16 text-center"
    >
      <p className="text-xs font-bold uppercase tracking-widest text-rose-400 mb-3">{copy.eyebrow}</p>
      <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white mb-3">
        {title ?? copy.heading}
      </h1>
      <p data-testid="route-error-message" className="text-sm text-[#d4d4d8] max-w-xl mb-2">
        {details}
      </p>
      {fix && (
        <p data-testid="route-error-fix" className="text-sm text-[#a1a1aa] max-w-xl mb-2">
          {fix}
        </p>
      )}
      {decoded && (
        <p data-testid="route-error-code" className="text-xs font-mono text-[#71717a] mb-6">
          {decoded.name}
        </p>
      )}
      {digest && (
        <p data-testid="route-error-digest" className="text-xs font-mono text-[#71717a] mb-6">
          Reference: {digest}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-center gap-3 mt-4">
        <button
          type="button"
          onClick={reset}
          data-testid="route-error-retry"
          className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          Try Again
        </button>
        <Link
          href={copy.backHref}
          data-testid="route-error-back"
          className="px-5 py-2.5 rounded-xl bg-[#18181b] hover:bg-[#27272a] text-white text-sm font-semibold border border-[#27272a] transition-colors"
        >
          {copy.backLabel}
        </Link>
      </div>
    </main>
  );
}

export interface RouteNotFoundProps {
  scope?: RouteErrorScope;
  resourceLabel?: string;
}

/** Branded 404 surface for non-existent project or dispute routes. */
export function RouteNotFound({ scope = 'application', resourceLabel = 'escrow record' }: RouteNotFoundProps) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-testid="route-not-found"
      className="min-h-[70vh] bg-[#09090b] text-[#f4f4f5] flex flex-col items-center justify-center px-6 py-16 text-center"
    >
      <p className="text-xs font-bold uppercase tracking-widest text-blue-400 mb-3">404</p>
      <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white mb-3">
        {resourceLabel} not found
      </h1>
      <p className="text-sm text-[#a1a1aa] max-w-md mb-8">
        {scope === 'dispute'
          ? 'This dispute does not exist or you do not have access to it.'
          : scope === 'project'
            ? 'This project does not exist or may have been removed.'
            : 'The page you requested could not be found.'}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/projects"
          className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors"
        >
          Back to Dashboard
        </Link>
        <Link
          href="/"
          className="px-5 py-2.5 rounded-xl bg-[#18181b] hover:bg-[#27272a] text-white text-sm font-semibold border border-[#27272a] transition-colors"
        >
          Back to Home
        </Link>
      </div>
    </main>
  );
}
