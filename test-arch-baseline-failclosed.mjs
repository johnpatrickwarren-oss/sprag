// Self-contained test: ratchet/floor invariants FAIL CLOSED when their baseline entry is missing.
// Regression guard for the silent-no-op hole — deleting/renaming a baseline key (or the whole
// baseline file) used to disable that invariant's ratchet entirely: `typeof baseline[id] === 'number'`
// guarded the comparison, so a vanished entry meant NO enforcement and the gate PASSED. That is the
// exact "re-baseline to grandfather debt" move the gate exists to block. A ratchet/floor invariant
// with no numeric baseline reference must now BLOCK (exit 3) with an actionable message, never pass.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const writeJSON = (dir, name, obj) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(obj, null, 2)); return f; };

// A heuristic check with a deterministic metric and no engine dependency: dependency_count = 1.
const RATCHET = [{ id: 'dep-surface', intent: 'dependency surface only shrinks', check: { kind: 'dependency_count' }, mode: 'ratchet', severity: 'block' }];
const FLOOR = [{ id: 'dep-surface', intent: 'x', check: { kind: 'dependency_count' }, mode: 'floor', severity: 'block' }];
const ABSOLUTE = [{ id: 'dep-surface', intent: 'x', check: { kind: 'dependency_count' }, max: 5, severity: 'block' }];

function proj() {
  const d = tmp('arch-bfc-');
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'fx', dependencies: { a: '^1' } })); // metric = 1
  return d;
}
function run(dir, invariants, baseline) {
  const cfg = tmp('arch-bfc-cfg-');
  const inv = writeJSON(cfg, 'inv.json', invariants);
  const args = [GATE, dir, '--invariants', inv];
  if (baseline !== undefined) args.push('--baseline-in', writeJSON(cfg, 'base.json', baseline));
  else args.push('--baseline-in', join(cfg, 'nonexistent-baseline.json'));
  const r = spawnSync('node', args, { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// baseline file exists but the ratchet's entry is missing -> BLOCK, not silent pass
{ const r = run(proj(), RATCHET, { 'some-other-id': 3 });
  expect('ratchet with missing baseline entry BLOCKS (fail closed)', r.code === 3 && /no numeric baseline entry/i.test(r.out) && !/PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// floor is the inverse ratchet — same hole, same fix
{ const r = run(proj(), FLOOR, { 'some-other-id': 3 });
  expect('floor with missing baseline entry BLOCKS (fail closed)', r.code === 3 && /no numeric baseline entry/i.test(r.out), `exit ${r.code}: ${r.out}`); }

// no baseline file at all -> BLOCK, and the message says how to record one
{ const r = run(proj(), RATCHET, undefined);
  expect('ratchet with NO baseline file BLOCKS and points at --baseline', r.code === 3 && /--baseline/.test(r.out), `exit ${r.code}: ${r.out}`); }

// a non-numeric baseline entry is as unenforceable as a missing one
{ const r = run(proj(), RATCHET, { 'dep-surface': 'one' });
  expect('ratchet with non-numeric baseline entry BLOCKS', r.code === 3 && /no numeric baseline entry/i.test(r.out), `exit ${r.code}: ${r.out}`); }

// sanity: a present, respected baseline entry still PASSES (the fix must not overreach)
{ const r = run(proj(), RATCHET, { 'dep-surface': 1 });
  expect('ratchet with intact baseline entry still PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// sanity: absolute-max invariants need no baseline — missing file must not block them
{ const r = run(proj(), ABSOLUTE, undefined);
  expect('absolute-max invariant without baseline still PASSES (no reference needed)', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// ratchet WITH an absolute max degrades to max-only enforcement when the baseline entry is missing —
// the invariant still enforces (not silent), and baseline tampering vs git is the meta-ratchet's job
// (config_relaxations flags `baseline[id] removed`). Only the ZERO-enforcement case fails closed.
{ const r = run(proj(), [{ ...RATCHET[0], max: 5 }], { 'some-other-id': 3 });
  expect('ratchet with max still PASSES on max when baseline entry missing (degraded, not silent)', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }
{ const r = run(proj(), [{ ...RATCHET[0], max: 0 }], { 'some-other-id': 3 });
  expect('ratchet with max still ENFORCES the max when baseline entry missing', r.code === 3 && /exceeds absolute max 0/.test(r.out), `exit ${r.code}: ${r.out}`); }

console.log(failed === 0 ? '\nPASS: ratchet/floor fail CLOSED on a missing baseline reference ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
