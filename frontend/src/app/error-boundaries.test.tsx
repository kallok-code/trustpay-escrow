import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import AppSegmentError from './error';
import GlobalError from './global-error';
import ProjectSegmentError from './projects/[id]/error';
import DisputeSegmentError from './disputes/[id]/error';
import ProjectNotFound from './projects/[id]/not-found';
import DisputeNotFound from './disputes/[id]/not-found';
import { RouteErrorFallback, RouteNotFound } from '@/components/RouteErrorBoundary';

afterEach(() => cleanup());

describe('App Router error boundaries', () => {
  it('renders the root segment error boundary with an accessible alert and retry action', () => {
    const reset = vi.fn();
    const error = new Error('RPC timeout while simulating transaction') as Error & { digest?: string };
    error.digest = 'abc123';

    render(<AppSegmentError error={error} reset={reset} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('route-error-message')).toHaveTextContent(/RPC|timeout/i);
    expect(screen.getByTestId('route-error-digest')).toHaveTextContent('abc123');

    fireEvent.click(screen.getByTestId('route-error-retry'));
    expect(reset).toHaveBeenCalledTimes(1);

    const back = screen.getByTestId('route-error-back');
    expect(back).toHaveAttribute('href', '/projects');
  });

  it('decodes Soroban contract errors into human-readable diagnostics', () => {
    const reset = vi.fn();
    const error = new Error('HostError: Error(Contract, #4)');

    render(<ProjectSegmentError error={error} reset={reset} />);

    expect(screen.getByTestId('route-error-code')).toBeInTheDocument();
    expect(screen.getByTestId('route-error-message')).toHaveTextContent(/escrow contract is not currently active/i);
    expect(screen.getByTestId('route-error-fix')).toBeInTheDocument();
  });

  it('renders the global error boundary with html/body and retry wiring', () => {
    const reset = vi.fn();
    render(<GlobalError error={new Error('XDR decoding failed')} reset={reset} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('TrustPay Escrow failed to load')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('route-error-retry'));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('renders the project segment boundary with project scope copy', () => {
    const reset = vi.fn();
    render(<ProjectSegmentError error={new Error('Invalid project UUID')} reset={reset} />);

    expect(screen.getByTestId('route-error-fallback')).toHaveAttribute('data-scope', 'project');
    expect(screen.getByText(/This project could not be displayed/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('route-error-retry'));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('renders the dispute segment boundary with dispute scope copy', () => {
    const reset = vi.fn();
    render(<DisputeSegmentError error={new Error('Network request failed')} reset={reset} />);

    expect(screen.getByTestId('route-error-fallback')).toHaveAttribute('data-scope', 'dispute');
    expect(screen.getByText(/This dispute could not be displayed/i)).toBeInTheDocument();
    expect(screen.getByTestId('route-error-back')).toHaveAttribute('href', '/projects');
  });

  it('never throws when given a non-Error value', () => {
    const reset = vi.fn();
    render(<RouteErrorFallback error={{ weird: true }} reset={reset} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('route-error-retry'));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('renders branded 404 surfaces for project and dispute routes', () => {
    render(<ProjectNotFound />);
    expect(screen.getByTestId('route-not-found')).toBeInTheDocument();
    expect(screen.getByText('Project not found')).toBeInTheDocument();
    cleanup();

    render(<DisputeNotFound />);
    expect(screen.getByText('Dispute not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to Dashboard/i })).toHaveAttribute('href', '/projects');
  });

  it('RouteNotFound defaults to the generic escrow copy', () => {
    render(<RouteNotFound />);
    expect(screen.getByText(/escrow record not found/i)).toBeInTheDocument();
  });
});
