#!/usr/bin/env node
// arch.mjs — unified CLI for the architectural-invariant gate.
//
//   arch check  <dir> [--invariants f] [--baseline-in f] [--json]   gate a dir (exit 0 pass / 3 blocked)
//   arch baseline <dir> [--invariants f] [--baseline-out f]         record the accepted baseline
//   arch trend  <repo> <src> [--invariants f] [--last N]            architectural-debt trend over history
//   arch loop   <dir> --fixer "<cmd>" [--invariants f] [--max-iters N]  AI-loop: gate -> fix -> re-gate
//   arch install-hook <repo> <src> [invariants]                     install the pre-commit gate
//   arch scan   <dir> [--name N]                                  survey God code (oversized files / functions / hubs)
//   arch mutate <dir> --test "<cmd>" [--since ref] [--all]         OPT-IN incremental mutation testing (test efficacy; out-of-band)
//   arch property <dir> --prop "<cmd>" [--target d] [--min-kill N]  accept a property iff it HOLDS + CATCHES BUGS (the behavioral rung)
//   arch init   <dir> [--lang go|ts|js|py] [--out f]                scaffold generic invariants + baseline
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync, readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { declaredDeps } from './metrics.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const run = (cmd, args) => process.exit(spawnSync(cmd, args, { stdio: 'inherit' }).status ?? 1);

export function detectLang(dir) {
  const count = { go: 0, ts: 0, js: 0, py: 0 };
  const ext = { '.go': 'go', '.ts': 'ts', '.tsx': 'ts', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js', '.py': 'py' };
  const walk = (d) => { for (const n of readdirSync(d)) { if (n === 'node_modules' || n === '.git' || n === 'vendor') continue; const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else { const e = '.' + n.split('.').pop(); if (ext[e]) count[ext[e]]++; } } };
  if (existsSync(dir)) walk(dir);
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
}

// First positional argument: skip each known value-taking flag AND its value, so an option before
// the dir (`init --lang ts <dir>`) can't have its VALUE mistaken for the dir.
export function firstPositional(argv, valueFlags) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valueFlags.has(a)) i++;
    else if (!a.startsWith('--')) return a;
  }
  return null;
}

