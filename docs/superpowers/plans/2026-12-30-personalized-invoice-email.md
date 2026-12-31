# Personalized Invoice Email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every "Email Invoice" send gets a subject and message that are pre-written from that invoice's data and editable in the modal before sending, delivered in a clean branded HTML email.

**Architecture:**
- `index.html`: the existing email modal gains a Subject input and a Message textarea.
- `app.js`: builds the default subject and message from the invoice when the modal opens, and sends them along with summary fields.
- `api/send-invoice.js`: validates the new fields and renders them into a table-based, Outlook-safe HTML template, plus a plain-text version. Older clients that send no subject or message still work, using the defaults.

**Tech Stack:** Vanilla JS static app, Vercel Node serverless function (CommonJS), Resend REST API, `node --test`.

## Global Constraints

- Keep every existing check in `api/send-invoice.js` exactly, in the same order:
  - auth through Supabase `/auth/v1/user`
  - the `ALLOWED_SENDER_EMAILS` allowlist
  - recipient email validation
  - the PDF size cap
  - the invoice number sanitizing
  - 502 on network errors
- Keep `from` and `reply_to` as they are, and keep all 15 existing tests passing (update their assertions only where the subject or html text intentionally changed).
- All user-provided text rendered in HTML is escaped with the existing `esc()`. Message newlines become `<br>`. No user text is ever placed inside an HTML attribute.
- New limits:
  - `subject`: string, trimmed, control characters replaced by a space, max 150 chars. Empty means the default.
  - `message`: string, `\r\n` normalized to `\n`, max 5000 chars. Empty means the default.
  - `invoiceDate` ≤ 40 chars and `serviceAddress` ≤ 200 chars, both optional strings.
  - `status`: must be `'paid'` or `'due'`; anything else counts as `'due'`.
- Default subject: `Invoice {number} — Rose Legacy Home Solutions`.
- Business details, verbatim:
  - name "Rose Legacy Home Solutions"
  - phone "(816) 298-4828"
  - Zelle "(816) 298-4828", account name "Rose Legacy Home Solutions"
  - location "Overland Park, KS"
- Email colors: header band `#2E1257`, text `#1C1726`, muted `#6B6578`, summary box background `#F6F5F8` with border `#E6E3EC`. Status pill:
  - Paid: background `#E7F4EC`, text `#1C6B43`
  - Due: background `#FBF0DC`, text `#8A5100`
- Email HTML uses tables and inline styles only, no gradients, max width 600px.
- No emoji in the email or in the modal copy.

---

### Task 1: Server template and new fields

**Files:**
- Modify: `api/send-invoice.js`
- Modify: `api/send-invoice.test.js`

**Interfaces:**
- Request body, additions (all optional): `subject: string`, `message: string`, `invoiceDate: string`, `serviceAddress: string`, `status: 'paid' | 'due'`.
- Export for tests: keep `module.exports = handler`. Also attach `module.exports.buildHtml = buildHtml` and `module.exports.buildText = buildText`.

**Behavior:**
- `defaultMessage({ clientName, invoiceNumber, total })` returns:
  ```
  Hello {clientName or "there"},

  Please find attached invoice {number} from Rose Legacy Home Solutions{total ? " for " + total : ""}.

  If you have any questions, just reply to this email or call (816) 298-4828.

  Thank you for your business!
  ```
- `buildHtml({ message, invoiceNumber, invoiceDate, total, status, serviceAddress })` renders:
  1. Outer `<table width="100%">` with background `#F6F5F8`, padding 24px; inner table width 600 (max-width 600px), white, radius 12px.
  2. Header row: background `#2E1257`, padding 24px 28px. "Rose Legacy Home Solutions" in white, 18px bold, and below it "Invoice {number}" in `#CDBDEB`, 14px.
  3. Summary row (padding 24px 28px 0): a box with background `#F6F5F8`, border `1px solid #E6E3EC`, radius 10px, and a 2×2 or 1-row table of label/value pairs:
     - "Invoice" → number
     - "Date" → invoiceDate (omitted if empty)
     - "Total" → total (omitted if empty)
     - "Status" → pill "Paid" or "Payment due"
     - if serviceAddress is set, a full-width row "Service address" → address.

     Labels are 12px muted; values are 15px bold, color `#1C1726`.
  4. Message row (padding 24px 28px): the escaped message with `\n` → `<br>`, 15px, line-height 1.6, color `#1C1726`.
  5. Footer row (padding 0 28px 28px): a divider `1px solid #E6E3EC`, then 13px muted text: "Rose Legacy Home Solutions · Overland Park, KS · (816) 298-4828" and on the next line "The invoice PDF is attached to this email."
