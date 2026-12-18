import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useManagedObjectUrls } from './useManagedObjectUrls';
import { revokeObjectUrlLater, OBJECT_URL_REVOKE_DELAY_MS } from '@/lib/object-url';

describe('useManagedObjectUrls (#439)', () => {
  let created: string[];
  let revoked: string[];
  let createSpy: ReturnType<typeof vi.spyOn>;
  let revokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    created = [];
    revoked = [];
    createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:managed-${created.length + 1}`;
      created.push(url);
      return url;
    });
    revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });
  });

  afterEach(() => {
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  function Harness() {
    const urls = useManagedObjectUrls();
    const [files, setFiles] = useState<Array<{ name: string; url: string }>>([]);
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            // Rapid replacement: release the previous file before allocating the next one.
            if (files[0]) urls.release(files[0].url);
            const url = urls.create(new Blob(['x'], { type: 'image/png' }));
            setFiles([{ name: `file-${created.length}`, url }]);
          }}
        >
          Replace file
        </button>
        <button type="button" onClick={() => urls.release(files[0]?.url)}>
          Remove file
        </button>
        <button type="button" onClick={() => urls.release('blob:foreign')}>
          Release foreign
        </button>
        <span data-testid="urls">{files.map((f) => f.url).join(',')}</span>
      </div>
    );
  }

  it('allocates a URL on mount interaction and revokes it on file removal', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Replace file' }));

    expect(created).toEqual(['blob:managed-1']);
    expect(screen.getByTestId('urls')).toHaveTextContent('blob:managed-1');
    expect(revoked).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(revoked).toEqual(['blob:managed-1']);

    // A second remove of the same URL must not double-revoke it.
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(revoked).toEqual(['blob:managed-1']);
  });

  it('revokes all still-tracked URLs exactly once on unmount', () => {
    const { unmount } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Replace file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace file' }));

    expect(created).toEqual(['blob:managed-1', 'blob:managed-2']);
    expect(revoked).toEqual(['blob:managed-1']); // replaced file released immediately

    unmount();
    expect(revoked.sort()).toEqual(['blob:managed-1', 'blob:managed-2']);
  });

  it('prevents double-revoke and leaks across rapid file replacements', () => {
    const { unmount } = render(<Harness />);
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Replace file' }));
    }

    expect(created).toHaveLength(5);
    // Each replacement released the previous URL exactly once.
    expect(revoked).toEqual(['blob:managed-1', 'blob:managed-2', 'blob:managed-3', 'blob:managed-4']);

    unmount();
    // Every allocated URL is revoked exactly once in total.
    const counts = revoked.reduce<Record<string, number>>((acc, url) => {
      acc[url] = (acc[url] ?? 0) + 1;
      return acc;
    }, {});
    expect(Object.keys(counts).sort()).toEqual(['blob:managed-1', 'blob:managed-2', 'blob:managed-3', 'blob:managed-4', 'blob:managed-5']);
    Object.values(counts).forEach((count) => expect(count).toBe(1));
    expect(revokeSpy).toHaveBeenCalledTimes(5);
  });

  it('never revokes URLs allocated outside the hook', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Release foreign' }));
    expect(revoked).toEqual([]);
    expect(revokeSpy).not.toHaveBeenCalled();
  });

  it('releases only when explicitly asked before unmount', () => {
    const { unmount } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Replace file' }));
    act(() => {
      // no-op act to flush state updates before checking
    });
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([]);
    unmount();
    expect(revoked).toEqual(['blob:managed-1']);
  });
});

describe('revokeObjectUrlLater (#439)', () => {
  it('revokes transient download URLs asynchronously after anchor clicks', () => {
    vi.useFakeTimers();
    const revoke = vi.fn();
    const stub = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);

    revokeObjectUrlLater('blob:download-1');
    expect(revoke).not.toHaveBeenCalled();

    vi.advanceTimersByTime(OBJECT_URL_REVOKE_DELAY_MS - 1);
    expect(revoke).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(revoke).toHaveBeenCalledWith('blob:download-1');
    expect(revoke).toHaveBeenCalledTimes(1);

    stub.mockRestore();
    vi.useRealTimers();
  });
});
