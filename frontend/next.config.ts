import type { NextConfig } from "next";

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function toWebSocketOrigin(value: string): string {
  return value.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
}

/**
 * Builds the Content-Security-Policy compatible with the origins the dApp
 * actually talks to: the configured backend API, Stellar Horizon, Soroban RPC
 * and wallet-connect relays.
 */
export type EnvRecord = Record<string, string | undefined>;

export function buildContentSecurityPolicy(env: EnvRecord = process.env): string {
  const apiOrigin = stripTrailingSlashes(env.NEXT_PUBLIC_API_URL || "http://localhost:3001");
  const rpcOrigin = stripTrailingSlashes(
    env.NEXT_PUBLIC_SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org",
  );
  const horizonOrigin = stripTrailingSlashes(
    env.NEXT_PUBLIC_HORIZON_URL || "https://horizon-testnet.stellar.org",
  );

  const connectSources = Array.from(
    new Set([
      "'self'",
      apiOrigin,
      toWebSocketOrigin(apiOrigin),
      rpcOrigin,
      horizonOrigin,
      "https://*.stellar.org",
      "wss://*.stellar.org",
      "https://*.walletconnect.com",
      "wss://*.walletconnect.com",
    ]),
  ).join(" ");

  return [
    "default-src 'self'",
    // Next.js hydration relies on inline bootstrap scripts; no eval in production.
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSources}`,
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

/** Security response headers applied to every route of the dApp. */
export function buildSecurityHeaders(env: EnvRecord = process.env) {
  return [
    { key: "Content-Security-Policy", value: buildContentSecurityPolicy(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  ];
}

const nextConfig: NextConfig = {
  compiler: {
    // Strip console.log / console.debug (and info, trace) from production bundles.
    // console.error and console.warn stay for error telemetry. Development is untouched.
    removeConsole:
      process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: buildSecurityHeaders(),
      },
    ];
  },
};

export default nextConfig;
