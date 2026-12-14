// Run with Node >=22.19 from a checkout with dev dependencies installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { MAX_FILES, isWorkspacePath } from '../src/protocol.ts';

const upstream = process.argv[2] ?? '/data/projects/pi-web';
const output = resolve(process.argv[3] ?? '/data/projects/local-review/code-review');
const commit = '57a48a4b2373682e8ab6f5a01332abaefe7752fb';
const warmups = 5, rounds = 40;
const scratch = await fs.mkdtemp(resolve(import.meta.dirname, '.listing-'));
const results = [];

// Compile the actual service and its runtime imports, not the upstream working tree.
async function loadService() {
  for (const name of ['fileTreeService', 'pathAccessPolicy', 'pathSafety']) {
    const source = execFileSync('git', ['-C', upstream, 'show', `${commit}:src/server/workspaces/${name}.ts`], { encoding: 'utf8' });
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    await fs.writeFile(join(scratch, `${name}.js`), outputText);
  }
  return (await import(pathToFileURL(join(scratch, 'fileTreeService.js')).href)).listWorkspaceTree;
}

// Count JS API calls on a separate pass so instrumentation does not affect timings.
async function countCalls(run) {
  const originals = { lstat: fs.lstat, readdir: fs.readdir };
  const calls = { lstat: 0, readdir: 0 };
  try {
    for (const key of Object.keys(originals)) fs[key] = (...args) => { calls[key]++; return originals[key](...args); };
    syncBuiltinESMExports();
    return { tree: await run(), calls };
  } finally {
    Object.assign(fs, originals);
    syncBuiltinESMExports();
  }
}

function reviewRows(tree) {
  if (tree.truncated || tree.entries.length > MAX_FILES) return 'Directory is too large; enter a narrower directory';
  return tree.entries.filter(e => isWorkspacePath(e.path)).map(({ name, path, type }) => ({ name, path, type }));
}

function median(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2;
}

async function measure(list, size) {
  const folder = `fixture-${size}`;
  await fs.mkdir(join(scratch, folder));
  const counts = { file: 0, directory: 0, symlink: 0 };
  for (let i = 0; i < size; i++) {
    const path = join(scratch, folder, `entry-${i}`);
    if (i % 10 === 0) { await fs.mkdir(path); counts.directory++; }
    else if (i % 50 === 9) { await fs.symlink('entry-1', path); counts.symlink++; }
    else { await fs.writeFile(path, 'example\n'); counts.file++; }
  }
  // workspaceExplorerRoutes maps absent metadata to true, "none" to false.
  const run = mode => list(scratch, folder, undefined, { metadata: mode === 'full' });
  const full = await countCalls(() => run('full'));
  const none = await countCalls(() => run('none'));
  const selected = Math.min(size, 1000);
  assert.deepEqual(full.calls, { lstat: selected + 1, readdir: 1 });
  assert.deepEqual(none.calls, { lstat: 1, readdir: 1 });
  assert.equal(full.tree.truncated, size > selected);
  assert.equal(none.tree.truncated, full.tree.truncated);
  assert.equal(none.tree.entries.length, selected);
  assert.deepEqual(full.tree.entries.map(({ name, path, type }) => ({ name, path, type })), none.tree.entries);
  const rows = reviewRows(full.tree);
  assert.deepEqual(rows, reviewRows(none.tree));
  if (!full.tree.truncated) assert.equal(rows.length, size);
  const samples = { full: [], none: [] };
  for (let i = -warmups; i < rounds; i++) {
    for (const mode of i % 2 ? ['none', 'full'] : ['full', 'none']) {
      const start = performance.now();
      await run(mode);
      const elapsed = performance.now() - start;
      if (i >= 0) samples[mode].push(elapsed);
    }
  }
  const summary = (mode, calls) => ({ calls, medianMs: median(samples[mode]), samplesMs: samples[mode] });
  return { size, counts, selected, truncated: full.tree.truncated, displayed: Array.isArray(rows) ? rows.length : rows,
    equivalent: true, full: summary('full', full.calls), none: summary('none', none.calls),
    speedup: median(samples.full) / median(samples.none) };
}

try {
  const list = await loadService();
  for (const size of [10, 100, 1000, 1001]) results.push(await measure(list, size));
} finally {
  await fs.rm(scratch, { recursive: true, force: true });
}

const environment = `${process.version} ${process.platform}/${process.arch}, UV_THREADPOOL_SIZE=${process.env.UV_THREADPOOL_SIZE ?? 'default'}`;
const metrics = { timestamp: new Date().toISOString(), commit, environment, warmups, rounds, results };
const report = `# Code Review: local workspace directory benchmark

PI WEB ${commit}, Node ${environment}. ${metrics.timestamp}.

Generated local folders with files, directories (every tenth entry), and relative symlinks (index 9 modulo 50). Ran the actual listWorkspaceTree and path resolution code from git show, transpiled with TypeScript. Compared the route's default (full) and metadata=none (none) on the same fixtures, ${warmups} warm-up pairs then ${rounds} measured pairs per size, alternating order. Times are medians, speedup is their ratio. Counted fs.promises calls separately, not OS syscalls. Each mode also made one readdir per listing; lstat includes the directory itself.

| Created | Selected | Full ms | None ms | Speedup | lstat full → none | Review result (both) |
|---:|---:|---:|---:|---:|---:|---|
${results.map(r => `| ${r.size} | ${r.selected} | ${r.full.medianMs.toFixed(3)} | ${r.none.medianMs.toFixed(3)} | ${r.speedup.toFixed(2)}× | ${r.full.calls.lstat} → ${r.none.calls.lstat} | ${r.truncated ? 'Too large warning' : `${r.displayed} rows`} |`).join('\n')}

Assertions passed for identical ordered name/path/type triples, truncation flags, and Review row inputs using the plugin path filter and size guard. At 1,001 entries the host caps results at 1,000; Review rejects both listings rather than displaying a partial folder.

Warm local filesystem, shared machine, synthetic contents. No cache flush, remote I/O, HTTP, serialization, browser rendering, or live host. This measures service latency, not end-to-end UI speed. See metrics.json for raw milliseconds and fixture counts.

Rerun from pi-web-code-review with dev dependencies installed and Node >=22.19:

    node scripts/benchmark-listings.mjs ${upstream} ${output}
`;
await fs.mkdir(output, { recursive: true });
await fs.writeFile(join(output, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
await fs.writeFile(join(output, 'results.md'), report);
console.log(report);
