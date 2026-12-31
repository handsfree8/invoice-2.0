const test = require('node:test');
const assert = require('node:assert');
const handler = require('./send-invoice.js');

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
const goodBody = {
  to: 'client@example.com',
  pdfBase64: Buffer.from('%PDF-1.4 fake').toString('base64'),
  invoiceNumber: 'INV-1001',
  clientName: 'Jane <Doe>',
  total: '$1,250.00',
};
function req(over = {}) {
  return { method: 'POST', headers: { authorization: 'Bearer tok' }, body: { ...goodBody }, ...over };
}
function mockFetch({ authOk = true, resendOk = true, throwOn = null, userEmail = 'owner@example.com' } = {}) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    if (throwOn && url.includes(throwOn)) throw new TypeError('fetch failed');
    if (url.endsWith('/auth/v1/user')) {
      return { ok: authOk, status: authOk ? 200 : 401, json: async () => ({ id: 'u1', email: userEmail }) };
    }
    return { ok: resendOk, status: resendOk ? 200 : 422, json: async () => (resendOk ? { id: 'em_1' } : { message: 'bad' }) };
  };
  return calls;
}

test.beforeEach(() => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.ALLOWED_SENDER_EMAILS = 'Owner@Example.com, other@example.com';
});

test('rejects non-POST', async () => {
  const res = mockRes(); mockFetch();
  await handler(req({ method: 'GET' }), res);
  assert.strictEqual(res.statusCode, 405);
});

test('rejects missing bearer token', async () => {
  const res = mockRes(); mockFetch();
  await handler(req({ headers: {} }), res);
  assert.strictEqual(res.statusCode, 401);
});

test('rejects invalid session', async () => {
  const res = mockRes(); const calls = mockFetch({ authOk: false });
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(calls.find(c => c.url === 'https://api.resend.com/emails'), undefined, 'Resend not called');
});

test('rejects bad email', async () => {
  const res = mockRes(); mockFetch();
  await handler(req({ body: { ...goodBody, to: 'not-an-email' } }), res);
  assert.strictEqual(res.statusCode, 400);
});

test('rejects missing pdf', async () => {
  const res = mockRes(); mockFetch();
  await handler(req({ body: { ...goodBody, pdfBase64: '' } }), res);
  assert.strictEqual(res.statusCode, 400);
});

test('rejects oversized pdf', async () => {
  const res = mockRes(); mockFetch();
  await handler(req({ body: { ...goodBody, pdfBase64: 'A'.repeat(3_500_001) } }), res);
  assert.strictEqual(res.statusCode, 400);
});

test('500 when RESEND_API_KEY missing', async () => {
  delete process.env.RESEND_API_KEY;
  const res = mockRes(); mockFetch();
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 500);
});

test('sends via Resend with attachment, from, reply_to, escaped html', async () => {
  const res = mockRes(); const calls = mockFetch();
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(res.body, { ok: true, id: 'em_1' });
  const send = calls.find(c => c.url === 'https://api.resend.com/emails');
  assert.ok(send, 'called Resend');
  assert.strictEqual(send.opts.headers.Authorization, 'Bearer test-key');
  const payload = JSON.parse(send.opts.body);
  assert.strictEqual(payload.from, 'Rose Legacy Home Solutions <no-reply@roselegacyhs.com>');
  assert.strictEqual(payload.reply_to, 'roselegacyhs@icloud.com');
  assert.deepStrictEqual(payload.to, ['client@example.com']);
  assert.strictEqual(payload.subject, 'Invoice INV-1001 — Rose Legacy Home Solutions');
  assert.strictEqual(payload.attachments[0].filename, 'invoice-INV-1001.pdf');
  assert.strictEqual(payload.attachments[0].content, goodBody.pdfBase64);
  assert.ok(payload.html.includes('Jane &lt;Doe&gt;'));
  assert.ok(!payload.html.includes('<Doe>'));
  assert.ok(payload.html.includes('$1,250.00'));
});

test('502 when Resend fails', async () => {
  const res = mockRes(); mockFetch({ resendOk: false });
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 502);
});

test('502 JSON when Supabase session check throws', async () => {
  const res = mockRes(); mockFetch({ throwOn: '/auth/v1/user' });
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 502);
  assert.deepStrictEqual(res.body, { error: 'Could not verify your session — try again' });
});

test('502 JSON when Resend fetch throws', async () => {
  const res = mockRes(); mockFetch({ throwOn: 'api.resend.com' });
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 502);
  assert.deepStrictEqual(res.body, { error: 'Could not reach the email service — try again' });
});

test('sanitizes invoice number in filename and subject', async () => {
  const res = mockRes(); const calls = mockFetch();
  await handler(req({ body: { ...goodBody, invoiceNumber: 'INV/../x"\nA' } }), res);
  assert.strictEqual(res.statusCode, 200);
  const payload = JSON.parse(calls.find(c => c.url === 'https://api.resend.com/emails').opts.body);
  assert.strictEqual(payload.attachments[0].filename, 'invoice-INV_.._x__A.pdf');
  assert.ok(!payload.subject.includes('\n'), 'subject has no newline');
});

test('caps invoice number at 50 chars', async () => {
  const res = mockRes(); const calls = mockFetch();
  const long = 'A'.repeat(80);
  await handler(req({ body: { ...goodBody, invoiceNumber: long } }), res);
  const payload = JSON.parse(calls.find(c => c.url === 'https://api.resend.com/emails').opts.body);
  assert.strictEqual(payload.attachments[0].filename, `invoice-${'A'.repeat(50)}.pdf`);
  assert.strictEqual(payload.subject, `Invoice ${'A'.repeat(50)} — Rose Legacy Home Solutions`);
});

