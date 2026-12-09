import test from 'node:test';
import assert from 'node:assert/strict';
import { runMcpDiscovery } from '../src/mcp-discovery.mjs';

const init = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } };
const tool = { name: 'example', description: 'Metadata only', inputSchema: { type: 'object', properties: {} } };
const rpc = (id, result, headers = {}) => Response.json({ jsonrpc: '2.0', id, result }, { headers });

test('MCP discovery uses only initialize/initialized/list and keeps session headers out of evidence', async () => {
  const requests = [];
  const report = await runMcpDiscovery({ fetchImpl: async (url, options) => {
    requests.push({ url, options, message: JSON.parse(options.body) });
    if (requests.length === 1) return rpc(1, init, { 'mcp-session-id': 'ephemeral-test-value' });
    if (requests.length === 2) return new Response(null, { status: 202 });
    return rpc(2, { tools: [tool] });
  } });
  assert.equal(report.status, 'ok');
  assert.deepEqual(requests.map(r => r.message.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.ok(requests.every(r => r.url === 'https://plucklive.com/api/mcp' && r.options.method === 'POST'));
  assert.ok(requests.every(r => r.options.redirect === 'error' && r.options.credentials === 'omit'));
  assert.deepEqual(requests[0].message.params.capabilities, {});
  assert.equal(requests[1].options.headers['Mcp-Session-Id'], 'ephemeral-test-value');
  assert.equal(JSON.stringify(report).includes('ephemeral-test-value'), false);
  assert.ok(requests.every(r => !('Authorization' in r.options.headers)));
  assert.deepEqual(report.tools, [tool]);
  assert.equal(report.toolCalls, 0);
});

test('MCP payment or authentication challenges stop with one request and no retry', async () => {
  for (const status of [402, 401, 403]) {
    let requests = 0;
    const report = await runMcpDiscovery({ fetchImpl: async () => {
      requests += 1;
      return new Response('blocked', { status });
    } });
    assert.equal(requests, 1);
    assert.equal(report.status, 'failed');
    assert.equal(report.error.code, status === 402 ? 'PAYMENT_REQUIRED' : 'AUTH_REQUIRED');
    assert.equal(report.spendingPolicy.paymentAttempts, 0);
  }
});

test('MCP SSE parser accepts split CRLF events and cancels after the matching response', async () => {
  let requests = 0, cancelled = false;
  const report = await runMcpDiscovery({ fetchImpl: async () => {
    requests += 1;
    if (requests === 1) return rpc(1, init);
    if (requests === 2) return new Response(null, { status: 202 });
    const body = `: keepalive\r\n\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [tool] } })}\r\n\r\n`;
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(body.slice(0, 17)));
      controller.enqueue(new TextEncoder().encode(body.slice(17)));
    }, cancel() { cancelled = true; } });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  assert.equal(report.status, 'ok');
  assert.equal(cancelled, true);
  assert.equal(report.tools[0].name, 'example');
});

test('MCP timeout and unsupported protocol stop before tool discovery', async () => {
  const timed = await runMcpDiscovery({ timeoutMs: 10, fetchImpl: async (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) });
  assert.equal(timed.calls.length, 1);
  assert.equal(timed.error.code, 'TIMEOUT');
  const version = await runMcpDiscovery({ fetchImpl: async () => rpc(1, { ...init, protocolVersion: 'unknown' }) });
  assert.equal(version.calls.length, 1);
  assert.equal(version.error.code, 'UNSUPPORTED_PROTOCOL');
});

test('MCP errors and incomplete schemas remain failures without tool execution', async () => {
  let count = 0;
  const invalid = await runMcpDiscovery({ fetchImpl: async () => {
    count += 1;
    return count === 1 ? rpc(1, init) : count === 2 ? new Response(null, { status: 202 }) : rpc(2, { tools: [{ name: 'missing-schema' }] });
  } });
  assert.equal(invalid.error.code, 'INVALID_TOOLS');
  assert.equal(invalid.toolCalls, 0);
  const error = await runMcpDiscovery({ fetchImpl: async () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'failed' } }) });
  assert.equal(error.error.code, 'RPC_ERROR');
  assert.equal(error.calls.length, 1);
});
