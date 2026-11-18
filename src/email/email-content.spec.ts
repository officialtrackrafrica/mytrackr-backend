import { normalizeEmailContent, sanitizeEmailHtml } from './email-content';

describe('Email content', () => {
  it('converts HTML entities, paragraph breaks, and links into readable text', () => {
    const content = normalizeEmailContent(
      '<p>Hello &amp; welcome&nbsp;Ada</p><p>Visit <a href="https://example.com">MyTrackr</a><br>Thanks!</p>',
    );
    expect(content.text).toContain('Hello & welcome');
    expect(content.text).toContain('\n\nVisit');
    expect(content.text).toContain('https://example.com');
    expect(content.text).not.toContain('&amp;');
    expect(content.text).not.toContain('<p>');
  });

  it('uses explicit HTML instead of legacy HTML and strips unsafe content', () => {
    const content = normalizeEmailContent(
      '<p>Old</p>',
      '<p onclick="bad()">New<script>bad()</script></p>',
    );
    expect(content).toEqual({ text: 'New', html: '<p>New</p>' });
  });

  it('removes unsafe and relative links while preserving their labels', () => {
    const html = sanitizeEmailHtml(
      '<a href="javascript:alert(1)">Unsafe</a><a href="rfff">Relative</a><a href="mailto:help@example.com">Email</a>',
    );
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('href="rfff"');
    expect(html).toContain('Relative</a>');
    expect(html).toContain('href="mailto:help@example.com"');
  });

  it('derives text from explicit rich content when the fallback is empty', () => {
    expect(normalizeEmailContent('', '<p><b>Hello</b></p>').text).toBe('Hello');
  });
});
