const ENDPOINT = 'https://plucklive.com/api/mcp';
const VERSION = '2025-03-26';
const MAX_BYTES = 2_000_000;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function checkMessage(message, id) {
  if (message?.jsonrpc !== '2.0' || message.id !== id) return null;
  if (message.error) throw failure('RPC_ERROR', `MCP error code ${message.error.code ?? 'unknown'}.`);
  if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) {
    throw failure('INVALID_RESPONSE', 'MCP result must be an object.');
  }
  return message.result;
}

async function readResult(response, id) {
  const type = response.headers.get('content-type') ?? '';
  const sse = type.includes('text/event-stream');
  if (!sse && !type.includes('application/json')) {
    throw failure('INVALID_CONTENT_TYPE', 'Expected MCP JSON or event stream.');
  }
  if (!response.body) throw failure('EMPTY_RESPONSE', 'MCP response body is missing.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw failure('RESPONSE_TOO_LARGE', 'MCP response exceeded 2 MB.');
      buffer += decoder.decode(value, { stream: true });
      if (sse) {
        let separator;
        while ((separator = /\r?\n\r?\n/.exec(buffer))) {
          const event = buffer.slice(0, separator.index);
          buffer = buffer.slice(separator.index + separator[0].length);
          const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, '')).join('\n');
          if (!data) continue;
          const result = checkMessage(JSON.parse(data), id);
          if (result) return result;
        }
      }
    }
    if (sse) throw failure('INCOMPLETE_STREAM', 'Stream ended without the requested MCP response.');
    const result = checkMessage(JSON.parse(buffer + decoder.decode()), id);
    if (!result) throw failure('INVALID_RESPONSE', 'MCP response ID does not match the request.');
    return result;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

// Fixed protocol sequence only. There is intentionally no tools/call API or generic RPC entry point.
export async function runMcpDiscovery({ fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new Error('timeoutMs must be an integer from 1 to 60000.');
  }
  const report = {
    schemaVersion: 1, capturedAtUTC: new Date().toISOString(), runtime: process.version,
    endpoint: ENDPOINT, mode: 'mcp-discovery-only', status: 'failed',
    spendingPolicy: { maximumAuthorizedSpendUsd: 0, paymentAttempts: 0, walletUsed: false },
    toolCalls: 0, calls: [], server: null, tools: [],
    limitations: ['Discovery does not establish that any listed tool is free or safe to execute.']
  };
  let sessionId = null;
  async function send(message) {
    const call = { method: message.method, requestedAtUTC: new Date().toISOString(), httpStatus: null, ok: false };
    report.calls.push(call);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;
      if (message.method !== 'initialize') headers['MCP-Protocol-Version'] = VERSION;
      const response = await fetchImpl(ENDPOINT, {
        method: 'POST', headers, body: JSON.stringify(message),
        signal: controller.signal, redirect: 'error', credentials: 'omit'
      });
      call.httpStatus = response.status;
      if (response.status === 402) throw failure('PAYMENT_REQUIRED', 'Payment challenge: stopped without payment or retry.');
      if ([401, 403].includes(response.status)) throw failure('AUTH_REQUIRED', 'Authentication required: stopped without login or retry.');
      if (!response.ok) throw failure('HTTP_ERROR', `HTTP ${response.status}: stopped without retry.`);
      let result = null;
      if (message.id === undefined) {
        if (response.status !== 202) throw failure('INVALID_RESPONSE', 'Expected HTTP 202 for the initialized notification.');
      } else {
        result = await readResult(response, message.id);
      }
      // Session headers stay in memory only and are never included in the report or console output.
      if (message.method === 'initialize') sessionId = response.headers.get('mcp-session-id');
      call.ok = true;
      return result;
    } catch (error) {
      call.error = { code: controller.signal.aborted ? 'TIMEOUT' : error.code ?? 'NETWORK_OR_PARSE_ERROR',
        message: controller.signal.aborted ? 'MCP request timed out; no retry.' :
          error.code ? error.message : 'MCP network or JSON parsing failed; no retry.' };
      throw error;
    } finally {
      clearTimeout(timer);
      call.completedAtUTC = new Date().toISOString();
    }
  }
  try {
    const initialized = await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: VERSION, capabilities: {},
      clientInfo: { name: 'pluck-readonly-starter', version: '1.0.0' }
    } });
    report.server = { protocolVersion: initialized.protocolVersion,
      serverInfo: initialized.serverInfo ?? null, capabilities: initialized.capabilities ?? {} };
    if (initialized.protocolVersion !== VERSION) {
      throw failure('UNSUPPORTED_PROTOCOL', 'Server returned a different protocol version; stopped without renegotiation.');
    }
    if (!initialized.capabilities?.tools) throw failure('NO_TOOLS_CAPABILITY', 'Server did not advertise tool discovery.');
    await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const listed = await send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    if (!Array.isArray(listed.tools) || listed.tools.some(tool => typeof tool?.name !== 'string' ||
      !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema))) {
      throw failure('INVALID_TOOLS', 'Tool discovery returned missing or invalid tool schemas.');
    }
    report.tools = listed.tools.map(({ name, title, description, inputSchema, annotations }) =>
      ({ name, ...(title ? { title } : {}), ...(description ? { description } : {}), inputSchema,
        ...(annotations ? { annotations } : {}) }));
    report.moreToolsAvailable = Boolean(listed.nextCursor);
    report.status = 'ok';
  } catch (error) {
    report.error = { code: error.code ?? report.calls.at(-1)?.error?.code ?? 'MCP_ERROR',
      message: error.code ? error.message : 'MCP discovery failed; see per-call evidence.' };
  }
  report.completedAtUTC = new Date().toISOString();
  return report;
}
