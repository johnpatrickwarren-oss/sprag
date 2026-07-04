// Self-contained test for config_relaxations (the meta-ratchet): the gate guards its OWN config +
// baseline, blocking any relaxation vs a git ref (raised/removed max, dropped rule, severity
// downgrade, raised baseline). Builds a real temp git repo, commits a config, then relaxes it in the
// working tree and asserts the gate blocks. ARCH_ALLOW_RELAX is the visible escape hatch.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const git = (dir, ...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const writeInv = (obj) => { const f = mkdtempSync(join(tmpdir(), 'arch-mr-inv-')) + '/meta.json'; writeFileSync(f, JSON.stringify(obj)); return f; };

// the meta-ratchet rule itself (lives OUTSIDE the guarded repo so it isn't part of the guarded set)
const META = writeInv([{ id: 'no-config-relaxation', intent: 'config may only move forward', check: { kind: 'config_relaxations', invariants: 'guarded.json', baseline: 'guarded-baseline.json', against: 'HEAD' }, max: 0, severity: 'block' }]);

// a committed repo with a guarded config (one rule, max 10) + baseline {a: 5}
function repo(invariants, baseline) {
  const d = mkdtempSync(join(tmpdir(), 'arch-mr-'));
  git(d, 'init', '-q');
  writeFileSync(join(d, 'guarded.json'), JSON.stringify(invariants, null, 2));
  writeFileSync(join(d, 'guarded-baseline.json'), JSON.stringify(baseline, null, 2));
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  return d;
}
const BASE_INV = [{ id: 'r1', intent: 'x', check: { kind: 'oversized_files', maxLines: 400 }, max: 10, mode: 'ratchet', severity: 'block' }];
const run = (dir, env = {}) => { const r = spawnSync('node', [GATE, dir, '--invariants', META], { encoding: 'utf8', env: { ...process.env, ...env } }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const relax = (dir, invariants, baseline) => { writeFileSync(join(dir, 'guarded.json'), JSON.stringify(invariants, null, 2)); if (baseline) writeFileSync(join(dir, 'guarded-baseline.json'), JSON.stringify(baseline, null, 2)); };

// unchanged config -> pass
{ const d = repo(BASE_INV, { a: 5 }); const r = run(d); expect('unchanged config PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// raise a check threshold (maxLines 400 -> 800) -> block
{ const d = repo(BASE_INV, { a: 5 }); relax(d, [{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 800 } }]);
  const r = run(d); expect('raised check.maxLines BLOCKED', r.code === 3 && /maxLines 400 -> 800/.test(r.out), `exit ${r.code}: ${r.out}`); }

// remove a rule entirely -> block
{ const d = repo(BASE_INV, { a: 5 }); relax(d, []);
  const r = run(d); expect('removed invariant BLOCKED', r.code === 3 && /\[r1\] invariant REMOVED/.test(r.out), `exit ${r.code}: ${r.out}`); }

// downgrade severity block -> warn -> block
{ const d = repo(BASE_INV, { a: 5 }); relax(d, [{ ...BASE_INV[0], severity: 'warn' }]);
  const r = run(d); expect('severity downgrade BLOCKED', r.code === 3 && /severity block -> warn/.test(r.out), `exit ${r.code}: ${r.out}`); }

// raise a baseline value (grandfather more debt) -> block
{ const d = repo(BASE_INV, { a: 5 }); relax(d, BASE_INV, { a: 9 });
  const r = run(d); expect('raised baseline BLOCKED', r.code === 3 && /baseline\[a\] 5 -> 9/.test(r.out), `exit ${r.code}: ${r.out}`); }

// strictly-forward change (lower max + add a new rule) -> pass
{ const d = repo(BASE_INV, { a: 5 });
  relax(d, [{ ...BASE_INV[0], max: 5 }, { id: 'r2', intent: 'new', check: { kind: 'module_fanin', maxFanin: 3 }, max: 0, mode: 'ratchet', severity: 'block' }], { a: 3 });
  const r = run(d); expect('tighten + add rule PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// deliberate relaxation permitted by ARCH_ALLOW_RELAX (still printed)
{ const d = repo(BASE_INV, { a: 5 }); relax(d, [{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 800 } }]);
  const r = run(d, { ARCH_ALLOW_RELAX: '1' });
  expect('ARCH_ALLOW_RELAX permits but PRINTS', r.code === 0 && /PASS/.test(r.out) && /maxLines 400 -> 800/.test(r.out), `exit ${r.code}: ${r.out}`); }

// (b) HARDENING — growing an exemption list (the allow-list an agent reaches for) -> block
{ const inv0 = [{ id: 'r1', intent: 'x', check: { kind: 'unlocked_dependencies', allow: ['pkg-a'] }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { kind: 'unlocked_dependencies', allow: ['pkg-a', 'pkg-b'] } }]);
  const r = run(d); expect('grown allow-list (exempts more) BLOCKED', r.code === 3 && /check\.allow exempts more: \+pkg-b/.test(r.out), `exit ${r.code}: ${r.out}`); }

// (b) HARDENING — removing a baseline floor for a STILL-ACTIVE ratchet rule -> block
{ const d = repo(BASE_INV, { r1: 5 }); relax(d, BASE_INV, {}); // r1 still present, its baseline entry gone
  const r = run(d); expect('removed baseline floor (still-active rule) BLOCKED', r.code === 3 && /baseline\[r1\] removed/.test(r.out), `exit ${r.code}: ${r.out}`); }

// (b) HARDENING — stage-then-revert: `git add` a relaxed config, revert the WORKING file. worktree
// mode sees a clean tree (misses it); `from: 'index'` checks what's actually committed and catches it.
{ const d = repo(BASE_INV, { r1: 5 });
  const orig = JSON.stringify(BASE_INV, null, 2);
  writeFileSync(join(d, 'guarded.json'), JSON.stringify([{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 800 } }], null, 2));
  git(d, 'add', 'guarded.json');                 // stage the relaxation
  writeFileSync(join(d, 'guarded.json'), orig);  // revert the WORKING file: worktree==HEAD, index==relaxed
  const work = run(d);                            // default worktree mode -> sees nothing
  const idxInv = writeInv([{ id: 'no-config-relaxation', intent: 'staged', check: { kind: 'config_relaxations', invariants: 'guarded.json', baseline: 'guarded-baseline.json', against: 'HEAD', from: 'index' }, max: 0, severity: 'block' }]);
  const ir = spawnSync('node', [GATE, d, '--invariants', idxInv], { encoding: 'utf8' });
  const idx = { code: ir.status, out: (ir.stdout || '') + (ir.stderr || '') };
  expect('stage-then-revert: worktree mode PASSES (clean tree)', work.code === 0 && /PASS/.test(work.out), `exit ${work.code}: ${work.out}`);
  expect('stage-then-revert: index mode BLOCKS the staged relaxation', idx.code === 3 && /maxLines 400 -> 800/.test(idx.out), `exit ${idx.code}: ${idx.out}`); }

// ── mutation-hardening: cases that close the gaps `arch mutate` found in meta-ratchet.mjs ──────────
// dropped enforcement — an invariant that had max+ratchet now has neither (no longer enforces anything)
{ const d = repo(BASE_INV, { r1: 5 }); relax(d, [{ id: 'r1', intent: 'x', check: BASE_INV[0].check }]); // strip max + mode
  const r = run(d); expect('dropped enforcement (max+ratchet removed) BLOCKED', r.code === 3 && /no longer enforces/.test(r.out), `exit ${r.code}: ${r.out}`); }

// dropped enforcement on a RATCHET-ONLY invariant (no max) — isolates enforces() (kills the || mutant
// that the max-bearing case masks via max-removed)
{ const ratchetOnly = [{ id: 'r1', intent: 'x', check: BASE_INV[0].check, mode: 'ratchet', severity: 'block' }];
  const d = repo(ratchetOnly, { r1: 5 }); relax(d, [{ id: 'r1', intent: 'x', check: BASE_INV[0].check, severity: 'block' }]); // drop mode
  const r = run(d); expect('dropped enforcement on a ratchet-only invariant BLOCKED', r.code === 3 && /no longer enforces/.test(r.out), `exit ${r.code}: ${r.out}`); }

// raised TOP-LEVEL max (not just a check threshold)
{ const d = repo(BASE_INV, { r1: 5 }); relax(d, [{ ...BASE_INV[0], max: 20 }]);
  const r = run(d); expect('raised top-level max (10 -> 20) BLOCKED', r.code === 3 && /max 10 -> 20/.test(r.out), `exit ${r.code}: ${r.out}`); }

// a non-`max` numeric field changing is a RESIDUAL change — direction unverifiable, so it blocks
// (and must NOT be misreported as a raised threshold: maxFields still filters to max* numerics)
{ const d = repo([{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 400, weight: 5 } }], { r1: 5 });
  relax(d, [{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 400, weight: 9 } }]);
  const r = run(d); expect('non-max numeric field change BLOCKED as residual (not as raised threshold)', r.code === 3 && /check\.weight modified/.test(r.out) && !/weight.*raised/.test(r.out), `exit ${r.code}: ${r.out}`); }

