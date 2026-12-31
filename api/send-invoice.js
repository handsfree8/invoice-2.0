const SUPABASE_URL = 'https://wrlwhnjqnsfkpyihumqd.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_xmLLVF_W4gQIhIAewv5zRg_YgKAH3wI';
const FROM = 'Rose Legacy Home Solutions <no-reply@roselegacyhs.com>';
const REPLY_TO = 'roselegacyhs@icloud.com';
// Vercel caps request bodies at 4.5 MB; leave headroom for the JSON envelope.
const MAX_PDF_BASE64 = 3_500_000;
const MAX_SUBJECT = 150;
const MAX_MESSAGE = 5000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Single-line value: control characters become spaces, then trimmed and capped. Non-strings are empty.
function cleanLine(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ').trim().slice(0, max);
}

function defaultMessage({ clientName, invoiceNumber, total }) {
  return [
    `Hello ${clientName || 'there'},`,
    `Please find attached invoice ${invoiceNumber} from Rose Legacy Home Solutions${total ? ` for ${total}` : ''}.`,
    'If you have any questions, just reply to this email or call (816) 298-4828.',
    'Thank you for your business!',
  ].join('\n\n');
}

// Tables and inline styles only, so the layout survives Outlook. User text goes in element content, never attributes.
function buildHtml({ message, invoiceNumber, invoiceDate, total, status, serviceAddress }) {
  const table = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
  const label = text => `<div style="font-size:12px;line-height:1.4;color:#6B6578">${text}</div>`;
  const value = text => `<div style="font-size:15px;line-height:1.4;font-weight:bold;color:#1C1726">${esc(text)}</div>`;
  const pill = status === 'paid'
    ? { text: 'Paid', background: '#E7F4EC', color: '#1C6B43' }
    : { text: 'Payment due', background: '#FBF0DC', color: '#8A5100' };

  const fields = [label('Invoice') + value(invoiceNumber)];
  if (invoiceDate) fields.push(label('Date') + value(invoiceDate));
  if (total) fields.push(label('Total') + value(total));
  fields.push(`${label('Status')}<table ${table}><tr><td bgcolor="${pill.background}" style="background:${pill.background};color:${pill.color};border-radius:10px;padding:2px 10px;font-size:15px;line-height:1.4;font-weight:bold">${pill.text}</td></tr></table>`);

  const cell = content => `<td width="50%" valign="top" style="padding:8px 16px">${content}</td>`;
  let rows = '';
  for (let i = 0; i < fields.length; i += 2) {
    rows += `<tr>${cell(fields[i])}${cell(fields[i + 1] || '')}</tr>`;
  }
  if (serviceAddress) {
    rows += `<tr><td colspan="2" style="padding:8px 16px">${label('Service address')}${value(serviceAddress)}</td></tr>`;
  }

  return `<table ${table} width="100%" bgcolor="#F6F5F8" style="width:100%;background:#F6F5F8;font-family:Arial,sans-serif">
<tr><td align="center" style="padding:24px">
<table ${table} width="600" bgcolor="#FFFFFF" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:12px;text-align:left">
<tr><td bgcolor="#2E1257" style="background:#2E1257;padding:24px 28px;border-radius:12px 12px 0 0">
<div style="font-size:18px;line-height:1.4;font-weight:bold;color:#FFFFFF">Rose Legacy Home Solutions</div>
<div style="font-size:14px;line-height:1.4;color:#CDBDEB">Invoice ${esc(invoiceNumber)}</div>
</td></tr>
<tr><td style="padding:24px 28px 0">
<table ${table} width="100%" bgcolor="#F6F5F8" style="width:100%;background:#F6F5F8;border:1px solid #E6E3EC;border-radius:10px;border-collapse:separate">
<tr><td style="padding:8px 0"><table ${table} width="100%" style="width:100%">${rows}</table></td></tr>
</table>
</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.6;color:#1C1726;word-break:break-word">${esc(message).replace(/\n/g, '<br>')}</td></tr>
<tr><td style="padding:0 28px 28px">
<div style="border-top:1px solid #E6E3EC;padding-top:16px;font-size:13px;line-height:1.6;color:#6B6578">Rose Legacy Home Solutions · Overland Park, KS · (816) 298-4828<br>The invoice PDF is attached to this email.</div>
</td></tr>
</table>
</td></tr>
</table>`;
}

function buildText({ message, invoiceNumber, invoiceDate, total }) {
  const summary = [`Invoice ${invoiceNumber}`, invoiceDate, total].filter(Boolean).join(' · ');
  return `${message}\n\n${summary}\nRose Legacy Home Solutions · (816) 298-4828`;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const auth = req.headers?.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Not signed in' });

  let userRes;
  try {
    userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
    });
  } catch {
    return res.status(502).json({ error: 'Could not verify your session — try again' });
  }
  if (!userRes.ok) return res.status(401).json({ error: 'Session expired — sign in again' });

  const user = await userRes.json().catch(() => ({}));
  const allowed = (process.env.ALLOWED_SENDER_EMAILS || '')
    .split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) return res.status(500).json({ error: 'Email sending is not configured on the server' });
  const userEmail = String(user?.email || '').trim().toLowerCase();
  if (!userEmail || !allowed.includes(userEmail)) {
    return res.status(403).json({ error: 'This account is not allowed to send invoices' });
  }

  const { to, pdfBase64, invoiceNumber, clientName, total, subject, message, invoiceDate, serviceAddress, status } = req.body || {};
  const recipient = String(to || '').trim();
  if (!EMAIL_RE.test(recipient)) return res.status(400).json({ error: 'Enter a valid email address' });
  if (!pdfBase64 || typeof pdfBase64 !== 'string') return res.status(400).json({ error: 'Missing invoice PDF' });
  if (pdfBase64.length > MAX_PDF_BASE64) return res.status(400).json({ error: 'Invoice PDF is too large to email' });

  const customMessage = typeof message === 'string' ? message.replace(/\r\n/g, '\n') : '';
  if (customMessage.length > MAX_MESSAGE) return res.status(400).json({ error: 'Message is too long' });

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Email is not configured on the server' });

  const number = String(invoiceNumber || '').trim().slice(0, 50) || 'invoice';
  const subjectNumber = number.replace(/[\x00-\x1f\x7f]/g, ' ');
  const fileNumber = number.replace(/[^A-Za-z0-9._-]/g, '_');
  const email = {
    message: customMessage.trim() ? customMessage : defaultMessage({ clientName, invoiceNumber: number, total }),
    invoiceNumber: number,
    invoiceDate: cleanLine(invoiceDate, 40),
    total,
    status,
    serviceAddress: cleanLine(serviceAddress, 200),
  };
  let sendRes;
  try {
    sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        reply_to: REPLY_TO,
        to: [recipient],
        subject: cleanLine(subject, MAX_SUBJECT) || `Invoice ${subjectNumber} — Rose Legacy Home Solutions`,
        html: buildHtml(email),
        text: buildText(email),
        attachments: [{ filename: `invoice-${fileNumber}.pdf`, content: pdfBase64 }],
      }),
    });
  } catch {
    return res.status(502).json({ error: 'Could not reach the email service — try again' });
  }
  const result = await sendRes.json().catch(() => ({}));
  if (!sendRes.ok) return res.status(502).json({ error: result.message || 'Email service rejected the message' });

  return res.status(200).json({ ok: true, id: result.id });
};

module.exports.buildHtml = buildHtml;
module.exports.buildText = buildText;
