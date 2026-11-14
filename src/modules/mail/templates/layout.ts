import { Language } from '../../../shared/language'

/**
 * The shell every message is wrapped in — a report, an invitation, an address
 * confirmation. It lives with the channels that send them rather than with any
 * one of the things being sent.
 *
 * Written by hand with inline styles because that is what mail clients
 * understand: most strip a `<style>` block, and several ignore anything they
 * cannot see as a table. A templating library would not change that and would
 * add a dependency to maintain.
 *
 * Every message also carries a plain-text version. Some clients show nothing
 * else, and a report nobody can read is not a report.
 */
export interface LayoutOptions {
  title: string;
  language: Language;
  /** Shown small under the title, e.g. the project and the date. */
  subtitle?: string;
  appUrl: string;
}

const STRINGS = {
  mn: { footer: 'Projense — төслийн төлөв, байдлыг ойлгомжтой болгоно', open: 'Төслийг харах' },
  en: { footer: 'Projense — project intelligence that makes sense', open: 'View project' }
}

/**
 * Every link in a message points at the interface, never at the API.
 *
 * `APP_URL` is where a person's browser should land: the API lives under
 * `/api` on the same host, and the page the link opens is what calls it.
 */
export function escapeHtml (value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * The font every message is set in.
 *
 * Repeated on the elements that hold text rather than declared once on
 * `<body>`, because roughly a third of clients throw `<body>` away and wrap the
 * message in a `<div>` of their own. A single declaration up there leaves those
 * readers looking at Times New Roman.
 */
const FONT = '-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif'

export function layout (options: LayoutOptions, body: string): string {
  const strings = STRINGS[options.language]

  return `<!doctype html>
<html lang="${options.language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- Without this, Apple Mail and Outlook invert the palette in dark mode:
       the white card turns dark and the dark button disappears into it. -->
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(options.title)}</title>
</head>
<body style="margin:0;padding:0;background:#f5f6f8;font-family:${FONT};color:#1a1d21;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f8;padding:24px 12px;font-family:${FONT};color:#1a1d21;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e6ea;border-radius:8px;">
        <tr><td style="padding:24px 24px 8px 24px;font-family:${FONT};color:#1a1d21;">
          <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7280;">Projense</div>
          <div style="font-size:20px;font-weight:600;margin-top:6px;line-height:1.3;">${escapeHtml(options.title)}</div>
          ${options.subtitle ? `<div style="font-size:13px;color:#6b7280;margin-top:4px;">${escapeHtml(options.subtitle)}</div>` : ''}
        </td></tr>
        <tr><td style="padding:8px 24px 24px 24px;font-family:${FONT};font-size:14px;line-height:1.6;color:#1a1d21;">
${body}
        </td></tr>
      </table>
      <div style="max-width:560px;margin-top:16px;font-family:${FONT};font-size:12px;color:#9aa0a6;text-align:center;">
        ${escapeHtml(strings.footer)}
      </div>
    </td></tr>
  </table>
</body>
</html>`
}

/**
 * The one thing a message asks the reader to do.
 *
 * A styled `<a>` rather than a table: Outlook ignores the padding and draws
 * the colour behind the words alone, which is plain but still legible and
 * still a link. A bulletproof button would need VML, and that is a lot of
 * markup for a shape.
 */
export function button (label: string, url: string): string {
  return `<div style="margin-top:24px;">
  <a href="${escapeHtml(url)}" style="display:inline-block;background:#1a1d21;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-family:${FONT};font-size:14px;">${escapeHtml(label)}</a>
</div>`
}

/** The handful of words the shell itself needs, in the message's language. */
export function strings (language: Language) {
  return STRINGS[language]
}
