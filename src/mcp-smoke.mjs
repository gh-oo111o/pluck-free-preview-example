import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { runMcpDiscovery } from './mcp-discovery.mjs';

const usage = 'node src/mcp-smoke.mjs --out examples/mcp-discovery-YYYY-MM-DD.json';
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') return console.log(usage);
  if (args.length !== 2 || args[0] !== '--out' || !args[1]) throw new Error(usage);
  await mkdir(dirname(args[1]), { recursive: true });
  // Reserve the output first so an existing capture causes no network requests.
  const file = await open(args[1], 'wx', 0o600);
  let report;
  try {
    report = await runMcpDiscovery();
    await file.writeFile(JSON.stringify(report, null, 2) + '\n');
  } finally { await file.close(); }
  for (const call of report.calls) console.log(JSON.stringify({ method: call.method, httpStatus: call.httpStatus, ok: call.ok }));
  console.log(JSON.stringify({ status: report.status, toolsListed: report.tools.length, toolCalls: report.toolCalls, paymentAttempts: 0 }));
  if (report.status !== 'ok') {
    console.error(JSON.stringify(report.error));
    process.exitCode = 1;
  }
}
main().catch(error => {
  console.error(error.code === 'EEXIST' ? 'Output already exists; choose a new capture filename.' : error.message);
  process.exitCode = 1;
});