- `buildText(...)` returns the message, then a blank line, then "Invoice {number}{ · date}{ · total}", then "Rose Legacy Home Solutions · (816) 298-4828".
- The Resend payload uses `subject` = the sanitized subject or the default, `html` = buildHtml, `text` = buildText, with the attachments unchanged.

- [ ] **Step 1: Write failing tests** in `api/send-invoice.test.js`, reusing the file's existing mocking helpers:
  - With a custom `subject` and `message`, the Resend body uses that subject, its html contains the escaped message with `<br>` for newlines, and its `text` contains the raw message.
  - The subject is capped at 150 chars and control characters become spaces. An empty subject falls back to `Invoice 000123 — Rose Legacy Home Solutions`.
  - A message over 5000 chars is rejected with 400 and the error `Message is too long`, and nothing is sent.
  - `status: 'paid'` renders "Paid"; a missing or invalid status renders "Payment due".
  - HTML injection is escaped: message `<img src=x onerror=alert(1)>` appears escaped, never as a raw `<img`.
  - With no message, the default message text appears, with "Hello there," when there is no client name.
- [ ] **Step 2:** Run `node --test api/*.test.js` and expect the new tests to FAIL.
- [ ] **Step 3:** Implement. Update the old tests' assertions only where the subject or html wording changed.
- [ ] **Step 4:** Run `node --test api/*.test.js` and expect all tests to PASS.
- [ ] **Step 5:** Commit `feat(email): editable subject/message and branded invoice email template`.

### Task 2: Modal fields and personalized defaults

**Files:**
- Modify: `index.html` (email modal, around line 626)
- Modify: `app.js` (email modal handlers, around lines 2056–2140)

**Modal markup**, added after the "Send to" field and following that field's markup and classes:
- A "Subject" field: `<input id="email-subject" type="text" class="field-input" maxlength="150">`.
- A "Message" field: `<textarea id="email-message" class="field-input" rows="11" maxlength="5000">`.
- Below it, a small text button `<button type="button" id="btn-email-reset" class="btn btn-ghost btn-sm">Reset message</button>` and a muted hint "Edit anything before sending. The invoice PDF is attached automatically."

Let the textarea resize vertically. Make sure the modal still fits on a 700px-tall screen: give the modal body `max-height: 90vh; overflow-y: auto` if needed.

**app.js:**
- `firstName(client)`: the first word of the client name, capitalized; '' if none.
- `fmtLongDate(yyyy_mm_dd)`: for example `Dec 23, 2026`; '' if invalid. Parse it as `new Date(d + 'T00:00:00')`.
- `isPaidInvoice(data)`: true if `/paid/i` matches `data.invoice.terms` or the loaded invoice's `payment_status === 'paid'`. Use whatever app.js already tracks for the loaded invoice; if it tracks nothing, use the terms test alone.
- `buildDefaultEmail(data, calc)` returns `{ subject, message }`.
  - subject: `Invoice ${number} — Rose Legacy Home Solutions`
  - message, verbatim template (lines in [] are conditional):
    ```
    Hi {firstName or "there"},

    Thank you for choosing Rose Legacy Home Solutions. Attached is invoice {number}[ for the work at {serviceAddress}][ on {date}].

    [For each line item with a description:]
    - {description}: {currency(line total)}
    Total: {currency(calc.total)}

    [if paid:]  Our records show this invoice as paid. Thank you!
    [else:]     You can pay by Zelle to (816) 298-4828 (Rose Legacy Home Solutions) with no fees, or by cash or check. Please add the invoice number in the memo.

    If you have any questions, just reply to this email or call (816) 298-4828.

    Best regards,
    Rose Legacy Home Solutions
    ```
    Leave out items whose description is empty, and leave out the whole item list if no item has a description. Line total is qty × price formatted with the existing `currency` formatter.
- On modal open, after the existing validation and unsaved-invoice checks pass:
  - fill `#email-subject` and `#email-message` from `buildDefaultEmail`
  - the reset button refills only the message, from `buildDefaultEmail` again.
- On send, add to the existing JSON body:
  - `subject`
  - `message`
  - `invoiceDate: fmtLongDate(data.invoice.date)`
  - `serviceAddress: data.invoice.serviceAddress`
  - `status: isPaidInvoice(data) ? 'paid' : 'due'`

  Keep the current client-side email check, the busy and error handling, and the rest.

- [ ] Step 1: Implement.
- [ ] Step 2: Run `node --check app.js` and `node --test api/*.test.js`.
- [ ] Step 3: Commit `feat(email): personalized, editable subject and message in the email modal`.
