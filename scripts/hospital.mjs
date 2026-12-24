// npm run hospital: everything in one step, without Docker. Starts the private database, creates the hospital when there
// is none yet, builds the website and runs the server. Ctrl+C stops the server; `npm run db:stop` stops the database.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const own = !process.env.DATABASE_URL;
const env = {
  STANDARD_EXPERIMENTS: '1', DATABASE_URL: `postgres://hospital:hospital@127.0.0.1:${process.env.DB_PORT ?? 5436}/hospital`, ...process.env,
};

if (!existsSync(join(ROOT, 'node_modules'))) {
  console.error('The packages are missing. Run this once: npm install');
  process.exit(1);
}

// A second start would only fail on the used port, after rebuilding the website under the running copy: say it first.
const port = Number(process.env.PORT ?? 4310);
const used = await new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});
if (used) {
  // Only a hospital with the triage desk answers here with data; an older Nafis and other programs do not.
  const ours = await fetch(`http://127.0.0.1:${port}/api/ai`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.ok && (r.headers.get('content-type') ?? '').includes('json'), () => false);
  if (ours) {
    console.log(`The hospital is already running. Open http://localhost:${port}`);
    process.exit(0);
  }
  console.error(`Another program uses port ${port}. Stop it, or choose another port first: $env:PORT=4311`);
  process.exit(1);
}

/** Runs one step and waits for it. Stops everything when it fails. */
const step = (name, args) => new Promise((resolve) => {
  console.log(`\n${name}`);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env });
  child.on('close', (code) => {
    if (code === 0) resolve();
    else {
      console.error(`\nStopped at: ${name}`);
      process.exit(code ?? 1);
    }
  });
});

// Ctrl+C reaches the running step too, which then ends by itself.
process.on('SIGINT', () => {});
if (own) await step('1 of 4  The database', ['scripts/local-db.mjs', 'start']);
await step('2 of 4  The hospital (created the first time, then kept)', ['--import', 'tsx', 'src/etl/first-run.ts']);
await step('3 of 4  The website', ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn']);
console.log(`\nOpen http://localhost:${port} when the server says it is ready. Ctrl+C stops it.`);
await step('4 of 4  The server', ['--import', 'tsx', 'src/server/index.ts']);
