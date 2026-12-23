// Makes assets/{tree,plant}.webp (three side views each, see-through around) from the scans. From the project root, with the scene's
// dev server running on 5199: node src/web/scene/tools/bake-tree.mjs
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const profile = resolve('assets-raw/.chrome-bake');
const MODELS = { tree: 'tree_small_02', plant: 'potted_plant_04' };
const chrome = spawn('chromium-browser', ['--headless=new', '--no-first-run', `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', '--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const portFile = `${profile}/DevToolsActivePort`;
  for (let i = 0; i < 300 && !existsSync(portFile); i++) await sleep(100);
  await sleep(500);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  await send('Page.enable');
  for (const [name, model] of Object.entries(MODELS)) {
  const gltf = resolve(`assets-raw/${model}/${model}.gltf`);
  await send('Page.navigate', { url: `http://127.0.0.1:5199/scene/tools/tree.html?gltf=/@fs${gltf}` });
  await sleep(1000);
  let png;
  for (let i = 0; i < 600 && !png; i++) {
    await sleep(500);
    const error = await run('window.__error');
    if (error) throw new Error(error);
    png = await run('window.__png');
  }
  if (!png) throw new Error('timed out');
  const raw = resolve('assets-raw/tree-atlas.png');
  writeFileSync(raw, Buffer.from(png.split(',')[1], 'base64'));
  // The see-through pixels take a leaf colour (and keep it), or distant edges would sparkle pale.
  execFileSync('magick', [raw, '-background', '#3b4727', '-alpha', 'background', ...(name === 'tree' ? [] : ['-resize', '50%']),
    '-quality', '86', '-define', 'webp:alpha-quality=90', '-define', 'webp:exact=true', `src/web/scene/assets/${name}.webp`]);
  rmSync(raw);
  console.log('written', name);
  }
} finally {
  chrome.kill();
  await sleep(1500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