test('403 when signed-in user is not on the sender allowlist', async () => {
  const res = mockRes(); const calls = mockFetch({ userEmail: 'stranger@example.com' });
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 403);
  assert.deepStrictEqual(res.body, { error: 'This account is not allowed to send invoices' });
  assert.strictEqual(calls.find(c => c.url === 'https://api.resend.com/emails'), undefined, 'Resend not called');
});

test('500 and never sends when ALLOWED_SENDER_EMAILS is unset', async () => {
  delete process.env.ALLOWED_SENDER_EMAILS;
  const res = mockRes(); const calls = mockFetch();
  await handler(req(), res);
  assert.strictEqual(res.statusCode, 500);
  assert.deepStrictEqual(res.body, { error: 'Email sending is not configured on the server' });
  assert.strictEqual(calls.find(c => c.url === 'https://api.resend.com/emails'), undefined, 'Resend not called');
});

// Sends a request with body overrides and returns the response plus the Resend payload (if any).
async function send(over = {}) {
  const res = mockRes(); const calls = mockFetch();
  await handler(req({ body: { ...goodBody, ...over } }), res);
  const call = calls.find(c => c.url === 'https://api.resend.com/emails');
  return { res, payload: call ? JSON.parse(call.opts.body) : null };
}

test('uses custom subject and message in subject, html and text', async () => {
  const { res, payload } = await send({ subject: '  Your roof repair  ', message: 'Hi Jane,\r\nThanks & see you.\nBye' });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(payload.subject, 'Your roof repair');
  assert.ok(payload.html.includes('Hi Jane,<br>Thanks &amp; see you.<br>Bye'));
  assert.ok(payload.text.startsWith('Hi Jane,\nThanks & see you.\nBye\n\n'));
});

test('caps subject at 150 chars and replaces control characters', async () => {
  const { payload } = await send({ subject: 'A\r\nBcc:\tx\u0000y' });
  assert.strictEqual(payload.subject, 'A  Bcc: x y');
  const long = await send({ subject: 'S'.repeat(200) });
  assert.strictEqual(long.payload.subject, 'S'.repeat(150));
});

test('empty or non-string subject falls back to the default', async () => {
  for (const subject of ['', '   ', '\n\t', 42]) {
    const { payload } = await send({ invoiceNumber: '000123', subject });
    assert.strictEqual(payload.subject, 'Invoice 000123 — Rose Legacy Home Solutions');
  }
});

test('rejects a message over 5000 chars and sends nothing', async () => {
  const { res, payload } = await send({ message: 'm'.repeat(5001) });
  assert.strictEqual(res.statusCode, 400);
  assert.deepStrictEqual(res.body, { error: 'Message is too long' });
  assert.strictEqual(payload, null);
});

test('accepts 5000 chars counted after CRLF normalization', async () => {
  const { res } = await send({ message: 'a\r\n'.repeat(2500) });
  assert.strictEqual(res.statusCode, 200);
});

test('status pill is Paid only for paid', async () => {
  const paid = await send({ status: 'paid' });
  assert.ok(paid.payload.html.includes('>Paid<'));
  assert.ok(!paid.payload.html.includes('Payment due'));
  for (const status of [undefined, 'due', 'PAID', 'nope']) {
    const { payload } = await send({ status });
    assert.ok(payload.html.includes('>Payment due<'));
    assert.ok(!payload.html.includes('>Paid<'));
  }
});

test('escapes HTML in message and summary fields', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const { payload } = await send({ message: evil, invoiceDate: '<b>d', serviceAddress: '<i>a', total: '<u>t' });
  assert.ok(payload.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  for (const raw of ['<img', '<b>', '<i>', '<u>']) assert.ok(!payload.html.includes(raw), raw);
});

test('default message is used when none is given', async () => {
  const { payload } = await send({ clientName: '', total: '', message: '  \n ' });
  assert.ok(payload.text.startsWith([
    'Hello there,', '',
    'Please find attached invoice INV-1001 from Rose Legacy Home Solutions.', '',
    'If you have any questions, just reply to this email or call (816) 298-4828.', '',
    'Thank you for your business!',
  ].join('\n') + '\n\n'));
  assert.ok(payload.html.includes('Hello there,<br>'));
  const named = await send({ clientName: 'Sam' });
  assert.ok(named.payload.text.startsWith('Hello Sam,\n'));
  assert.ok(named.payload.text.includes('from Rose Legacy Home Solutions for $1,250.00.'));
});

test('renders date and service address when given, omits them when empty', async () => {
  const full = await send({ invoiceDate: 'D'.repeat(60), serviceAddress: 'S'.repeat(250), message: 'hi' });
  assert.ok(full.payload.html.includes(`>${'D'.repeat(40)}<`));
  assert.ok(full.payload.html.includes(`>${'S'.repeat(200)}<`));
  assert.ok(full.payload.html.includes('Service address'));
  assert.strictEqual(full.payload.text,
    `hi\n\nInvoice INV-1001 · ${'D'.repeat(40)} · $1,250.00\nRose Legacy Home Solutions · (816) 298-4828`);
  const bare = await send({ total: '', message: 'hi' });
  for (const label of ['>Date<', '>Total<', 'Service address']) assert.ok(!bare.payload.html.includes(label), label);
  assert.strictEqual(bare.payload.text, 'hi\n\nInvoice INV-1001\nRose Legacy Home Solutions · (816) 298-4828');
});

test('exports the builders, and the email has no gradients', () => {
  const data = { message: 'x', invoiceNumber: '1', invoiceDate: '', total: '', status: 'due', serviceAddress: '' };
  const html = handler.buildHtml(data);
  assert.ok(html.includes('max-width:600px'));
  assert.ok(!html.includes('gradient'));
  assert.ok(handler.buildText(data).startsWith('x\n\nInvoice 1\n'));
});
