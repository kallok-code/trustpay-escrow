import { describe, it, expect, vi, afterEach } from 'vitest';

describe('next.config compiler.removeConsole', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('strips console output in production but keeps error and warn', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    const config = (await import('../../next.config')).default;
    expect(config.compiler?.removeConsole).toEqual({ exclude: ['error', 'warn'] });
  });

  it('leaves console output untouched in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.resetModules();
    const config = (await import('../../next.config')).default;
    expect(config.compiler?.removeConsole).toBe(false);
  });
});

import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
} from '../../next.config';

function headerMap(env: Record<string, string | undefined>) {
  return Object.fromEntries(buildSecurityHeaders(env).map((h) => [h.key, h.value]));
}

describe('next.config security headers', () => {
  it('exposes the required hardening headers for every route', async () => {
    vi.resetModules();
    const config = (await import('../../next.config')).default;
    const rules = await config.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe('/:path*');
    const keys = rules[0].headers.map((h) => h.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'Content-Security-Policy',
        'X-Content-Type-Options',
        'Referrer-Policy',
        'X-Frame-Options',
        'Permissions-Policy',
      ]),
    );
  });

  it('sets nosniff, strict referrer policy, frame denial and a permissions policy', () => {
    const headers = headerMap({});
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Permissions-Policy']).toContain('camera=()');
    expect(headers['Permissions-Policy']).toContain('microphone=()');
  });

  it('allows Stellar Horizon, Soroban RPC and the configured API origin in connect-src', () => {
    const csp = buildContentSecurityPolicy({
      NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz/',
      NEXT_PUBLIC_SOROBAN_RPC_URL: 'https://rpc.trustpay.xyz',
      NEXT_PUBLIC_HORIZON_URL: 'https://horizon.stellar.org',
    });
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    const connect = csp.split('; ').find((d) => d.startsWith('connect-src '))!;
    expect(connect).toContain('https://api.trustpay.xyz');
    expect(connect).toContain('wss://api.trustpay.xyz');
    expect(connect).toContain('https://rpc.trustpay.xyz');
    expect(connect).toContain('https://horizon.stellar.org');
    expect(connect).toContain('https://*.stellar.org');
    expect(connect).toContain('wss://*.stellar.org');
  });

  it('falls back to local API and testnet Stellar origins when env is unset', () => {
    const csp = buildContentSecurityPolicy({});
    expect(csp).toContain('http://localhost:3001');
    expect(csp).toContain('https://soroban-testnet.stellar.org');
    expect(csp).toContain('https://horizon-testnet.stellar.org');
  });

  it('never allows framing or plugins', () => {
    const csp = buildContentSecurityPolicy({ NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz' });
    expect(csp).not.toContain('frame-src https');
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
  });
});
