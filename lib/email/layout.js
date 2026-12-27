// One plain layout for short transactional emails (billing notices, review alerts).
import { escapeHtml as esc } from './send';

/** paragraphs: strings; button: { href, text }; footer: string. Returns { html, text }. */
export function simpleEmail({ heading, paragraphs = [], button = null, footer = '' }) {
  const text = [heading, '', ...paragraphs.flatMap((p) => [p, '']), ...(button ? [`${button.text}: ${button.href}`, ''] : []), footer].join('\n').trim();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f5f8fd;font-family:Arial,Helvetica,sans-serif;color:#0b2143">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f8fd"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dce6f3;border-radius:16px"><tr><td style="padding:24px">
    <div style="font-size:20px;font-weight:800;color:#0b2143">ReviewLah<span style="background:#1555ef;color:#fff;border-radius:4px;padding:0 3px;margin-left:2px">.my</span></div>
    <h1 style="font-size:20px;line-height:1.3;margin:18px 0 10px">${esc(heading)}</h1>
    ${paragraphs.map((p) => `<p style="font-size:15px;line-height:1.6;margin:0 0 12px;white-space:pre-wrap">${esc(p)}</p>`).join('')}
    ${button ? `<p style="margin:18px 0 6px"><a href="${esc(button.href)}" style="display:inline-block;background:#1555ef;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;border-radius:9px;padding:12px 20px">${esc(button.text)}</a></p>` : ''}
    ${footer ? `<p style="font-size:12px;line-height:1.6;color:#536780;margin:18px 0 0">${esc(footer)}</p>` : ''}
  </td></tr></table>
</td></tr></table></body></html>`;
  return { html, text };
}

// ---------------------------------------------------------------------------------------------
// Branded layout for the emails customers receive. Tables and inline styles only, so it holds in
// Gmail, Outlook and phone mail apps. Every block escapes the text it is given.

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const C = { blue: '#1555ef', ink: '#0b2143', muted: '#536780', pale: '#edf4ff', line: '#dce6f3', star: '#e8a100' };
const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const LABEL = `font-size:12px;line-height:1.4;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${C.muted}`;

const NOTE_TONES = {
  blue: ['#edf4ff', '#cfe0ff'],
  amber: ['#fff7e6', '#f6d999'],
  green: ['#ebf8f0', '#bfe6cd'],
};

/** A paragraph. */
export const textBlock = (text) => `<p style="font-size:16px;line-height:1.6;margin:0 0 20px;color:${C.ink};white-space:pre-line">${esc(text)}</p>`;

/** A small title above a group of blocks. */
export const labelBlock = (text) => `<div style="${LABEL};margin:0 0 10px">${esc(text)}</div>`;

/** rows: [[label, value]] */
export function factsBlock(rows) {
  return `<table ${TABLE} style="margin:0 0 24px;border:1px solid ${C.line};border-radius:14px;border-collapse:separate">${rows.map(([label, value], i) => {
    const line = i ? `border-top:1px solid ${C.line};` : '';
    return `<tr><td valign="top" width="34%" style="${line}padding:13px 8px 13px 16px;font-size:14px;line-height:1.5;color:${C.muted}">${esc(label)}</td><td valign="top" align="right" style="${line}padding:13px 16px 13px 8px;font-size:14px;line-height:1.5;font-weight:700;color:${C.ink};word-break:break-word">${esc(value)}</td></tr>`;
  }).join('')}</table>`;
}

/** Numbered steps. items: [{ title, text }], either part may be missing. */
export function stepsBlock(items) {
  return `<table ${TABLE} style="margin:0 0 8px">${items.map((item, i) => `<tr>
<td valign="top" width="44" style="padding:0 0 18px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="30" height="30" style="width:30px;height:30px;border-radius:15px;background:${C.pale};color:${C.blue};font-size:14px;font-weight:800">${i + 1}</td></tr></table></td>
<td valign="top" style="padding:4px 0 18px;font-size:15px;line-height:1.55;color:${item.title ? C.muted : C.ink}">${item.title ? `<strong style="display:block;color:${C.ink}">${esc(item.title)}</strong>` : ''}${esc(item.text || '')}</td></tr>`).join('')}</table>`;
}

/** A tinted box with an optional title. */
export function noteBlock({ title = '', text, tone = 'blue' }) {
  const [bg, border] = NOTE_TONES[tone] || NOTE_TONES.blue;
  return `<table ${TABLE} style="margin:0 0 24px"><tr><td style="background:${bg};border:1px solid ${border};border-radius:14px;padding:16px 18px;font-size:15px;line-height:1.55;color:${C.ink};word-break:break-word;white-space:pre-line">${title ? `<strong style="display:block;margin:0 0 3px">${esc(title)}</strong>` : ''}${esc(text)}</td></tr></table>`;
}

/** One or two big figures side by side. items: [{ value, label, star }] */
export function figuresBlock(items) {
  return `<table ${TABLE} style="margin:0 0 20px"><tr>${items.map((item, i) => `${i ? '<td width="4%" style="width:4%;font-size:0">&nbsp;</td>' : ''}<td valign="top" width="${items.length > 1 ? 48 : 100}%" style="background:${C.pale};border-radius:14px;padding:18px 16px"><div style="font-size:38px;line-height:1.05;font-weight:800;color:${C.blue}">${esc(item.value)}${item.star ? `<span style="font-size:26px;color:${C.star}"> ★</span>` : ''}</div><div style="font-size:14px;line-height:1.45;color:${C.muted};margin-top:6px">${esc(item.label)}</div></td>`).join('')}</tr></table>`;
}

/** Two shares of one total as a bar, for example NFC taps and QR scans. */
export function splitBlock([a, b]) {
  const total = a.value + b.value;
  if (!total) return '';
  const left = Math.round((a.value / total) * 100);
  const cell = (pct, color) => (pct > 0 ? `<td width="${pct}%" height="10" style="background:${color};height:10px;font-size:0;line-height:0">&nbsp;</td>` : '');
  return `<table ${TABLE} style="margin:0 0 8px"><tr>${cell(left, C.blue)}${cell(100 - left, '#9dbdff')}</tr></table>
<table ${TABLE} style="margin:0 0 22px"><tr><td style="font-size:14px;color:${C.ink}"><span style="color:${C.blue}">●</span> ${esc(a.label)}</td><td align="right" style="font-size:14px;color:${C.ink}"><span style="color:#9dbdff">●</span> ${esc(b.label)}</td></tr></table>`;
}

/** One Google review as a card. */
export function reviewBlock({ rating, name, text, quiet = false }) {
  const stars = rating
    ? `<span style="color:${C.star}">${'★'.repeat(rating)}</span><span style="color:#cbd6e4">${'★'.repeat(5 - rating)}</span>`
    : `<span style="font-size:14px;color:${C.muted}">No rating</span>`;
  return `<table ${TABLE} style="margin:0 0 14px"><tr><td style="border:1px solid ${C.line};border-radius:14px;padding:16px 18px"><table ${TABLE}><tr>
<td valign="middle" width="52"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="40" height="40" style="width:40px;height:40px;border-radius:20px;background:${C.pale};color:${C.blue};font-size:17px;font-weight:800">${esc([...String(name).trim()][0]?.toUpperCase() || 'G')}</td></tr></table></td>
<td valign="middle"><div style="font-size:15px;line-height:1.35;font-weight:700;color:${C.ink}">${esc(name)}</div><div style="font-size:19px;line-height:1.25;letter-spacing:1px">${stars}</div></td></tr></table>
<div style="font-size:15px;line-height:1.55;margin-top:12px;color:${quiet ? C.muted : C.ink};word-break:break-word;white-space:pre-line">${esc(text)}</div></td></tr></table>`;
}

const ORDER_STEPS = ['Order', 'Google listing', 'Plate ready', 'Shipped'];
/** Where an order stands. done: how many of the four steps are finished. */
export function progressBlock(done) {
  return `<table ${TABLE} style="margin:0 0 26px;table-layout:fixed"><tr>${ORDER_STEPS.map((label, i) => {
    const finished = i < done;
    const current = i === done;
    return `<td valign="top" width="25%" style="padding:0 3px"><div style="height:6px;line-height:6px;font-size:0;border-radius:3px;background:${finished ? C.blue : current ? '#9dbdff' : C.line}">&nbsp;</div><div style="font-size:12px;line-height:1.35;margin-top:8px;font-weight:${finished || current ? 700 : 400};color:${finished ? C.blue : current ? C.ink : C.muted}">${finished ? '✓ ' : ''}${label}</div></td>`;
  }).join('')}</tr></table>`;
}

export const buttonBlock = ({ href, text }) => `<table ${TABLE} style="margin:4px 0 26px"><tr><td align="center" bgcolor="${C.blue}" style="background:${C.blue};border-radius:11px"><a href="${esc(href)}" style="display:block;padding:16px 20px;font-size:16px;line-height:1.2;font-weight:700;color:#ffffff;text-decoration:none">${esc(text)}</a></td></tr></table>`;

/**
 * Branded email. The text version is built from `paragraphs`, `button` and `footer`, like
 * simpleEmail(); the HTML version shows `blocks` (HTML made by the functions above).
 * tone: 'blue', or 'navy' for less happy news. image: { src, alt } shown under the header.
 */
export function brandEmail({ eyebrow = '', heading, paragraphs = [], blocks = [], button = null, footer = '', image = null, tone = 'blue', preview = '' }) {
  const { text } = simpleEmail({ heading, paragraphs, button, footer });
  const band = tone === 'navy' ? C.ink : C.blue;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:#eef3fa;font-family:${FONT};color:${C.ink};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden">${esc(preview || paragraphs[0] || '')}</div>
<table ${TABLE} style="background:#eef3fa;font-family:${FONT}"><tr><td align="center" style="padding:24px 10px">
<table ${TABLE} style="max-width:560px;background:#ffffff;border-radius:20px;border-collapse:separate;overflow:hidden">
<tr><td bgcolor="${band}" style="background:${band};border-radius:20px 20px 0 0;padding:26px 28px 30px">
<div style="font-size:21px;line-height:1.3;font-weight:800;letter-spacing:-.5px;color:#ffffff">ReviewLah<span style="background:#ffffff;color:${band};border-radius:5px;padding:0 4px;margin-left:3px">.my</span></div>
${eyebrow ? `<div style="font-size:12px;line-height:1.4;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#d5e3ff;margin-top:28px">${esc(eyebrow)}</div>` : ''}
<h1 style="font-size:29px;line-height:1.2;font-weight:800;letter-spacing:-.6px;margin:${eyebrow ? 7 : 28}px 0 0;color:#ffffff">${esc(heading)}</h1>
</td></tr>
${image ? `<tr><td style="font-size:0;line-height:0"><img src="${esc(image.src)}" alt="${esc(image.alt)}" width="560" style="display:block;width:100%;height:auto;border:0"></td></tr>` : ''}
<tr><td style="padding:28px 28px 6px">${blocks.filter(Boolean).join('\n')}</td></tr>
${footer ? `<tr><td style="padding:0 28px 26px"><div style="border-top:1px solid ${C.line};padding-top:18px;font-size:13px;line-height:1.6;color:${C.muted}">${esc(footer)}</div></td></tr>` : ''}
</table>
<div style="font-size:12px;line-height:1.6;color:${C.muted};padding:18px 12px 4px"><a href="https://www.reviewlah.my" style="color:${C.muted};text-decoration:none">www.reviewlah.my</a></div>
</td></tr></table></body></html>`;
  return { html, text };
}
