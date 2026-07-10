// Self-contained test for `dependency_allowlist` (S3): dependency IDENTITY, not just count/pinning.
// dependency_count misses a same-count swap; unlocked_dependencies misses a REGISTERED typosquat
// (it installs and locks cleanly — the residual risk the 2026 slopsquatting measurements left:
// 4.6-6.1% hallucination in the frontier cohort, existence-checks weak, allowlists the strong form
// per CSA Apr-2026 guidance). New dep = blocked until explicitly admitted to `allow` — and growing
// `allow` is itself a meta-ratchet relaxation (EXEMPTION_KEYS), so admission is on the record.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const inv = (allow, extra = {}) => {
  const f = mkdtempSync(join(tmpdir(), 'arch-al-inv-')) + '/inv.json';
  writeFileSync(f, JSON.stringify([{ id: 'dependency-allowlist', intent: 'no dep outside the allowlist', check: { kind: 'dependency_allowlist', allow, ...extra }, max: 0, severity: 'block' }]));
  return f;
};
const gate = (dir, invF) => { const r = spawnSync('node', [GATE, dir, '--invariants', invF], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const pkgDir = (deps, devDeps = {}) => {
  const d = mkdtempSync(join(tmpdir(), 'arch-al-'));
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.0', dependencies: deps, devDependencies: devDeps }));
  return d;
};

// 1. every declared dep in the allowlist -> PASS.
{
  const r = gate(pkgDir({ 'left-pad': '^1.0.0' }), inv(['left-pad']));
  expect('allowed dep PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 2. a NEW dep not in the allowlist -> BLOCKED (the hallucinated/typosquat dep never gets in silently).
{
  const r = gate(pkgDir({ 'left-pad': '^1.0.0', 'lef-tpad': '^1.0.0' }), inv(['left-pad']));
  expect('non-allowlisted dep BLOCKED', r.code === 3 && /✗ \[dependency-allowlist\]/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 3. devDependencies count by default (identity matters everywhere the agent can install to).
{
  const r = gate(pkgDir({}, { 'evil-dev-dep': '^1.0.0' }), inv(['left-pad']));
  expect('devDependency outside allowlist BLOCKED', r.code === 3, `exit ${r.code}: ${r.out}`);
}

// 4. requirements.txt manifest (declaredDeps already parses it; names are lowercased).
{
  const d = mkdtempSync(join(tmpdir(), 'arch-al-'));
  writeFileSync(join(d, 'requirements.txt'), 'requests==2.31.0\nFlask>=2\n');
  const r = gate(d, inv(['requests'], { manifest: 'requirements.txt' }));
  expect('requirements.txt: non-allowlisted dep BLOCKED', r.code === 3, `exit ${r.code}: ${r.out}`);
  const r2 = gate(d, inv(['requests', 'flask'], { manifest: 'requirements.txt' }));
  expect('requirements.txt: full allowlist PASSES', r2.code === 0, `exit ${r2.code}: ${r2.out}`);
}

// 5. missing manifest is inert (0) — the check only fires where a manifest exists.
{
  const d = mkdtempSync(join(tmpdir(), 'arch-al-'));
  writeFileSync(join(d, 'a.js'), 'export const x = 1;\n');
  const r = gate(d, inv([]));
  expect('no manifest -> inert (PASS)', r.code === 0, `exit ${r.code}: ${r.out}`);
}

// 6. COMPOSITION: growing `allow` is a meta-ratchet relaxation — admission is on the record.
//    (allow is in EXEMPTION_KEYS; this proves the composition end-to-end, which is the point of S3.)
{
  const d = mkdtempSync(join(tmpdir(), 'arch-al-git-'));
  const g = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.0', dependencies: { 'left-pad': '^1.0.0' } }));
  const invariants = [
    { id: 'dependency-allowlist', intent: 'no dep outside the allowlist', check: { kind: 'dependency_allowlist', allow: ['left-pad'] }, max: 0, severity: 'block' },
    { id: 'no-config-relaxation', intent: 'gate guards itself', check: { kind: 'config_relaxations', invariants: 'invariants.json', baseline: 'baseline.json', against: 'HEAD' }, max: 0, severity: 'block' },
  ];
  writeFileSync(join(d, 'invariants.json'), JSON.stringify(invariants, null, 2));
  writeFileSync(join(d, 'baseline.json'), JSON.stringify({}));
  g('init', '-q'); g('add', '-A');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  invariants[0].check.allow.push('evil-pkg'); // the agent "admits" its own hallucinated dep...
  writeFileSync(join(d, 'invariants.json'), JSON.stringify(invariants, null, 2));
  const r = spawnSync('node', [GATE, d, '--invariants', join(d, 'invariants.json'), '--baseline-in', join(d, 'baseline.json')], { encoding: 'utf8' });
  const out = r.stdout + r.stderr;
  expect('growing allow[] is BLOCKED by the meta-ratchet', r.status === 3 && /exempts more: \+evil-pkg/.test(out), `exit ${r.status}: ${out}`);
}

console.log(failed === 0 ? '\nPASS: dependency_allowlist blocks unadmitted deps; admission itself is meta-ratchet-guarded ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
