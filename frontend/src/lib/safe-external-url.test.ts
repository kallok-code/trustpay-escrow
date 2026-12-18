import { describe, it, expect } from 'vitest';
import { toSafeExternalUrl, toSafeCandidateUrl } from './validators';

describe('toSafeExternalUrl (#438)', () => {
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'javascript&colon;alert(1)',
    'jav&#x61;script:alert(1)',
    '&#106;avascript:alert(1)',
    '  javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:text/html,<script>alert(1)</script>',
    'data:image/png;base64,AAAA',
    '//evil.example/path',
    'ftp://example.com/file',
    '',
    '   ',
  ])('rejects dangerous or non-allowlisted URL %j', (raw) => {
    expect(toSafeExternalUrl(raw)).toBeNull();
  });

  it('rejects non-string values', () => {
    expect(toSafeExternalUrl(null)).toBeNull();
    expect(toSafeExternalUrl(undefined)).toBeNull();
    expect(toSafeExternalUrl(42)).toBeNull();
    expect(toSafeExternalUrl({ href: 'javascript:alert(1)' })).toBeNull();
  });

  it('accepts https URLs and normalizes them', () => {
    expect(toSafeExternalUrl('https://example.com/deliverable/1')).toBe('https://example.com/deliverable/1');
    expect(toSafeExternalUrl('HTTPS://Example.com/path?x=1')).toBe('https://example.com/path?x=1');
  });

  it('accepts localhost http only for local hosts', () => {
    expect(toSafeExternalUrl('http://localhost:3000/docs')).toBe('http://localhost:3000/docs');
    expect(toSafeExternalUrl('http://127.0.0.1:8787/preview')).toBe('http://127.0.0.1:8787/preview');
    expect(toSafeExternalUrl('http://example.com/file')).toBeNull();
    expect(toSafeExternalUrl('http://localhost.evil.com/file')).toBeNull();
  });

  it('normalizes ipfs:// links to an HTTPS gateway', () => {
    expect(toSafeExternalUrl('ipfs://QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1')).toBe(
      'https://ipfs.io/ipfs/QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1'
    );
    expect(toSafeExternalUrl('ipfs://QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1/artifact.png')).toBe(
      'https://ipfs.io/ipfs/QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1/artifact.png'
    );
    expect(toSafeExternalUrl('ipfs://short')).toBeNull();
  });

  it('allows blob: previews only when allowBlob is set', () => {
    const blob = 'blob:https://trustpay.example/5d9b6f4e-2a1c-4a53-9a77-31a3d3c5c111';
    expect(toSafeExternalUrl(blob)).toBeNull();
    expect(toSafeExternalUrl(blob, { allowBlob: true })).toBe(blob);
    expect(toSafeExternalUrl('blob:mock-1', { allowBlob: true })).toBe('blob:mock-1');
    expect(toSafeExternalUrl('blob:javascript:alert(1)', { allowBlob: true })).toBeNull();
  });

  it('rejects malformed https URLs', () => {
    expect(toSafeExternalUrl('https://exa mple.com/x')).toBeNull();
    expect(toSafeExternalUrl('https://')).toBeNull();
  });
});

describe('toSafeCandidateUrl (#438)', () => {
  it('adds https:// to bare hostnames but rejects explicit unsafe schemes', () => {
    expect(toSafeCandidateUrl('github.com/freelancer/portfolio')).toBe('https://github.com/freelancer/portfolio');
    expect(toSafeCandidateUrl('https://portfolio.example/work')).toBe('https://portfolio.example/work');
    expect(toSafeCandidateUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeCandidateUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(toSafeCandidateUrl('ipfs://QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1')).toBe(
      'https://ipfs.io/ipfs/QmYwAPJzv5CZsnAzt8auVZRnGi3xq3Z1Zk1Z1Z1Z1Z1Z1'
    );
    expect(toSafeCandidateUrl('')).toBeNull();
  });
});
