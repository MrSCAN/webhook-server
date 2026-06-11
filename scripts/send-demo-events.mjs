#!/usr/bin/env node
// Send a batch of realistic-looking requests so you can verify the dashboard
// renders different shapes correctly.
//
// Usage:
//   node scripts/send-demo-events.mjs <url> [count]

import crypto from 'node:crypto';

const url = process.argv[2];
const count = Number(process.argv[3] || 6);
if (!url) {
  console.error('Usage: node scripts/send-demo-events.mjs <url> [count]');
  process.exit(1);
}

const samples = [
  {
    method: 'POST',
    contentType: 'application/json',
    body: () => ({
      id: crypto.randomUUID(),
      type: 'order.created',
      data: {
        orderId: 'ord_' + crypto.randomBytes(6).toString('hex'),
        items: [{ sku: 'WIDGET-42', qty: 2, price: 19.99 }],
        total: 44.48,
        currency: 'USD',
      },
    }),
  },
  {
    method: 'POST',
    contentType: 'application/json',
    body: () => ({
      id: crypto.randomUUID(),
      type: 'payment.succeeded',
      data: {
        paymentId: 'pi_' + crypto.randomBytes(8).toString('hex'),
        amount: Math.floor(Math.random() * 50000) + 100,
        currency: 'USD',
      },
    }),
  },
  {
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded',
    body: () =>
      new URLSearchParams({
        event_name: 'user.signup',
        user_id: 'usr_' + crypto.randomBytes(4).toString('hex'),
        email: `user${Math.floor(Math.random() * 9999)}@example.com`,
      }).toString(),
  },
  {
    method: 'GET',
    body: null,
    queryParams: () => `?source=test&id=${crypto.randomUUID()}`,
  },
  {
    method: 'PUT',
    contentType: 'text/plain',
    body: () => `plain text body received at ${new Date().toISOString()}`,
  },
  {
    method: 'DELETE',
    body: null,
    queryParams: () => `?resource=${crypto.randomBytes(3).toString('hex')}`,
  },
];

async function send(s) {
  const headers = {};
  let body;
  if (s.body !== null && s.body !== undefined) {
    const v = s.body();
    body = typeof v === 'string' ? v : JSON.stringify(v);
    if (s.contentType) headers['content-type'] = s.contentType;
  }
  const q = s.queryParams ? s.queryParams() : '';
  const target = url + q;
  const t0 = Date.now();
  const res = await fetch(target, { method: s.method, headers, body });
  const ms = Date.now() - t0;
  await res.text();
  console.log(`${res.status} ${s.method.padEnd(6)} ${target}  (${ms} ms)`);
}

console.log(`Sending ${count} demo request(s) to ${url}\n`);
for (let i = 0; i < count; i++) {
  const s = samples[i % samples.length];
  await send(s);
  if (i < count - 1) await new Promise((r) => setTimeout(r, 250));
}
