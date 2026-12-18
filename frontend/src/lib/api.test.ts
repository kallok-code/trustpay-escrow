import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiDelete, apiGet, apiPatch, apiPost, getApiBaseUrl, buildApiUrl } from './api';
import { useWalletStore } from '@/store/walletStore';

describe('api JSON helpers', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useWalletStore.setState({ address: 'GCLIENTADDRESS', token: 'jwt-123' });
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, items: [1, 2] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('re-exports the canonical base URL helpers', () => {
    expect(getApiBaseUrl({} as NodeJS.ProcessEnv)).toBe('http://localhost:3001');
    expect(buildApiUrl('/api/projects', { NEXT_PUBLIC_API_URL: 'https://api.trustpay.xyz/' } as NodeJS.ProcessEnv))
      .toBe('https://api.trustpay.xyz/api/projects');
  });

  it('apiGet resolves the path against NEXT_PUBLIC_API_URL without double slashes', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz/');
    const data = await apiGet<{ ok: boolean }>('/api/projects');
    expect(data).toEqual({ ok: true, items: [1, 2] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.trustpay.xyz/api/projects');
    expect(init.credentials).toBe('include');
    expect(init.headers.Authorization).toBe('Bearer jwt-123');
  });

  it('apiPost posts JSON with content-type and parses the response', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz');
    const data = await apiPost<{ ok: boolean }>('/api/projects', { title: 'x' });
    expect(data.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.trustpay.xyz/api/projects');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ title: 'x' }));
    expect(init.headers['Content-Type']).toBe('application/json');
  });

  it('apiPatch and apiDelete use their verb and include credentials', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz');
    await apiPatch('/api/projects/1', { budget: 2 });
    await apiDelete('/api/projects/1');
    expect(fetchMock.mock.calls[0][1].method).toBe('PATCH');
    expect(fetchMock.mock.calls[1][1].method).toBe('DELETE');
    expect(fetchMock.mock.calls[0][1].credentials).toBe('include');
    expect(fetchMock.mock.calls[1][1].credentials).toBe('include');
  });

  it('throws the backend error message with status on non-ok responses', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz');
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Validation failed', details: { title: 'too short' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(apiPost('/api/projects', {})).rejects.toMatchObject({
      message: 'Validation failed',
      status: 400,
    });
  });

  it('passes absolute URLs through untouched', async () => {
    await apiGet('https://other.example/api/x');
    expect(fetchMock.mock.calls[0][0]).toBe('https://other.example/api/x');
  });
});
