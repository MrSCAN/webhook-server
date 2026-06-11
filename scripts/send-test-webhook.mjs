#!/usr/bin/env node
// Send a plain HTTP request to the webhook sink — like curl, but with JSON
// defaults so you can confirm the dashboard renders it correctly.
//
// Usage:
//   node scripts/send-test-webhook.mjs <url> [options]
//
// Options:
//   --method <GET|POST|PUT|PATCH|DELETE>   default POST
//   --type <string>                        default test.event (only used with default JSON body)
//   --id <string>                          default random UUID
//   --data <json-string>                   default { hello: "world" }
//   --file <path>                          send the file's contents as the raw body
//   --content-type <mime>                  override Content-Type
//   --header <Key:Value>                   add a custom header (repeatable)
//   --query <key=value>                    append a query-string param (repeatable)
//   --quiet                                only print the response

import { argv, env, exit } from 'node:process';
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';

function parseArgs(argv) {
  const out = { _: [], headers: [], query: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
    } else {
      if (key === 'header') out.headers.push(next);
      else if (key === 'query') out.query.push(next);
      else out[key] = next;
      i++;
    }
  }
  return out;
}

function fail(msg) {
  console.error('error:', msg);
  exit(1);
}

const args = parseArgs(argv);
const target = args._[0];
if (!target) fail('first positional argument must be the webhook URL');

let body;
let contentType = args['content-type'] || 'application/json';

if (args.file) {
  try {
    body = await readFile(args.file);
  } catch (e) { fail(`failed to read --file ${args.file}: ${e.message}`); }
  if (!args['content-type']) contentType = 'application/octet-stream';
} else if (args.data && args.method && /^(GET|HEAD)$/i.test(args.method)) {
  body = undefined;
} else {
  let data = { hello: 'world' };
  if (args.data) {
    try { data = JSON.parse(args.data); }
    catch (e) { fail(`--data must be valid JSON: ${e.message}`); }
  }
  const payload = {
    id: args.id || crypto.randomUUID(),
    type: args.type || 'test.event',
    data,
  };
  body = JSON.stringify(payload);
}

const method = (args.method || 'POST').toUpperCase();
if (method === 'GET' || method === 'HEAD') body = undefined;

const url = new URL(target);
for (const q of args.query) {
  const eq = q.indexOf('=');
  if (eq < 0) continue;
  url.searchParams.append(q.slice(0, eq), q.slice(eq + 1));
}

const headers = {};
if (body !== undefined) headers['content-type'] = contentType;
for (const h of args.headers) {
  const colon = h.indexOf(':');
  if (colon < 0) continue;
  headers[h.slice(0, colon).trim().toLowerCase()] = h.slice(colon + 1).trim();
}

if (!args.quiet) {
  console.error(`${method} ${url.href}`);
  if (body !== undefined) {
    const preview = typeof body === 'string' ? body : `<${body.byteLength} bytes>`;
    console.error(`  body: ${preview.length > 200 ? preview.slice(0, 200) + '…' : preview}`);
  }
}

const t0 = Date.now();
let res;
try {
  res = await fetch(url, { method, headers, body });
} catch (e) {
  fail(`request failed: ${e.message}`);
}
const ms = Date.now() - t0;
const text = await res.text();
console.log(`Status: ${res.status} (${ms} ms)`);
console.log(`Body: ${text}`);
exit(res.ok ? 0 : 1);
