import { describe, it, expect } from 'vitest';
import {
  decodeHtmlEntities,
  isSafeUrl,
  sanitizeUrl,
  sanitizeMarkdownHtml,
} from './sanitize';

describe('isSafeUrl', () => {
  it('accepts http(s), mailto, tel and same-origin relative URLs', () => {
    expect(isSafeUrl('https://trustpay.example/deliverable.png')).toBe(true);
    expect(isSafeUrl('http://localhost:3001/api/projects')).toBe(true);
    expect(isSafeUrl('mailto:arbiter@trustpay.example')).toBe(true);
    expect(isSafeUrl('tel:+15145550100')).toBe(true);
    expect(isSafeUrl('/projects/123')).toBe(true);
    expect(isSafeUrl('./evidence/screenshot.png')).toBe(true);
    expect(isSafeUrl('../disputes/1')).toBe(true);
    expect(isSafeUrl('#section-2')).toBe(true);
    expect(isSafeUrl('?tab=preview')).toBe(true);
  });

  it('accepts base64 raster data URLs used by the deliverable editor', () => {
    expect(isSafeUrl('data:image/png;base64,TEST_BASE64')).toBe(true);
    expect(isSafeUrl('data:image/jpeg;base64,AAAA')).toBe(true);
  });

  it('rejects javascript:, vbscript:, data:text/html and other dangerous schemes', () => {
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('JavaScript:alert(1)')).toBe(false);
    expect(isSafeUrl('javascript:void(0)')).toBe(false);
    expect(isSafeUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isSafeUrl('blob:https://trustpay.example/uuid')).toBe(false);
    expect(isSafeUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeUrl('//evil.example/payload')).toBe(false);
  });

  it('defeats whitespace and entity obfuscation of the scheme', () => {
    expect(isSafeUrl('java\tscript:alert(1)')).toBe(false);
    expect(isSafeUrl('  javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('java&#115;cript:alert(1)')).toBe(false);
    expect(isSafeUrl('&#x6a;avascript:alert(1)')).toBe(false);
    expect(isSafeUrl('javascript&#58;alert(1)')).toBe(false);
  });

  it('rejects non-string and empty input', () => {
    expect(isSafeUrl(undefined)).toBe(false);
    expect(isSafeUrl(null)).toBe(false);
    expect(isSafeUrl('')).toBe(false);
  });
});

describe('sanitizeUrl', () => {
  it('returns the url when safe and the fallback otherwise', () => {
    expect(sanitizeUrl('https://trustpay.example')).toBe('https://trustpay.example');
    expect(sanitizeUrl('javascript:alert(1)')).toBe('#');
    expect(sanitizeUrl('javascript:alert(1)', '/projects')).toBe('/projects');
  });
});

describe('decodeHtmlEntities', () => {
  it('decodes numeric and named entities', () => {
    expect(decodeHtmlEntities('&#106;avascript:')).toBe('javascript:');
    expect(decodeHtmlEntities('javascript&#x3a;')).toBe('javascript:');
    expect(decodeHtmlEntities('javascript&colon;')).toBe('javascript:');
  });
});

describe('sanitizeMarkdownHtml', () => {
  it('neutralises script blocks with their content', () => {
    const out = sanitizeMarkdownHtml('before\n\n<script>alert("xss")</script>\n\nafter');
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toContain('alert("xss")');
    expect(out).toContain('before');
    expect(out).toContain('after');
  });

  it('neutralises <img onerror>, <svg onload> and other inline event handlers', () => {
    const img = sanitizeMarkdownHtml('<img src="x" onerror="alert(1)">');
    expect(img).not.toMatch(/onerror/i);
    expect(img).not.toContain('alert(1)');

    const svg = sanitizeMarkdownHtml('<svg onload=alert(2)></svg>');
    expect(svg).not.toMatch(/onload/i);
    expect(svg).not.toContain('alert(2)');

    const nested = sanitizeMarkdownHtml('<div onclick="steal()" onmouseover=\'steal2()\'>hi</div>');
    expect(nested).not.toMatch(/onclick|onmouseover/i);
    expect(nested).toContain('hi');
  });

  it('removes iframe, object, embed and form elements', () => {
    expect(sanitizeMarkdownHtml('<iframe src="https://evil.example"></iframe>')).not.toMatch(/iframe/i);
    expect(sanitizeMarkdownHtml('<object data="evil.swf"></object>')).not.toMatch(/<object/i);
    expect(sanitizeMarkdownHtml('<embed src="evil.swf" />')).not.toMatch(/<embed/i);
    expect(sanitizeMarkdownHtml('<form action="https://evil.example"><input name="x"></form>')).not.toMatch(/<form/i);
  });

  it('neutralises javascript:, data:text/html and vbscript destinations in markdown links', () => {
    const link = sanitizeMarkdownHtml('[Click here](javascript:alert(1))');
    expect(link).not.toMatch(/javascript:/i);
    expect(link).toBe('[Click here](#)');

    const image = sanitizeMarkdownHtml('![evil](data:text/html;base64,PHNjcmlwdD4=)');
    expect(image).not.toMatch(/data:text\/html/i);

    const vb = sanitizeMarkdownHtml('[x](vbscript:msgbox(1))');
    expect(vb).not.toMatch(/vbscript:/i);
  });

  it('neutralises unsafe destinations inside raw HTML attributes', () => {
    const out = sanitizeMarkdownHtml('<a href="javascript:alert(1)">click</a>');
    expect(out).not.toMatch(/javascript:/i);
    expect(out).toContain('click');

    const data = sanitizeMarkdownHtml('<img src="data:text/html;base64,PHNjcmlwdD4=">');
    expect(data).not.toMatch(/data:text\/html/i);
  });

  it('neutralises unsafe reference-style link definitions', () => {
    const out = sanitizeMarkdownHtml('[ref]: javascript:alert(1)\n\n[click][ref]');
    expect(out).not.toMatch(/javascript:/i);
    expect(out).toContain('[ref]: #');
  });

  it('strips HTML comments used to hide payloads', () => {
    const out = sanitizeMarkdownHtml('ok <!-- <script>alert(1)</script> --> end');
    expect(out).not.toMatch(/script/i);
    expect(out).toContain('ok');
  });

  it('preserves legitimate GFM code blocks, tables, task lists and safe links', () => {
    const markdown = [
      '# Deliverable',
      '',
      '- [x] Tests pass',
      '- [ ] Docs updated',
      '',
      '| File | Status |',
      '| ---- | ------ |',
      '| api.ts | ok |',
      '',
      '```ts',
      'const total = 2 ** 3;',
      '```',
      '',
      'See [repo](https://github.com/trustpay-escrow/trustpay-escrow) and ![shot](https://cdn.trustpay.example/shot.png).',
    ].join('\n');
    const out = sanitizeMarkdownHtml(markdown);
    expect(out).toBe(markdown);
  });

  it('handles empty and non-string input safely', () => {
    expect(sanitizeMarkdownHtml('')).toBe('');
    // @ts-expect-error defensive guard
    expect(sanitizeMarkdownHtml(null)).toBe('');
  });
});
