import dotenv from 'dotenv';
import { StrKey } from '@stellar/stellar-sdk';

// Load environment variables from .env file
dotenv.config();

export const DEFAULT_DEV_JWT_SECRET = 'trustpay_escrow_jwt_secret_dev_key_stellar_sep10';

interface Config {
  port: number;
  nodeEnv: string;
  supabaseUrl: string;
  supabaseServiceKey: string;
  supabaseRequestTimeoutMs: number;
  databaseUrl: string;
  directUrl: string;
  redisUrl: string;
  redisEnabled: boolean;
  stellarNetworkPassphrase: string;
  stellarServerSecret: string;
  stellarHomeDomain: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  sorobanRpcUrl: string;
  escrowContractId: string;
  blendPoolContractId: string;
  blendCacheTtlSeconds: number;
  blendRpcTimeoutMs: number;
  indexerPollIntervalMs: number;
  indexerEnabled: boolean;
  telegramBotToken: string;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const env: Config = {
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  supabaseUrl: process.env.SUPABASE_URL || 'https://placeholder.supabase.co',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_KEY || 'placeholder_service_key',
  supabaseRequestTimeoutMs: parsePositiveInt(process.env.SUPABASE_REQUEST_TIMEOUT_MS, 15000),
  databaseUrl: process.env.DATABASE_URL || '',
  directUrl: process.env.DIRECT_URL || process.env.DATABASE_URL || '',
  redisUrl: process.env.REDIS_URL || '',
  redisEnabled: process.env.REDIS_ENABLED === 'true' || Boolean(process.env.REDIS_URL),
  stellarNetworkPassphrase: process.env.STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015',
  stellarServerSecret: process.env.STELLAR_SERVER_SECRET || '',
  stellarHomeDomain: process.env.STELLAR_HOME_DOMAIN || 'localhost',
  jwtSecret: process.env.JWT_SECRET || DEFAULT_DEV_JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  sorobanRpcUrl: process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org',
  escrowContractId: process.env.ESCROW_CONTRACT_ID || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  blendPoolContractId: process.env.BLEND_POOL_CONTRACT_ID || '',
  blendCacheTtlSeconds: parseInt(process.env.BLEND_CACHE_TTL_SECONDS || '300', 10),
  blendRpcTimeoutMs: parseInt(process.env.BLEND_RPC_TIMEOUT_MS || '5000', 10),
  indexerPollIntervalMs: parseInt(process.env.INDEXER_POLL_INTERVAL_MS || '5000', 10),
  indexerEnabled: process.env.INDEXER_ENABLED !== 'false',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
};

export function validateEnv(source: NodeJS.ProcessEnv = process.env): void {
  const nodeEnv = source.NODE_ENV || 'development';
  if (nodeEnv !== 'production') {
    for (const key of ['supabaseUrl', 'supabaseServiceKey'] as const) {
      const value = env[key];
      if (!value || (typeof value === 'string' && value.includes('placeholder'))) {
        console.warn(`[WARN] Environment variable for ${key} is using a placeholder or is missing!`);
      }
    }
    return;
  }

  const errors: string[] = [];
  const jwtSecret = source.JWT_SECRET || '';
  if (!jwtSecret || jwtSecret === DEFAULT_DEV_JWT_SECRET || jwtSecret.length < 32) {
    errors.push('JWT_SECRET must be set to a strong non-default secret (>= 32 chars) in production');
  }

  const stellarSecret = source.STELLAR_SERVER_SECRET || '';
  if (!stellarSecret || !StrKey.isValidEd25519SecretSeed(stellarSecret)) {
    errors.push('STELLAR_SERVER_SECRET must be a valid Stellar Ed25519 secret seed in production');
  }

  const supabaseUrl = source.SUPABASE_URL || '';
  const supabaseServiceKey = source.SUPABASE_SERVICE_KEY || '';
  const databaseUrl = source.DATABASE_URL || '';
  if (!supabaseUrl || supabaseUrl.includes('placeholder')) {
    errors.push('SUPABASE_URL must be configured without placeholder values in production');
  }
  if (!supabaseServiceKey || supabaseServiceKey.includes('placeholder')) {
    errors.push('SUPABASE_SERVICE_KEY must be configured without placeholder values in production');
  }
  if (!databaseUrl || databaseUrl.includes('placeholder')) {
    errors.push('DATABASE_URL must be configured without placeholder values in production');
  }

  if (errors.length > 0) {
    throw new Error(`Invalid production environment configuration:\n- ${errors.join('\n- ')}`);
  }
}

validateEnv();
