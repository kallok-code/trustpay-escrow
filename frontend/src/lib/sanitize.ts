/**
 * Defensive sanitisation helpers for untrusted Markdown / HTML rendered inside
 * the TrustPay escrow dApp (deliverable notes, project chat, dispute evidence).
 *
 * The dApp renders user supplied Markdown on the same origin that holds the
 * Web3 wallet session, so every rendered payload is treated as hostile:
 *   - `<script>`, `<iframe>`, `<object>`, `<embed>`, `<applet>`, `<form>`,
 *     `<base>`, `<link>`, `<meta>` and `<template>` are stripped with content;
 *   - inline `on*` event handler attributes are removed from every tag;
 *   - `javascript:`, `vbscript:`, `data:text/html`, `blob:`, `file:` and any
 *     unknown URI scheme is neutralised in both raw HTML attributes and
 *     Markdown inline/reference link destinations;
 *   - legitimate GFM (code fences, tables, task lists) and safe `https://`,
 *     `mailto:`, anchor and relative URLs are preserved.
 */

const DANGEROUS_BLOCK_TAGS =
  'script|iframe|object|embed|applet|form|base|link|meta|template|noscript';

const SAFE_SCHEMES = ['http:', 'https:', 'mailto:', 'tel:'];

/** Decodes numeric / a few named HTML entities so obfuscated schemes are caught. */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);?/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&(colon|tab|newline|sol|nbsp);?/gi, (_, name: string) => {
      switch (name.toLowerCase()) {
        case 'colon':
          return ':';
        case 'tab':
          return '\t';
        case 'newline':
          return '\n';
        case 'sol':
          return '/';
        default:
          return ' ';
      }
    });
}

/**
 * Returns true only for URLs that are safe to place in `href`/`src`.
 * Relative URLs, anchors, http(s), mailto, tel and base64 raster data URLs
 * are allowed; everything else (including obfuscated schemes) is rejected.
 */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  // Strip control characters and whitespace used to obfuscate schemes
  // (e.g. "java\tscript:alert(1)" or "  javascript:alert(1)").
  const normalized = decodeHtmlEntities(url).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (!normalized) return false;
  if (normalized === '#') return true;
  if (normalized.startsWith('#')) return true;
  // Base64 raster images (deliverable editor inserts these inline).
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=_-]+$/i.test(normalized)) return true;
  // Any other data: URL (including data:text/html) is unsafe.
  if (normalized.startsWith('data:')) return false;
  // Protocol-relative URLs inherit the scheme of the host page; block them.
  if (normalized.startsWith('//')) return false;
  // Relative paths (/, ./, ../, ?query) are always same-origin and safe.
  if (/^(\/|\.\/|\.\.\/|\?)/.test(normalized)) return true;
  const schemeMatch = /^([a-z][a-z0-9+.\-]*):/.exec(normalized);
  if (!schemeMatch) return true; // bare relative segment, no scheme
  return SAFE_SCHEMES.includes(`${schemeMatch[1]}:`);
}

/** Returns `url` when safe, otherwise a harmless `#` fallback. */
export function sanitizeUrl(url: string, fallback = '#'): string {
  return isSafeUrl(url) ? url : fallback;
}

/**
 * Sanitises untrusted Markdown before it is handed to a renderer.
 * Raw HTML is retained only after dangerous elements, event handlers and
 * unsafe URI schemes have been neutralised.
 */
export function sanitizeMarkdownHtml(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  let out = input;

  // 1. Remove paired dangerous elements together with their inner payload.
  out = out.replace(
    new RegExp(`<(${DANGEROUS_BLOCK_TAGS})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
    '',
  );
  // 2. Remove stray / self-closing / unclosed dangerous tags.
  out = out.replace(new RegExp(`<\\/?(${DANGEROUS_BLOCK_TAGS})\\b[^>]*>`, 'gi'), '');
  // 3. Strip HTML comments (conditional-comment payloads).
  out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, '');

  // 4. Remove inline event handler attributes (onclick, onerror, onload, ...).
  let previous = '';
  while (previous !== out) {
    previous = out;
    out = out.replace(
      /(<[a-zA-Z][^>]*?)\s+on[a-zA-Z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g,
      '$1',
    );
  }

  // 5. Neutralise unsafe URI schemes inside HTML attributes.
  out = out.replace(
    /\b(href|src|xlink:href|action|formaction|poster|srcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
    (match, attr: string, rawValue: string) => {
      const quote = rawValue[0] === '"' || rawValue[0] === "'" ? rawValue[0] : '';
      const value = quote ? rawValue.slice(1, -1) : rawValue;
      if (isSafeUrl(value)) return match;
      return `${attr}=${quote}#${quote}`;
    },
  );

  // 6. Neutralise unsafe destinations in inline Markdown links / images.
  out = out.replace(
    /(!?\[[^\]]*\]\(\s*)((?:[^()\n]|\([^()\n]*\))*?)(\s*\))/g,
    (match, prefix: string, dest: string, suffix: string) => {
      const trimmed = dest.trim();
      const firstToken = trimmed.startsWith('<')
        ? trimmed.slice(1, trimmed.indexOf('>') > 0 ? trimmed.indexOf('>') : undefined)
        : trimmed.split(/\s+/)[0];
      return isSafeUrl(firstToken) ? match : `${prefix}#${suffix}`;
    },
  );

  // 7. Neutralise unsafe reference-style link definitions: `[id]: javascript:...`
  out = out.replace(/^(\s*\[[^\]]+\]:\s*)(\S+)/gm, (match, prefix: string, dest: string) =>
    isSafeUrl(dest) ? match : `${prefix}#`,
  );

  return out;
}
