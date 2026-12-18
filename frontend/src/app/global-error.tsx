'use client';

import { RouteErrorFallback } from '@/components/RouteErrorBoundary';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="bg-[#09090b] text-[#f4f4f5] antialiased">
        <RouteErrorFallback
          error={error}
          reset={reset}
          scope="application"
          title="TrustPay Escrow failed to load"
        />
      </body>
    </html>
  );
}
