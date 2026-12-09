import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { runPreview, liveOutputLines } from './pluck-preview.mjs';

const usage = 'node src/cli.mjs --url https://plucklive.com/for/skincare --out examples/live-YYYY-MM-DD.json [--timeout-ms 15000]';

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) return console.log(usage);
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    if (!['--url', '--out', '--timeout-ms'].includes(args[i]) || !args[i + 1]
      || values.has(args[i])) throw new Error(usage);
    values.set(args[i], args[i + 1]);
  }
  const url = values.get('--url');
  const output = values.get('--out');
  if (!url || !output) throw new Error(usage);
  const report = await runPreview(url, { timeoutMs: Number(values.get('--timeout-ms') ?? 15000) });
  await mkdir(dirname(output), { recursive: true });
  // Never overwrite a previous capture. Use a new filename for each run.
  const file = await open(output, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(report, null, 2) + '\n'); }
  finally { await file.close(); }
  for (const line of liveOutputLines(report)) console.log(line);
  if (report.status !== 'ok') {
    console.error(JSON.stringify({ status: report.status, errors: report.calls.filter(c => c.error).map(c => c.error) }));
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error.code === 'EEXIST' ? 'Output already exists; choose a new capture filename.' : error.message);
  process.exitCode = 1;
});
