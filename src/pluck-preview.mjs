// Only these two observed, unauthenticated preview paths are reachable.
const ORIGIN = 'https://plucklive.com';
const PATHS = Object.freeze({
  markdown: '/api/v1/url-markdown',
  product: '/api/v1/shopify-extract',
});

export function validateSource(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Use a public HTTPS source URL without embedded credentials.');
  }
  url.hash = '';
  return url.href;
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

async function readJson(response, maxBytes) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    throw fail('INVALID_CONTENT_TYPE', 'Expected a JSON preview response.');
  }
  if (!response.body) throw fail('EMPTY_BODY', 'Preview response has no body.');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw fail('RESPONSE_TOO_LARGE', `Response exceeded ${maxBytes} bytes.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail('INVALID_JSON', 'Preview response was not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw fail('INVALID_SCHEMA', 'Expected a JSON object; raw scalar/array was rejected.');
  }
  return parsed;
}

export async function fetchPreview(kind, sourceUrl, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  maxBytes = 2_000_000,
} = {}) {
  if (!Object.hasOwn(PATHS, kind)) throw new Error('Endpoint is not on the free-preview allowlist.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new Error('timeoutMs must be an integer from 1 to 60000.');
  }
  const requestUrl = new URL(PATHS[kind], ORIGIN);
  requestUrl.searchParams.set('url', validateSource(sourceUrl));
  const record = {
    kind, requestUrl: requestUrl.href, requestedAtUTC: new Date().toISOString(),
    httpStatus: null, ok: false,
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(requestUrl.href, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'application/json' }, signal: controller.signal,
    });
    record.httpStatus = response.status;
    if (response.status === 402) {
      throw fail('PAYMENT_REQUIRED', 'Stopped: payment requested. No signing, retry, or paid fallback.');
    }
    if (!response.ok) throw fail('HTTP_ERROR', `Preview returned HTTP ${response.status}.`);
    record.response = await readJson(response, maxBytes);
    record.ok = true;
  } catch (error) {
    const code = controller.signal.aborted ? 'TIMEOUT' : (error.code ?? 'NETWORK_ERROR');
    record.error = {
      code,
      message: code === 'TIMEOUT' ? `Request timed out after ${timeoutMs} ms.`
        : error.code ? error.message : 'Network request failed; no retry or paid fallback was attempted.',
    };
  } finally {
    clearTimeout(timeout);
    record.completedAtUTC = new Date().toISOString();
  }
  return record;
}

const textOrNull = value => typeof value === 'string' && value.trim() ? value : null;

export function interpretPreview(markdown, product) {
  const warnings = ['All preview values are unverified. Confirm facts against the original source.'];
  const price = typeof product?.priceUsd === 'number' && Number.isFinite(product.priceUsd)
    ? product.priceUsd : null;
  if (!textOrNull(markdown?.markdown)) warnings.push('Markdown text is missing or malformed.');
  if (!textOrNull(product?.title)) warnings.push('Product title is missing or malformed.');
  if (price === null) warnings.push('A numeric product price is missing; no price was invented.');
  else if (price <= 0) warnings.push('Zero/nonpositive preview price may be a placeholder; it does not prove a free product.');
  else warnings.push('The positive preview price is only API-reported, not a verified live price.');
  if (!Array.isArray(product?.variants)) warnings.push('Variants are missing or malformed.');
  return {
    markdown: { reportedTitle: textOrNull(markdown?.title), text: textOrNull(markdown?.markdown) },
    product: {
      reportedTitle: textOrNull(product?.title), reportedBrand: textOrNull(product?.brand),
      price: { reportedValue: price, reportedCurrency: textOrNull(product?.currency),
        verifiedValue: null, status: 'unverified-preview' },
      // Raw variants, stock flags and any provider estimates remain in calls[].response.
      verifiedStock: null,
    },
    incomplete: !textOrNull(markdown?.markdown) || !textOrNull(product?.title)
      || price === null || !Array.isArray(product?.variants),
    warnings,
  };
}

export async function runPreview(sourceUrl, options = {}) {
  const source = validateSource(sourceUrl);
  const report = {
    schemaVersion: 1, capturedAtUTC: new Date().toISOString(), runtime: process.version,
    sourceUrl: source, mode: 'free-preview-only',
    spendingPolicy: { maximumAuthorizedSpendUsd: 0, paymentAttempts: 0, walletUsed: false },
    calls: [], status: 'failed',
  };
  // Sequential: a payment challenge or failure stops before the next endpoint.
  for (const kind of ['markdown', 'product']) {
    const call = await fetchPreview(kind, source, options);
    report.calls.push(call);
    if (!call.ok) return report;
  }
  report.interpretation = interpretPreview(report.calls[0].response, report.calls[1].response);
  report.status = report.interpretation.incomplete ? 'incomplete' : 'ok';
  return report;
}

export function liveOutputLines(report) {
  const markdown = report.calls.find(call => call.kind === 'markdown');
  const product = report.calls.find(call => call.kind === 'product');
  return [
    JSON.stringify({ endpoint: 'url-markdown', httpStatus: markdown?.httpStatus ?? null,
      title: markdown?.response?.title ?? null }),
    JSON.stringify({ endpoint: 'shopify-extract', httpStatus: product?.httpStatus ?? null,
      title: product?.response?.title ?? null }),
    JSON.stringify({ markdownWordCount: markdown?.response?.wordCount ?? null,
      reportedPriceUsd: product?.response?.priceUsd ?? null,
      reportedCurrency: product?.response?.currency ?? null,
      priceStatus: 'unverified-preview', runStatus: report.status }),
  ];
}
