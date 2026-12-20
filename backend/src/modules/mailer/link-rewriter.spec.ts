import { rewriteTrackingLinks, isTrackableLink } from './link-rewriter';

const ctx = {
  signedToken: ['t1', 'raw', 'signed'].join('.'),
  rawToken: 'raw',
  publicBaseUrl: 'https://app.example.com/',
  signRedirect: (raw: string, url: string) => `sig(${raw}|${url})`,
};

describe('rewriteTrackingLinks (ADR-0017)', () => {
  it('переписывает абсолютные http(s)-ссылки на подписанный /t/redirect', () => {
    const html =
      '<p>Hi</p><a class="x" href="https://example.org/page?a=1&amp;b=2">link</a>';
    const out = rewriteTrackingLinks(html, ctx);
    const expectedTarget = 'https://example.org/page?a=1&b=2';
    const expectedSig = encodeURIComponent(`sig(raw|${expectedTarget})`);
    expect(out).toContain('class="x"');
    expect(out).toContain(
      `https://app.example.com/t/redirect?token=${encodeURIComponent(ctx.signedToken)}` +
        `&amp;to=${encodeURIComponent(expectedTarget)}&amp;sig=${expectedSig}`,
    );
    expect(out).not.toContain('href="https://example.org');
  });

  it('переписывает landing-ссылку, но не /t/report, /t/pixel, /t/redirect', () => {
    const html =
      '<a href="https://app.example.com/lp/slug?token=t">landing</a>' +
      '<a href="https://app.example.com/t/report?token=t">report</a>' +
      '<a href="https://app.example.com/t/pixel.gif?token=t">pixel</a>' +
      '<a href="https://app.example.com/t/redirect?token=t">redir</a>';
    const out = rewriteTrackingLinks(html, ctx);
    expect(out).toContain(
      'href="https://app.example.com/t/redirect?token=t1.raw.signed&amp;to=' +
        encodeURIComponent('https://app.example.com/lp/slug?token=t'),
    );
    expect(out).toContain('href="https://app.example.com/t/report?token=t"');
    expect(out).toContain('href="https://app.example.com/t/pixel.gif?token=t"');
    expect(out).toContain('href="https://app.example.com/t/redirect?token=t"');
  });

  it('не трогает mailto:, tel:, anchor, cid:, javascript:, относительные и битые URL', () => {
    const links = [
      'mailto:a@example.org',
      'tel:+70000000000',
      '#top',
      'cid:image1',
      'javascript:alert(1)',
      '/relative/path',
      'relative.html',
      'not a url',
      '',
      'http://[bad',
    ];
    const html = links.map((h) => `<a href="${h}">x</a>`).join('');
    const out = rewriteTrackingLinks(html, ctx);
    expect(out).toBe(html);
  });

  it('поддерживает одинарные кавычки и не ломает атрибуты после href', () => {
    const html = `<a href='https://example.org/x' target="_blank">x</a>`;
    const out = rewriteTrackingLinks(html, ctx);
    expect(out).toContain('target="_blank"');
    expect(out).toMatch(/^<a href='https:\/\/app\.example\.com\/t\/redirect\?/);
  });

  it('isTrackableLink пропускает только абсолютные http(s)', () => {
    expect(isTrackableLink('https://example.org', '')).toBe(
      'https://example.org',
    );
    expect(isTrackableLink('http://example.org', '')).toBe(
      'http://example.org',
    );
    expect(isTrackableLink('//example.org', '')).toBeNull();
    expect(isTrackableLink('ftp://example.org', '')).toBeNull();
    expect(
      isTrackableLink(
        'https://app.example.com/t/report',
        'https://app.example.com',
      ),
    ).toBeNull();
  });
});
