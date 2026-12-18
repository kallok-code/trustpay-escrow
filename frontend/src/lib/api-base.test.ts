import { describe, it, expect } from 'vitest';
import {
  DEFAULT_API_BASE_URL,
  buildApiUrl,
  getApiBaseUrl,
  stripTrailingSlashes,
} from './api-base';

describe('getApiBaseUrl', () => {
  it('falls back to the local backend when NEXT_PUBLIC_API_URL is unset', () => {
    expect(getApiBaseUrl({} as NodeJS.ProcessEnv)).toBe('http://localhost:3001');
    expect(DEFAULT_API_BASE_URL).toBe('http://localhost:3001');
  });

  it('strips trailing slashes from the configured URL', () => {
    expect(getApiBaseUrl({ NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz/' } as NodeJS.ProcessEnv))
      .toBe('https://api.trustpay.xyz');
    expect(getApiBaseUrl({ NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz///' } as NodeJS.ProcessEnv))
      .toBe('https://api.trustpay.xyz');
  });

  it('trims whitespace and ignores blank values', () => {
    expect(getApiBaseUrl({ NEXT_PUBLIC_API_URL: '  https://api.trustpay.xyz/  ' } as NodeJS.ProcessEnv))
      .toBe('https://api.trustpay.xyz');
    expect(getApiBaseUrl({ NEXT_PUBLIC_API_URL: '   ' } as NodeJS.ProcessEnv))
      .toBe('http://localhost:3001');
  });

  it('buildApiUrl joins paths without double slashes', () => {
    const env = { NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz/' } as NodeJS.ProcessEnv;
    expect(buildApiUrl('/api/projects', env)).toBe('https://api.trustpay.xyz/api/projects');
    expect(buildApiUrl('api/projects', env)).toBe('https://api.trustpay.xyz/api/projects');
    expect(buildApiUrl('/api/projects', {} as NodeJS.ProcessEnv)).toBe('http://localhost:3001/api/projects');
  });

  it('stripTrailingSlashes leaves plain origins untouched', () => {
    expect(stripTrailingSlashes('https://api.trustpay.xyz')).toBe('https://api.trustpay.xyz');
  });
});
