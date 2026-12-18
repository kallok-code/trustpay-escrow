import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import authRouter from '../modules/auth/auth.routes.js';
import stellarTomlRouter from '../modules/auth/stellarToml.routes.js';
import { serverKeypair } from '../config/stellar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function buildTestApp() {
  const testApp = express();
  testApp.use('/.well-known/stellar.toml', stellarTomlRouter);
  testApp.use('/api/auth', authRouter);
  return testApp;
}

function tomlValue(toml: string, key: string): string | undefined {
  const match = toml.match(new RegExp(`^${key}="(.*)"$`, 'm'));
  return match?.[1];
}

describe('SEP-0001 stellar.toml and Stellar secret hygiene (#474)', () => {
  it('serves a valid stellar.toml with wildcard CORS advertising the active signing key', async () => {
    const res = await request(buildTestApp()).get('/.well-known/stellar.toml');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(tomlValue(res.text, 'SIGNING_KEY')).toBe(serverKeypair.publicKey());
    expect(tomlValue(res.text, 'NETWORK_PASSPHRASE')).toBeTruthy();
    expect(tomlValue(res.text, 'WEB_AUTH_ENDPOINT')).toMatch(/\/api\/auth$/);
  });

  it('SIGNING_KEY matches the server_public_key returned by /api/auth/challenge', async () => {
    const account = Keypair.random().publicKey();
    const [tomlRes, challengeRes] = await Promise.all([
      request(buildTestApp()).get('/.well-known/stellar.toml'),
      request(buildTestApp()).get('/api/auth/challenge').query({ account }),
    ]);
    expect(challengeRes.status).toBe(200);
    expect(challengeRes.body.server_public_key).toBe(tomlValue(tomlRes.text, 'SIGNING_KEY'));
  });

  it('contains no hardcoded Stellar secret seed in config/stellar.ts', () => {
    const source = readFileSync(path.resolve(__dirname, '../config/stellar.ts'), 'utf8');
    expect(source).not.toMatch(/["'`]S[A-Z2-7]{55}["'`]/);
    expect(source).not.toContain('SC24NW7Q');
    expect(source).toContain('Keypair.random()');
  });
});