// ── residual-check hardening: the regex-narrowing bypass class (found via anchor-guard) ───────────
// narrow a forbid_path regex (drop one forbidden package) — no threshold moves, gate gets weaker
{ const inv0 = [{ id: 'iso', intent: 'model SDKs only under src/author', check: { kind: 'forbid_import', path: '@anthropic-ai/sdk|openai|@google/genai', dirs: ['src'] }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { ...inv0[0].check, path: '@anthropic-ai/sdk|openai' } }]);
  const r = run(d); expect('narrowed forbid_path regex BLOCKED', r.code === 3 && /check\.path modified/.test(r.out), `exit ${r.code}: ${r.out}`); }

// shrink the scanned dirs list — the rule now sees less of the repo
{ const inv0 = [{ id: 'iso', intent: 'x', check: { kind: 'forbid_import', path: 'openai', dirs: ['src', 'lib'] }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { ...inv0[0].check, dirs: ['src'] } }]);
  const r = run(d); expect('shrunk check.dirs BLOCKED', r.code === 3 && /check\.dirs modified/.test(r.out), `exit ${r.code}: ${r.out}`); }

// ADD a residual field (`on:` narrows which switches are counted) — also blocked
{ const inv0 = [{ id: 'sw', intent: 'x', check: { kind: 'switch_case_count', maxCases: 5 }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { ...inv0[0].check, on: 'kind' } }]);
  const r = run(d); expect('added check.on filter BLOCKED', r.code === 3 && /check\.on added/.test(r.out), `exit ${r.code}: ${r.out}`); }

