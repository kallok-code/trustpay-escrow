import { Router, type Request, type Response } from 'express';
import { env } from '../../config/env.js';
import { serverKeypair } from '../../config/stellar.js';

/** Escapes a value for a TOML basic string. */
function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function homeDomainBase(): string {
  const domain = env.stellarHomeDomain || 'localhost';
  if (/^https?:\/\//i.test(domain)) return domain.replace(/\/+$/, '');
  const scheme = env.nodeEnv === 'production' ? 'https' : 'http';
  return `${scheme}://${domain}`;
}

/**
 * Builds the SEP-0001 `stellar.toml` document advertising the active
 * SEP-0010 signing key and web auth endpoint (#474).
 */
export function buildStellarToml(signingKey: string = serverKeypair.publicKey()): string {
  return [
    'VERSION="2.0.0"',
    `NETWORK_PASSPHRASE=${tomlString(env.stellarNetworkPassphrase)}`,
    `SIGNING_KEY=${tomlString(signingKey)}`,
    `WEB_AUTH_ENDPOINT=${tomlString(`${homeDomainBase()}/api/auth`)}`,
  ].join('\n') + '\n';
}

const router = Router();

router.get('/', (_req: Request, res: Response) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(buildStellarToml());
});

export default router;
