import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPreview, runPreview, interpretPreview } from '../src/pluck-preview.mjs';

const source = 'https://plucklive.com/for/skincare';
const json = data => Response.json(data);

test('402 stops the workflow after one allowlisted request without payment or retry', async () => {
  const requests = [];
  const report = await runPreview(source, { fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return new Response('payment required', { status: 402 });
  } });
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).pathname, '/api/v1/url-markdown');
  assert.deepEqual(requests[0].options.headers, { Accept: 'application/json' });
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(report.calls[0].error.code, 'PAYMENT_REQUIRED');
  assert.equal(report.spendingPolicy.paymentAttempts, 0);
  assert.equal(report.status, 'failed');
});

test('network failure is recorded and does not try the second endpoint', async () => {
  let count = 0;
  const report = await runPreview(source, { fetchImpl: async () => {
    count += 1;
    throw new TypeError('connection unavailable');
  } });
  assert.equal(count, 1);
  assert.equal(report.calls[0].httpStatus, null);
  assert.equal(report.calls[0].error.code, 'NETWORK_ERROR');
});

test('deadline aborts a stalled fetch and records timeout', async () => {
  const report = await runPreview(source, { timeoutMs: 10,
    fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }) });
  assert.equal(report.calls[0].error.code, 'TIMEOUT');
  assert.equal(report.calls.length, 1);
});

test('incomplete JSON objects retain raw values and never invent a verified price', async () => {
  const responses = [{ title: 'A page', markdown: 'A preview' }, { title: 'Preview', priceUsd: 0, currency: 'USD' }];
  let index = 0;
  const report = await runPreview(source, { fetchImpl: async () => json(responses[index++]) });
  assert.deepEqual(report.calls[1].response, responses[1]);
  assert.equal(report.status, 'incomplete');
  assert.equal(report.interpretation.product.price.reportedValue, 0);
  assert.equal(report.interpretation.product.price.verifiedValue, null);
  assert.ok(report.interpretation.warnings.some(w => w.includes('placeholder')));
  const missing = interpretPreview({}, {});
  assert.equal(missing.product.price.reportedValue, null);
  assert.equal(missing.product.reportedTitle, null);
  const positive = interpretPreview({ markdown: 'text' }, { title: 'A', priceUsd: 12, variants: [] });
  assert.equal(positive.product.price.reportedValue, 12);
  assert.equal(positive.product.price.verifiedValue, null);
});

test('malformed JSON and oversized responses fail with explicit evidence', async () => {
  const invalid = await fetchPreview('markdown', source, { fetchImpl: async () =>
    new Response('{not-json}', { headers: { 'Content-Type': 'application/json' } }) });
  assert.equal(invalid.httpStatus, 200);
  assert.equal(invalid.error.code, 'INVALID_JSON');
  const huge = await fetchPreview('markdown', source, { maxBytes: 10, fetchImpl: async () => json({ markdown: 'x'.repeat(100) }) });
  assert.equal(huge.error.code, 'RESPONSE_TOO_LARGE');
});

test('paid paths and credential-bearing or non-HTTPS input are rejected before any request', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return json({}); };
  await assert.rejects(fetchPreview('/api/x402/url-markdown', source, { fetchImpl }), /allowlist/);
  await assert.rejects(runPreview('https://user:secret@example.com/', { fetchImpl }), /credentials/);
  await assert.rejects(runPreview('http://example.com/', { fetchImpl }), /HTTPS/);
  assert.equal(called, false);
});