// `arch init`: scaffold a starting invariant set (generic, no-tuning checks) + a baseline.
export function init(argv) {
  const dir = firstPositional(argv, new Set(['--lang', '--out']));
  if (!dir) { console.error('usage: arch init <dir> [--lang go|ts|js|py] [--out f]'); process.exit(64); }
  const li = argv.indexOf('--lang'); const lang = li >= 0 ? argv[li + 1] : detectLang(dir);
  const oi = argv.indexOf('--out'); const out = oi >= 0 ? argv[oi + 1] : join(dir, 'arch-invariants.json');
  const astLangs = { ts: 'ts', js: 'js', go: 'go', py: 'py', python: 'py' };
  const invs = [
    { id: 'no-god-files', intent: 'No source file over 800 lines (God file) — split it.', check: { kind: 'oversized_files', maxLines: 800 }, mode: 'ratchet', severity: 'block' },
    { id: 'no-duplicate-blocks', intent: 'Duplicated blocks must not grow (clone ratchet): models regenerate rather than reuse, and every copy individually passes the size gates. New duplication blocks; the fix is extract-and-reuse.', check: { kind: 'duplicate_blocks', minLines: 5 }, mode: 'ratchet', severity: 'block' },
    { id: 'no-complex-functions', intent: 'PRIMARY function-health gate: no function with cyclomatic complexity over 12 (1 + decision points + &&/||) — the less-arbitrary signal than length, flagging BRANCHY hard-to-test functions, not merely long ones (McCabe/NIST anchor ~10; 12 is a forgiving starter). Pairs with the no-god-functions length backstop below for the long-but-flat case.', check: { kind: 'max_complexity', maxComplexity: 12 }, mode: 'ratchet', severity: 'block', lang: astLangs[lang] || 'ts', engine: 'ast-grep' },
    { id: 'no-deep-nesting', intent: 'DEPTH gate pairing the complexity gate: no function nested deeper than 4 control-structure levels (else-if chains count as one). Complexity counts branches flat; decomposing by complexity redistributes branches into depth — this catches that.', check: { kind: 'max_nesting_depth', maxDepth: 4 }, mode: 'ratchet', severity: 'block', lang: astLangs[lang] || 'ts', engine: 'ast-grep' },
    { id: 'no-god-functions', intent: 'Coarse BACKSTOP: no function over 150 lines. Complexity (above) is the primary gate; this only catches the huge-but-flat functions complexity misses — giant data tables, long sequential builders/pipelines with few branches. Set high on purpose so it does not fight the complexity gate by flagging clean ~100-line functions.', check: { kind: 'max_function_lines', maxLines: 150 }, mode: 'ratchet', severity: 'block', lang: astLangs[lang] || 'ts', engine: 'ast-grep' },
  ];
  // module_fanin is JS/TS-relative-import based — meaningless (always 0) for Go and Python.
  if (lang !== 'go' && lang !== 'py' && lang !== 'python') invs.push({ id: 'no-god-module', intent: 'No module imported by more than 8 files (coupling hub / God module).', check: { kind: 'module_fanin', maxFanin: 8 }, mode: 'ratchet', severity: 'block' });
  // TDD shadow + no-rotting-tests (ratchet: grandfather today's untested/legacy, block new).
  invs.push({ id: 'require-tests', intent: 'Every source module ships with a test (the durable half of TDD). Ratchet grandfathers existing untested files; blocks NEW ones.', check: { kind: 'require_tests', dirs: ['.'] }, mode: 'ratchet', severity: 'block' });
  invs.push({ id: 'no-time-bomb-tests', intent: 'No test pinned to a frozen git ref/SHA — round-scoped checks belong in a gate, not the permanent suite.', check: { kind: 'time_bomb_tests', dirs: ['.'] }, max: 0, mode: 'ratchet', severity: 'block' });
  // Dependency identity: seed the allowlist from the CURRENT manifest (ratchet-from-where-you-are);
  // admitting a future dep = growing `allow`, which the meta-ratchet makes an on-the-record act.
  if (existsSync(join(dir, 'package.json'))) {
    const allow = [...declaredDeps(join(dir, 'package.json'), ['dependencies', 'devDependencies', 'optionalDependencies'])].sort();
    invs.push({ id: 'dependency-allowlist', intent: 'Every dependency is explicitly admitted: a new package (hallucinated, typosquatted, or just unvetted) blocks until added to `allow` — an on-the-record admission, not a silent install.', check: { kind: 'dependency_allowlist', manifest: 'package.json', allow }, max: 0, severity: 'block' });
  }
  writeFileSync(out, JSON.stringify(invs, null, 2) + '\n');
  console.log(`wrote ${out}  (lang=${lang}, ${invs.length} invariants — tune them, or add tenets from library/tenets.json)`);
  // Drop a short "working with the gate" note next to it (gate USAGE; the behavioral half lives in Anchor).
  const useOut = join(dirname(out), 'arch-gate-usage.md');
  try { writeFileSync(useOut, readFileSync(join(HERE, 'library', 'working-with-the-gate.md'), 'utf8')); console.log(`wrote ${useOut}  (add \`@${useOut.split('/').pop()}\` to your CLAUDE.md; for the behavioral half see Anchor)`); } catch { /* library not present (dev) — skip */ }
  const blOut = out.replace(/\.json$/, '') + '.baseline.json';
  const r = spawnSync('node', [join(HERE, 'arch-gate.mjs'), dir, '--invariants', out, '--baseline', '--baseline-out', blOut], { stdio: 'inherit' });
  if (r.status === 0) {
    console.log(`wrote baseline ${blOut} (accepts current state).`);
    console.log('next:');
    console.log(`  arch check ${dir} --invariants ${out} --baseline-in ${blOut}`);
    console.log(`  arch install-hook <repo> <src-rel> ${out}`);
  }
  process.exit(r.status ?? 1);
}

function cli() {
  const [sub, ...rest] = process.argv.slice(2);
  switch (sub) {
    case 'check': run('node', [join(HERE, 'arch-gate.mjs'), ...rest]); break;
    case 'baseline': run('node', [join(HERE, 'arch-gate.mjs'), ...rest, '--baseline']); break;
    case 'trend': run('node', [join(HERE, 'arch-trend.mjs'), ...rest]); break;
    case 'loop': run('node', [join(HERE, 'arch-loop.mjs'), ...rest]); break;
    case 'install-hook': run('bash', [join(HERE, 'install-hook.sh'), ...rest]); break;
    case 'scan': run('node', [join(HERE, 'scan.mjs'), ...rest]); break;
    case 'mutate': run('node', [join(HERE, 'mutate.mjs'), ...rest]); break;
    case 'property': run('node', [join(HERE, 'property.mjs'), ...rest]); break;
    case 'init': init(rest); break;
    default:
      console.error('usage: arch <check|baseline|trend|loop|install-hook|scan|mutate|property|init> ...  (see header of arch.mjs)');
      process.exit(64);
  }
}

// realpathSync(argv[1]) so a symlinked bin / `npm link` entry still matches import.meta.url (which
// Node resolves to the real path) — otherwise the CLI silently no-ops.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) cli();
