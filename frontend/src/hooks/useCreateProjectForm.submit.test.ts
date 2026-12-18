import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  online: { value: true },
  removeDraft: vi.fn(),
  queueSubmission: vi.fn(),
  persistDraft: vi.fn(),
  loadDraft: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/hooks/useUnsavedChangesWarning', () => ({
  useUnsavedChangesWarning: () => ({ unsaved: false }),
}));
vi.mock('@/hooks/useOfflineSync', () => ({
  useOfflineSync: () => ({
    isOnline: mocks.online.value,
    persistDraft: mocks.persistDraft,
    loadDraft: mocks.loadDraft,
    removeDraft: mocks.removeDraft,
    queueSubmission: mocks.queueSubmission,
  }),
  OfflineStatusPill: () => null,
}));

import { useCreateProjectForm } from './useCreateProjectForm';
import { useWalletStore } from '@/store/walletStore';
import { SUPPORTED_TOKENS } from '@/config/tokens';

const CLIENT = 'GCLIENTADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const futureDeadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

function validForm() {
  return {
    title: 'Website redesign project',
    description: 'A complete redesign of the marketing website with new branding.',
    category: 'Development' as const,
    custom_category: '',
    budget: 100,
    token: 'USDC' as const,
    token_address: SUPPORTED_TOKENS.USDC.issuerOrContractAddress,
    deadline: futureDeadline,
    visibility: 'Public' as const,
    attachments: [],
    client_address: CLIENT,
    yield_enabled: false,
    estimated_yield: 0,
  };
}

describe('useCreateProjectForm API endpoint resolution', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.online.value = true;
    mocks.removeDraft.mockResolvedValue(undefined);
    mocks.loadDraft.mockResolvedValue(null);
    mocks.persistDraft.mockResolvedValue(undefined);
    mocks.queueSubmission.mockResolvedValue(undefined);
    useWalletStore.setState({ address: CLIENT, token: 'sep10-jwt-token' });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/accounts/')) {
        return new Response(
          JSON.stringify({
            balances: [
              {
                asset_type: 'credit_alphanum4',
                asset_code: 'USDC',
                asset_issuer: SUPPORTED_TOKENS.USDC.issuerOrContractAddress,
                balance: '5000.0000000',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ project: { id: 'proj-1' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    cleanup();
  });

  it('posts to the trailing-slash-stripped NEXT_PUBLIC_API_URL with auth credentials', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz/');
    const { result } = renderHook(() => useCreateProjectForm());

    act(() => {
      result.current.setFormData(validForm());
    });

    await act(async () => {
      await result.current.handleSubmit();
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(postCall).toBeTruthy();
    const [url, init] = postCall!;
    expect(url).toBe('https://api.trustpay.xyz/api/projects');
    expect(String(url)).not.toContain('//api/projects');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sep10-jwt-token');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/projects/proj-1/milestones/create'));
  });

  it('queues the offline submission against the configured API base URL', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.trustpay.xyz/');
    mocks.online.value = false;
    const { result } = renderHook(() => useCreateProjectForm());

    act(() => {
      result.current.setFormData(validForm());
    });

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(mocks.queueSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.trustpay.xyz/api/projects',
        method: 'POST',
      }),
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('falls back to the local backend when NEXT_PUBLIC_API_URL is unset', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', '');
    const { result } = renderHook(() => useCreateProjectForm());

    act(() => {
      result.current.setFormData(validForm());
    });

    await act(async () => {
      await result.current.handleSubmit();
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(postCall?.[0]).toBe('http://localhost:3001/api/projects');
  });
});
