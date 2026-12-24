// Runs all tests in independent parts at the same time, which takes about as long as the longest part.
// It fails when a test failed, and also when a test ran in no part or was skipped (then the database is not running).
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const SLOW = ['traffic.test.ts', 'life.test.ts'];
// These share the database, so they stay together and run one after another.
const DATABASE = ['server.test.ts', 'persistence.test.ts', 'ui-database.test.ts', 'ui-lists.test.ts', 'triage-db.test.ts', 'practice.test.ts'];
const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
const path = (f) => `tests/${f}`;
const parts = [
  // A part is chosen by words in the test names; a test that no part runs is reported below.
  { name: 'traffic, clock speed 1 and 10', args: [path('traffic.test.ts'), '-t', 'clock speed (1|10),'] },
  { name: 'traffic, clock speed 30 and 60', args: [path('traffic.test.ts'), '-t', 'clock speed (30|60),'] },
  { name: 'traffic, the rest', args: [path('traffic.test.ts'), '-t', '^(?!.*clock speed)'] },
  { name: 'life, floor by floor', args: [path('life.test.ts'), '-t', 'floor \\d:'] },
  { name: 'life, the rest', args: [path('life.test.ts'), '-t', '^(?!.*floor \\d:)'] },
  { name: 'database', args: [...DATABASE.filter((f) => files.includes(f)).map(path), '--maxWorkers=1'] },
  { name: 'everything else', args: files.filter((f) => !SLOW.includes(f) && !DATABASE.includes(f)).map(path) },
];

const dir = mkdtempSync(join(tmpdir(), 'nafis-tests-'));
const started = Date.now();
const runs = await Promise.all(parts.map((part, i) => new Promise((resolve) => {
  const out = join(dir, `${i}.json`);
  const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...part.args, '--reporter=json', `--outputFile=${out}`], { stdio: 'ignore' });
  child.on('close', () => {
    const report = JSON.parse(readFileSync(out, 'utf8'));
    console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${part.name}: ${report.numPassedTests} passed, ${report.numFailedTests} failed`);
    resolve(report);
  });
})));
rmSync(dir, { recursive: true });

const status = new Map();
let failed = false;
for (const file of runs.flatMap((r) => r.testResults)) {
  if (file.status === 'failed' && file.assertionResults.length === 0) {
    failed = true;
    console.log(`\n${basename(file.name)}: ${file.message}`);
  }
  for (const t of file.assertionResults) {
    const name = `${basename(file.name)} > ${t.fullName}`;
    if (t.status === 'failed') console.log(`\nFAILED ${name}\n${t.failureMessages[0].split('\n').slice(0, 12).join('\n')}`);
    if (status.get(name) !== 'failed' && (t.status === 'passed' || t.status === 'failed')) status.set(name, t.status);
    else if (!status.has(name)) status.set(name, 'not run');
  }
}
const count = (s) => [...status.values()].filter((v) => v === s).length;
for (const [name, s] of status) if (s === 'not run') console.log(`NOT RUN ${name}`);
console.log(`\n${files.length} files: ${count('passed')} passed, ${count('failed')} failed, ${count('not run')} not run, ${((Date.now() - started) / 1000).toFixed(0)} s`);
process.exit(failed || count('passed') !== status.size ? 1 : 0);
