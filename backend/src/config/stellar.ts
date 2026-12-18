import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { env } from './env.js';
import { logger } from '../shared/utils/logger.js';

let serverKeypair: Keypair;

if (env.stellarServerSecret && StrKey.isValidEd25519SecretSeed(env.stellarServerSecret)) {
  serverKeypair = Keypair.fromSecret(env.stellarServerSecret);
  logger.info(`Loaded server Stellar signing keypair: ${serverKeypair.publicKey()}`);
} else if (env.nodeEnv === 'production') {
  // Fail fast: never boot production with a fallback/ephemeral signing key.
  throw new Error('STELLAR_SERVER_SECRET must be set to a valid Ed25519 secret seed in production');
} else {
  if (env.stellarServerSecret) {
    logger.warn('Invalid STELLAR_SERVER_SECRET, generating an ephemeral keypair for this process');
  }
  // #474: no hardcoded secret seed — a fresh ephemeral keypair per boot in development/test only.
  serverKeypair = Keypair.random();
  logger.warn(
    `Initialized ephemeral server Stellar signing keypair for ${env.nodeEnv}: ${serverKeypair.publicKey()}`
  );
}

export { serverKeypair };
