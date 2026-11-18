import sanitizeHtml from 'sanitize-html';
import { convert } from 'html-to-text';

const EMAIL_HTML_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'a',
    'blockquote',
    'b',
    'br',
    'div',
    'em',
    'h1',
    'h2',
    'h3',
    'hr',
    'i',
    'li',
    'ol',
    'p',
    'span',
    'strong',
    's',
    'strike',
    'u',
    'ul',
  ],
  allowedAttributes: {
    a: ['href', 'name', 'target', 'rel'],
    '*': ['style'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedStyles: {
    '*': {
      color: [/^#[0-9a-f]{3,8}$/i, /^rgb\([\d\s,%.]+\)$/i],
      'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgb\([\d\s,%.]+\)$/i],
      'text-align': [/^(left|center|right|justify)$/],
      'font-size': [/^(\d+(\.\d+)?)(px|pt|em|rem|%)$/],
      'font-weight': [/^(normal|bold|[1-9]00)$/],
      'text-decoration': [/^(none|underline|line-through)$/],
    },
  },
  transformTags: {
    a: (_tagName, attribs) => {
      // Email has no base URL for relative editor links such as href="rfff".
      const { href, ...attributes } = attribs;
      const safeHref = /^(https?:\/\/|mailto:)/i.test(href ?? '')
        ? href
        : undefined;
      return {
        tagName: 'a',
        attribs: {
          ...attributes,
          ...(safeHref ? { href: safeHref } : {}),
          ...(safeHref && /^https?:/i.test(safeHref)
            ? { target: '_blank', rel: 'noopener noreferrer' }
            : {}),
        },
      };
    },
  },
};

export function sanitizeEmailHtml(html: string): string {
  return sanitizeHtml(html, EMAIL_HTML_OPTIONS);
}

// Older editors submit their HTML in body instead of bodyHtml.
export function normalizeEmailContent(body: string, bodyHtml?: string) {
  const bodyContainsHtml =
    /<\/?(?:p|div|br|h[1-6]|strong|b|em|i|u|s|strike|a|ul|ol|li|blockquote|span|hr|table)\b[^>]*>/i.test(
      body,
    );
  const html =
    bodyHtml !== undefined
      ? sanitizeEmailHtml(bodyHtml)
      : bodyContainsHtml
        ? sanitizeEmailHtml(body)
        : undefined;

  return {
    text:
      bodyContainsHtml || (!body.trim() && html !== undefined)
        ? convert(html ?? '', { wordwrap: false })
        : body,
    html,
  };
}