// unchanged residual fields with a LOWERED threshold still pass (strictly-forward stays frictionless)
{ const inv0 = [{ id: 'iso', intent: 'x', check: { kind: 'forbid_import', path: 'openai', dirs: ['src'], maxHits: 4 }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { ...inv0[0].check, maxHits: 2 } }]);
  const r = run(d); expect('lowered threshold with unchanged residual fields PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// residual change is still overridable via the visible escape hatch
{ const inv0 = [{ id: 'iso', intent: 'x', check: { kind: 'forbid_import', path: 'openai|@google/genai', dirs: ['src'] }, max: 0, severity: 'block' }];
  const d = repo(inv0, {}); relax(d, [{ ...inv0[0], check: { ...inv0[0].check, path: 'openai' } }]);
  const r = run(d, { ARCH_ALLOW_RELAX: '1' });
  expect('residual change permitted by ARCH_ALLOW_RELAX but PRINTED', r.code === 0 && /PASS/.test(r.out) && /check\.path modified/.test(r.out), `exit ${r.code}: ${r.out}`); }

// dropping `mode: floor` removes the lower bound — blocked even though enforces() ignores floors
{ const FLOOR_INV = [{ id: 'f1', intent: 'x', check: { kind: 'test_signal' }, mode: 'floor', severity: 'block' }];
  const d = repo(FLOOR_INV, { f1: 5 }); relax(d, [{ id: 'f1', intent: 'x', check: { kind: 'test_signal' }, severity: 'block' }], { f1: 5 });
  const r = run(d); expect('mode floor removed BLOCKED', r.code === 3 && /floor constraint dropped/.test(r.out), `exit ${r.code}: ${r.out}`); }

// removing a baseline floor for a NON-ratchet invariant must NOT flag (only still-active ratchets do)
{ const inv = [{ id: 'r2', intent: 'x', check: { kind: 'unlocked_dependencies' }, max: 0, severity: 'block' }]; // absolute, not ratchet
  const d = repo(inv, { r2: 3 }); relax(d, inv, {}); // r2 stays, its baseline entry goes
  const r = run(d); expect('baseline removal for a NON-ratchet invariant PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// baseline file missing EVERYWHERE (worktree + ref) while ratchets are active: the meta-ratchet used
// to skip silently (null oldBase -> vacuous pass) — the meta-gate's own no-op hole. Now fails closed.
{ const d = mkdtempSync(join(tmpdir(), 'arch-mr-')); git(d, 'init', '-q');
  writeFileSync(join(d, 'guarded.json'), JSON.stringify(BASE_INV, null, 2)); // no guarded-baseline.json
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  const r = run(d); expect('missing baseline file with active ratchets BLOCKS (no crash, fail closed)', r.code === 3 && /guarding nothing/i.test(r.out), `exit ${r.code}: ${r.out}`); }

// baseline file missing everywhere but NO ratchet/floor invariants -> PASS (pure-max setups need none)
{ const d = mkdtempSync(join(tmpdir(), 'arch-mr-'));
  const maxOnly = [{ id: 'r1', intent: 'x', check: { kind: 'oversized_files', maxLines: 400 }, max: 10, severity: 'block' }];
  git(d, 'init', '-q'); writeFileSync(join(d, 'guarded.json'), JSON.stringify(maxOnly, null, 2));
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  const r = run(d); expect('missing baseline file with a pure-max config still PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// guarded INVARIANTS file missing from both worktree and ref: the check is pointed at nothing (e.g.
// default 'invariants.json' while the repo scaffolds 'arch-invariants.json') -> BLOCK, never vacuous
{ const d = mkdtempSync(join(tmpdir(), 'arch-mr-'));
  git(d, 'init', '-q'); writeFileSync(join(d, 'dummy.txt'), 'x'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  const r = run(d);
  expect('guarded invariants file missing everywhere BLOCKS (guarding nothing)', r.code === 3 && /guarding nothing/i.test(r.out), `exit ${r.code}: ${r.out}`); }

// brand-new config (exists in worktree, absent at ref) is legit bootstrap -> PASS
{ const d = mkdtempSync(join(tmpdir(), 'arch-mr-'));
  git(d, 'init', '-q'); writeFileSync(join(d, 'dummy.txt'), 'x'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  writeFileSync(join(d, 'guarded.json'), JSON.stringify(BASE_INV, null, 2));
  writeFileSync(join(d, 'guarded-baseline.json'), JSON.stringify({ a: 5 }, null, 2));
  const r = run(d);
  expect('brand-new guarded config (no prior at ref) still PASSES (bootstrap)', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`); }

// a FLOOR invariant's baseline entry vanishing is the same silent drop as a ratchet's -> BLOCK
{ const FLOOR_INV = [{ id: 'f1', intent: 'x', check: { kind: 'test_signal' }, mode: 'floor', severity: 'block' }];
  const d = repo(FLOOR_INV, { f1: 5 }); relax(d, FLOOR_INV, {});
  const r = run(d);
  expect('floor baseline entry removed BLOCKS (floor dropped)', r.code === 3 && /f1.*removed/i.test(r.out), `exit ${r.code}: ${r.out}`); }

// `against` defaults to HEAD when omitted — still catches a relaxation
{ const metaNoAgainst = writeInv([{ id: 'no-config-relaxation', intent: 'x', check: { kind: 'config_relaxations', invariants: 'guarded.json', baseline: 'guarded-baseline.json' }, max: 0, severity: 'block' }]);
  const d = repo(BASE_INV, { r1: 5 }); relax(d, [{ ...BASE_INV[0], check: { kind: 'oversized_files', maxLines: 800 } }]);
  const r = spawnSync('node', [GATE, d, '--invariants', metaNoAgainst], { encoding: 'utf8' });
  expect('against defaults to HEAD (omitted) still BLOCKS', r.status === 3 && /maxLines 400 -> 800/.test((r.stdout || '') + (r.stderr || '')), `exit ${r.status}`); }

console.log(failed === 0 ? '\nPASS: meta-ratchet blocks config/baseline relaxation (incl. exemption-growth, floor-removal, staged, dropped-enforcement, top-level-max, residual check changes like regex-narrowing/dirs-shrink); forward changes & override pass ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
