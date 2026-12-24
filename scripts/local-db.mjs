// A private PostgreSQL for this project, without Docker: its files live in .database, and it answers on this computer only.
//   node scripts/local-db.mjs start | stop | status
// It uses the programs of an installed PostgreSQL (any version from 14) but never touches that installation's own databases.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = join(ROOT, '.database');
const DATA = join(HOME, 'data');
const PORT = process.env.DB_PORT ?? '5436';
const exe = process.platform === 'win32' ? '.exe' : '';

function binFolder() {
  const places = [];
  if (process.env.PG_BIN) places.push(process.env.PG_BIN);
  for (const base of ['C:/Program Files/PostgreSQL', '/usr/lib/postgresql', '/opt/homebrew/opt', '/usr/local/opt']) {
    if (!existsSync(base)) continue;
    const versions = readdirSync(base).filter((v) => /^(postgresql@)?\d+$/.test(v));
    versions.sort((a, b) => Number(b.replace(/\D/g, '')) - Number(a.replace(/\D/g, '')));
    places.push(...versions.map((v) => join(base, v, 'bin')));
  }
  places.push('/usr/local/bin', '/usr/bin');
  const found = places.find((p) => existsSync(join(p, 'initdb' + exe)));
  if (!found) throw new Error('PostgreSQL was not found. Install it, or set PG_BIN to its bin folder, or use Docker (see README).');
  return found;
}

const bin = binFolder();
const run = (name, args, options = {}) => execFileSync(join(bin, name + exe), args, { stdio: 'pipe', encoding: 'utf8', ...options });
const running = () => {
  try {
    run('pg_ctl', ['status', '-D', DATA]);
    return true;
  } catch {
    return false;
  }
};
const answers = () => {
  try {
    run('pg_isready', ['-h', '127.0.0.1', '-p', PORT, '-U', 'hospital']);
    return true;
  } catch {
    return false;
  }
};

async function start() {
  if (!existsSync(join(DATA, 'PG_VERSION'))) {
    mkdirSync(HOME, { recursive: true });
    // The development password of docker-compose.yml. The server listens on 127.0.0.1 only.
    const secret = join(HOME, 'first-password.txt');
    writeFileSync(secret, 'hospital\n');
    try {
      run('initdb', ['-D', DATA, '-U', 'hospital', '--pwfile', secret, '--auth', 'scram-sha-256', '--encoding', 'UTF8', '--locale', 'C']);
    } finally {
      rmSync(secret, { force: true });
    }
    console.log('Created a private database in .database');
  }
  if (!running()) {
    const log = openSync(join(HOME, 'server.log'), 'a');
    const settings = ['-D', DATA, '-p', PORT, '-h', '127.0.0.1', '-c', 'shared_buffers=128MB', '-c', 'max_connections=20'];
    if (process.platform !== 'win32') settings.push('-k', HOME);
    const child = spawn(join(bin, 'postgres' + exe), settings, { detached: true, stdio: ['ignore', log, log], windowsHide: true });
    child.unref();
  }
  for (let i = 0; i < 60 && !answers(); i++) await new Promise((r) => setTimeout(r, 250));
  if (!answers()) throw new Error('The database did not start. See .database/server.log');
  const env = { ...process.env, PGPASSWORD: 'hospital' };
  const at = ['-h', '127.0.0.1', '-p', PORT, '-U', 'hospital'];
  if (run('psql', [...at, '-d', 'postgres', '-Atc', "SELECT 1 FROM pg_database WHERE datname = 'hospital'"], { env }).trim() !== '1') {
    run('createdb', [...at, 'hospital'], { env });
  }
  console.log(`The database is ready on port ${PORT}.`);
}

const command = process.argv[2];
try {
  if (command === 'start') await start();
  else if (command === 'stop') console.log(running() ? run('pg_ctl', ['stop', '-D', DATA, '-m', 'fast']).trim() : 'The database is not running.');
  else if (command === 'status') console.log(running() ? `running on port ${PORT}` : 'stopped');
  else throw new Error('Use: node scripts/local-db.mjs start | stop | status');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
