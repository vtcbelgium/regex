import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyPreset, getPresets, processInput, testRegex } from '../src/tool.ts';

const ROOT = resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const FORBIDDEN_AD_CLAIM = /zero[\s-]*ads|never[\s-]*ads|\bno ads\b|ad[\s-]*free|free forever|anti-ad|without ads|ad-heavy/i;

function listHtmlFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      files.push(...listHtmlFiles(path));
    } else if (entry.endsWith('.html')) {
      files.push(path);
    }
  }
  return files;
}

function assertNoExecutableMarkup(root: ParentNode, raw: string): void {
  expect(root.querySelector('script, img, svg, iframe, object, embed')).toBeNull();
  const html = root instanceof Element ? root.innerHTML : '';
  expect(html.includes('<script')).toBe(false);
  expect(html.includes('<img')).toBe(false);
  expect(html.includes('<svg')).toBe(false);
  expect(root.textContent).toContain(raw);
}

describe('regex security and boundary hardening', () => {
  describe('invalid patterns', () => {
    const invalidPatterns = [
      '*',
      '+',
      '?',
      '(',
      ')',
      '[',
      '\\',
      '(?P<name>a)',
      '{2,1}',
      '(?<1a>a)',
      '(?<>a)',
      String.raw`\u{110000}`,
    ];

    it.each(invalidPatterns)('rejects malformed pattern %j', (pattern) => {
      const flags = pattern.includes('u{') ? 'u' : '';
      const result = processInput(`${pattern}|${flags}|x`);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid regex');
      expect(() => testRegex(pattern, flags, 'x')).toThrow(/Invalid regex/);
    });

    it('rejects an unclosed class without throwing out of processInput', () => {
      const result = processInput('[unclosed|');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid regex');
      expect(result.data).toBe('');
    });
  });

  describe('catastrophic backtracking guard', () => {
    const explosive = ['(a+)+$', '((a+))+$', '(a*)*$', '(a?)+$', '(a|a)+$', '(.*)+$', '(\\d+)+$'];

    it.each(explosive)('refuses %s on a long failing input before it backtracks', (pattern) => {
      const input = 'a'.repeat(28) + '!';
      const start = performance.now();
      expect(() => testRegex(pattern, '', input)).toThrow(/catastrophically backtrack/);
      expect(performance.now() - start).toBeLessThan(80);

      const viaInput = processInput(`${pattern}||${input}`);
      expect(viaInput.success).toBe(false);
      expect(viaInput.error).toMatch(/catastrophically backtrack/);
      expect(viaInput.data).toBe('');
    });

    it('still executes a short nested quantifier', () => {
      const matches = testRegex('(a+)+$', '', 'aaaa');
      expect(matches).toHaveLength(1);
      expect(matches[0].match).toBe('aaaa');
      expect(matches[0].groups).toEqual(['aaaa']);
    });

    it('does not treat an exact bounded quantifier as catastrophic', () => {
      const input = 'a'.repeat(40);
      const start = performance.now();
      const matches = testRegex('(a{2})+$', '', input);
      expect(performance.now() - start).toBeLessThan(80);
      expect(matches).toHaveLength(1);
      expect(matches[0].match).toBe(input);
    });

    it('terminates zero-width global matches', () => {
      const haystack = 'b'.repeat(4000);
      const start = performance.now();
      const matches = testRegex('a*', 'g', haystack);
      expect(performance.now() - start).toBeLessThan(200);
      expect(matches).toHaveLength(haystack.length + 1);
      expect(matches.every((match) => match.match === '')).toBe(true);
    });

    it('terminates a global search for the empty pattern', () => {
      const matches = testRegex('', 'g', 'ab');
      expect(matches.map((match) => match.index)).toEqual([0, 1, 2]);
    });

    it('matches a long safe digit run quickly', () => {
      const input = '1'.repeat(20000);
      const start = performance.now();
      const matches = testRegex('\\d+', '', input);
      expect(performance.now() - start).toBeLessThan(100);
      expect(matches[0].match).toBe(input);
    });

    it('keeps shipped presets executable on their full samples', () => {
      for (const [name, preset] of Object.entries(getPresets())) {
        expect(() => testRegex(preset.pattern, preset.flags, preset.testString), name).not.toThrow();
        expect(testRegex(preset.pattern, preset.flags, preset.testString).length, name).toBeGreaterThan(0);
        const applied = applyPreset(name);
        expect(applied?.pattern).toBe(preset.pattern);
      }
    });
  });

  describe('unicode flags and boundaries', () => {
    it('matches an astral emoji as one code point when the u flag is set', () => {
      const withU = testRegex('.', 'u', '😀');
      expect(withU[0].match).toBe('😀');
      expect(withU[0].match.length).toBe(2);

      const withoutU = testRegex('.', '', '😀');
      expect(withoutU[0].match.length).toBe(1);
    });

    it('matches unicode property escapes and letters only with the u flag', () => {
      const letters = processInput(String.raw`\p{L}+|u|héllo`);
      expect(letters.success).toBe(true);
      expect(letters.data).toContain('Match at index 0: "héllo"');

      const arabic = testRegex('\\p{L}+', 'u', 'مرحبا');
      expect(arabic[0].match).toBe('مرحبا');

      const literal = processInput(String.raw`\p{L}||p{L}`);
      expect(literal.success).toBe(true);
      expect(literal.data).toContain('Match at index 0: "p{L}"');
    });

    it('uses the s flag for dot-all and the m flag for line anchors', () => {
      const dotAll = processInput('.|s|\n');
      expect(dotAll.success).toBe(true);
      expect(dotAll.data).toContain('Match at index 0: "\n"');

      const noDotAll = processInput('.||\n');
      expect(noDotAll.success).toBe(true);
      expect(noDotAll.data).toContain('(no matches found)');

      expect(testRegex('^foo', 'm', 'x\nfoo')[0]).toMatchObject({ index: 2, match: 'foo' });
    });

    it('strips the unsupported sticky flag instead of anchoring at index 0', () => {
      const result = processInput('a|y|ba');
      expect(result.success).toBe(true);
      expect(result.warnings?.[0]).toContain('Unknown flag: y');
      expect(result.data).toContain('Match at index 1: "a"');
    });

    it('matches a code point and not a grapheme cluster under the u flag', () => {
      const one = testRegex('.', 'u', 'e\u0301');
      expect(one[0].match).toBe('e');
      expect(testRegex('\\p{L}\\p{M}', 'u', 'e\u0301')[0].match).toBe('e\u0301');
    });

    it('rejects an out-of-range unicode escape when the u flag is set', () => {
      const result = processInput(String.raw`\u{110000}|u|x`);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid regex');
    });

    it('decodes a unicode escape in the pattern', () => {
      const result = processInput(String.raw`\u{1F600}|u|😀`);
      expect(result.success).toBe(true);
      expect(result.data).toContain('Match at index 0: "😀"');
    });
  });

  describe('capture groups', () => {
    it('returns nested, named, and non-capturing groups by index', () => {
      expect(testRegex('((\\d{4})-(\\d{2}))', '', '2024-01')[0].groups).toEqual(['2024-01', '2024', '01']);
      expect(testRegex('(?<y>\\d{4})-(?<m>\\d{2})', '', '2024-01')[0].groups).toEqual(['2024', '01']);
      expect(testRegex('(?:ab)(c)', '', 'abc')[0].groups).toEqual(['c']);
    });

    it('keeps an unmatched optional group empty and honors backreferences', () => {
      const optional = testRegex('(a)?b', '', 'b');
      expect(optional[0].match).toBe('b');
      expect(optional[0].groups[0]).toBeUndefined();

      expect(testRegex('(\\w+)\\s+\\1', '', 'hello hello')[0].match).toBe('hello hello');
      expect(testRegex('(\\w+)\\s+\\1', '', 'hello world')).toEqual([]);
    });

    it('does not consume text inside a lookahead', () => {
      expect(testRegex('a(?=b)', '', 'ab')[0]).toMatchObject({ index: 0, match: 'a', groups: [] });
      expect(testRegex('()', '', 'abc')[0]).toMatchObject({ index: 0, match: '', groups: [''] });
    });

    it('preserves alternation and captures inside a JSON payload', () => {
      const result = processInput(JSON.stringify({
        pattern: '(a)|(b)',
        flags: 'g',
        testString: 'ab'
      }));
      expect(result.success).toBe(true);
      expect(result.data).toContain('Match at index 0: "a"');
      expect(result.data).toContain('Group 1: "a"');
      expect(result.data).toContain('Match at index 1: "b"');
      expect(result.data).toContain('Group 2: "b"');
    });
  });

  describe('malformed input and flag boundaries', () => {
    it('rejects empty, whitespace, and a single pipe', () => {
      for (const input of ['', '   ', '\n\t', '|', '||']) {
        const result = processInput(input);
        expect(result.success, JSON.stringify(input)).toBe(false);
        expect(result.error, JSON.stringify(input)).toContain('Pattern is required');
      }
    });

    it('treats three pipes as an empty alternation and asks for a test string', () => {
      const result = processInput('|||');
      expect(result.success).toBe(true);
      expect(result.data).toContain('Pattern: /|/');
      expect(result.warnings?.some((warning) => warning.includes('No test string'))).toBe(true);
    });

    it('returns a failed result for non-string input', () => {
      expect(processInput(null as unknown as string).success).toBe(false);
      expect(processInput(undefined as unknown as string).success).toBe(false);
    });

    it('dedupes repeated flags instead of rejecting the pattern', () => {
      const global = processInput('a+|gg|aaa');
      expect(global.success).toBe(true);
      expect(global.data).toContain('Pattern: /a+/g');
      expect(global.data).toContain('Match at index 0: "aaa"');

      const ignoreCase = processInput('abc|ii|ABC');
      expect(ignoreCase.success).toBe(true);
      expect(ignoreCase.data).toContain('Pattern: /abc/i');
      expect(ignoreCase.data).toContain('Match at index 0: "ABC"');
    });

    it('coerces JSON field types and ignores prototype keys', () => {
      const numeric = processInput('{"pattern":42,"flags":null,"testString":"42"}');
      expect(numeric.success).toBe(true);
      expect(numeric.data).toContain('Match at index 0: "42"');

      const polluted = processInput('{"__proto__":{"polluted":true},"pattern":"abc","flags":"","testString":"abc"}');
      expect(polluted.success).toBe(true);
      expect(polluted.data).toContain('Match at index 0: "abc"');
      expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
    });

    it('matches NUL, BOM, and a lone surrogate in the test string', () => {
      const nul = processInput('a\\0b||a\u0000b');
      expect(nul.success).toBe(true);
      expect(nul.data).toContain('Match at index 0');

      const bom = processInput('\uFEFFabc||\uFEFFabc');
      expect(bom.success).toBe(true);
      expect(bom.data).toContain('Pattern: /abc/');
      expect(bom.data).toContain('Match at index 1: "abc"');

      const surrogate = processInput('a||\uD800a');
      expect(surrogate.success).toBe(true);
      expect(surrogate.data).toContain('Match at index 1: "a"');
    });

    it('warns on an unknown flag and still tests the pattern', () => {
      const result = processInput('abc|gx|abc');
      expect(result.success).toBe(true);
      expect(result.warnings).toEqual(['Unknown flag: x']);
      expect(result.data).toContain('Match at index 0: "abc"');
    });
  });

  describe('XSS escaping', () => {
    beforeAll(async () => {
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as typeof window.matchMedia;

      document.body.innerHTML = [
        '<button id="theme-toggle" type="button">theme</button>',
        '<textarea id="app-input"></textarea>',
        '<button id="action-process" type="button">Test</button>',
        '<button id="action-clear" type="button">Clear</button>',
        '<button id="action-copy" type="button">Copy</button>',
        '<select id="preset-select"></select>',
        '<div id="output-region"></div>',
        '<div id="toast-container"></div>',
      ].join('');

      await import('../src/main.ts');
      document.dispatchEvent(new Event('DOMContentLoaded'));
    });

    function runUi(input: string): { region: HTMLElement; toasts: HTMLElement } {
      const region = document.getElementById('output-region') as HTMLElement;
      const toasts = document.getElementById('toast-container') as HTMLElement;
      region.innerHTML = '';
      toasts.innerHTML = '';
      (document.getElementById('app-input') as HTMLTextAreaElement).value = input;
      document.getElementById('action-process')!.click();
      return { region, toasts };
    }

    it('escapes markup in a successful match before writing innerHTML', () => {
      const payload = '</pre></code><script>alert(1)</script><img src=x onerror=alert(1)><svg/onload=alert(1)>';
      const { region, toasts } = runUi(`.+| |${payload}`);
      assertNoExecutableMarkup(region, payload);
      assertNoExecutableMarkup(toasts, 'Completed successfully!');
      expect(region.innerHTML).toContain('&lt;script&gt;');
      expect(region.innerHTML).toContain('&lt;img');
    });

    it('escapes a warning that contains a tag delimiter', () => {
      const { region } = runUi('a|<|hello');
      expect(region.innerHTML).toContain('Unknown flag: &lt;');
      expect(region.querySelector('script, img')).toBeNull();
      expect(region.textContent).toContain('Unknown flag: <');
    });

    it('escapes an invalid-pattern error and the error toast', () => {
      const payload = '<script>alert(1)</script>';
      const { region, toasts } = runUi(`(${payload}`);
      assertNoExecutableMarkup(region, payload);
      expect(toasts.querySelector('script, img')).toBeNull();
      expect(toasts.textContent).toContain(payload);
      expect(region.innerHTML).toContain('&lt;script&gt;');
    });

    it('escapes ampersands in matched text', () => {
      const { region } = runUi('a&b||a&b');
      expect(region.innerHTML).toContain('a&amp;b');
      expect(region.textContent).toContain('a&b');
      expect(region.querySelector('script, img')).toBeNull();
    });
  });

  describe('static WCAG and SEO metadata', () => {
    const htmlFiles = listHtmlFiles(ROOT);

    it('finds the app page and the satellite pages', () => {
      expect(htmlFiles.some((file) => file.endsWith(`${join('regex', '')}index.html`) || file.endsWith('\\index.html') || file.endsWith('/index.html'))).toBe(true);
      expect(htmlFiles.length).toBeGreaterThanOrEqual(7);
    });

    it.each(htmlFiles.map((file) => [file.replace(ROOT, ''), file] as [string, string]))(
      '%s has lang, title, description, charset, viewport, canonical, one h1, and no forbidden ad claim',
      (_label, file) => {
        const html = readFileSync(file, 'utf8');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const title = doc.querySelector('title')?.textContent?.trim() ?? '';
        const description = doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ?? '';
        const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';

        expect(doc.documentElement.lang).toMatch(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/);
        expect(title.length).toBeGreaterThan(10);
        expect(description.length).toBeGreaterThan(40);
        expect(doc.querySelector('meta[charset]')?.getAttribute('charset')?.toLowerCase()).toBe('utf-8');
        expect(doc.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain('width=device-width');
        expect(canonical.startsWith('https://regex.othrys.be')).toBe(true);
        expect(doc.querySelectorAll('h1')).toHaveLength(1);
        expect(doc.querySelector('h1')?.textContent?.trim()?.length).toBeGreaterThan(0);
        expect(html.match(FORBIDDEN_AD_CLAIM), `${file} matches ${html.match(FORBIDDEN_AD_CLAIM)?.[0]}`).toBeNull();
        expect(html.toLowerCase()).not.toContain('javascript:');

        for (const button of doc.querySelectorAll('button')) {
          const name = button.getAttribute('aria-label') || button.textContent?.replace(/\s+/g, ' ').trim() || '';
          expect(name.length, button.outerHTML).toBeGreaterThan(0);
        }
        for (const image of doc.querySelectorAll('img')) {
          expect(image.hasAttribute('alt'), image.outerHTML).toBe(true);
        }
        for (const link of doc.querySelectorAll('a[target="_blank"]')) {
          expect(link.getAttribute('rel') ?? '').toContain('noopener');
        }
      }
    );

    it('checks the app shell landmarks, social metadata, and CSP', () => {
      const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const title = doc.querySelector('title')?.textContent?.trim() ?? '';
      const description = doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ?? '';
      const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href');

      expect(doc.documentElement.lang).toBe('en');
      expect(title).toContain('Regex Tester');
      expect(title.length).toBeGreaterThan(20);
      expect(title.length).toBeLessThan(120);
      expect(description.length).toBeGreaterThan(50);
      expect(description.length).toBeLessThan(320);
      expect(canonical).toBe('https://regex.othrys.be/');
      expect(doc.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(canonical);
      expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.length).toBeGreaterThan(0);
      expect(doc.querySelector('meta[property="og:description"]')?.getAttribute('content')?.length).toBeGreaterThan(0);
      expect(doc.querySelector('meta[property="og:image"]')?.getAttribute('content')).toContain('https://');
      expect(doc.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toContain('summary');
      expect(doc.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('index');
      expect(doc.querySelector('a.skip-link')?.getAttribute('href')).toBe('#main-content');
      expect(doc.querySelector('main#main-content')).toBeTruthy();
      expect(doc.querySelector('header[role="banner"]')).toBeTruthy();
      expect(doc.querySelector('footer[role="contentinfo"]')).toBeTruthy();
      expect(doc.querySelector('#app-input')?.getAttribute('aria-label')).toBeTruthy();
      expect(doc.querySelector('#preset-select')?.getAttribute('aria-label')).toBeTruthy();
      expect(doc.querySelector('#output-region')?.getAttribute('aria-live')).toBe('polite');
      expect(html).toContain('http-equiv="Content-Security-Policy"');
      expect(html).toContain("script-src 'self'");
      expect(html).not.toMatch(/script-src[^;"]*unsafe-inline/);
      expect(html).toContain("object-src 'none'");
      expect(html).toContain("base-uri 'self'");
      expect(html).not.toContain('googletagmanager');
      expect(html).not.toContain('google-analytics');
      expect(html).toContain('WebApplication');

      for (const dialog of doc.querySelectorAll('dialog[aria-labelledby]')) {
        const id = dialog.getAttribute('aria-labelledby');
        expect(id).toBeTruthy();
        expect(doc.getElementById(id as string)).toBeTruthy();
      }

      for (const phrase of ['zero ads', 'never ads', 'no ads', 'ad-free', 'free forever']) {
        expect(html.toLowerCase()).not.toContain(phrase);
      }
    });
  });
});
