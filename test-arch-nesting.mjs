// Self-contained test for `max_nesting_depth` (Q2): the DEPTH axis cyclomatic complexity is blind
// to. max_complexity counts decision nodes FLAT, so a 15-case switch scores like 5 nested ifs —
// and decomposing-by-complexity tends to REDISTRIBUTE branches, which shows up as depth. Sonar's
// 2026 model evals: cognitive complexity RISES with model capability, so this axis worsens as
// models improve. Proves: nested blocks flag, flat else-if chains and flat switches don't,
// suppression honored, ratchet blocks new depth.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const invFile = (maxDepth, lang = 'js') => {
  const f = mkdtempSync(join(tmpdir(), 'arch-nest-inv-')) + '/inv.json';
  writeFileSync(f, JSON.stringify([{ id: 'no-deep-nesting', intent: 'no function nested deeper than ' + maxDepth, check: { kind: 'max_nesting_depth', maxDepth }, max: 0, mode: 'ratchet', severity: 'block', lang, engine: 'ast-grep' }]));
  return f;
};
const gate = (dir, inv, extra = []) => { const r = spawnSync('node', [GATE, dir, '--invariants', inv, ...extra], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const dirWith = (name, body) => { const d = mkdtempSync(join(tmpdir(), 'arch-nest-')); writeFileSync(join(d, name), body); return d; };

// 1. four-deep nesting with maxDepth 3 -> BLOCKED.
{
  const deep = `export function deep(a, b, c, d) {
  if (a) {
    for (const x of b) {
      while (c) {
        if (d) { return x; }
      }
    }
  }
  return 0;
}
`;
  const r = gate(dirWith('f.mjs', deep), invFile(3));
  expect('4-deep nesting BLOCKED at maxDepth 3', r.code === 3 && /✗ \[no-deep-nesting\]/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 2. a FLAT else-if chain of 6 is depth 1 -> PASSES (the redistribution pattern must not false-flag;
//    SonarQube cognitive complexity treats else-if as a chained decision, not deeper nesting).
{
  const chain = `export function chain(x) {
  if (x === 1) { return 1; }
  else if (x === 2) { return 2; }
  else if (x === 3) { return 3; }
  else if (x === 4) { return 4; }
  else if (x === 5) { return 5; }
  else if (x === 6) { return 6; }
  return 0;
}
`;
  const r = gate(dirWith('f.mjs', chain), invFile(3));
  expect('flat else-if chain PASSES (chained decision, not nesting)', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 3. a long flat switch is depth 1 -> PASSES (this is max_complexity's blind spot INVERTED:
//    complexity flags the flat switch, depth does not — they are different axes on purpose).
{
  const sw = `export function dispatch(k) {
  switch (k) {
${Array.from({ length: 15 }, (_, i) => `    case ${i}: return ${i};`).join('\n')}
  }
  return -1;
}
`;
  const r = gate(dirWith('f.mjs', sw), invFile(3));
  expect('flat 15-case switch PASSES (depth 1)', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 4. suppression on the function line (or the line above) drops the function.
{
  const deep = `// anchor:allow no-deep-nesting: matrix walk, reviewed in #7
export function deep(a, b, c, d) {
  if (a) { for (const x of b) { while (c) { if (d) { return x; } } } }
  return 0;
}
`;
  const r = gate(dirWith('f.mjs', deep), invFile(3));
  expect('suppressed deep function NOT counted', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 5. Go: else-if chains don't nest; a real nested if does.
{
  const goSrc = `package p

func chain(x int) int {
	if x == 1 {
		return 1
	} else if x == 2 {
		return 2
	} else if x == 3 {
		return 3
	} else if x == 4 {
		return 4
	}
	return 0
}
`;
  const r = gate(dirWith('a.go', goSrc), invFile(3, 'go'));
  expect('Go flat else-if chain PASSES', r.code === 0 && /PASS/.test(r.out), `exit ${r.code}: ${r.out}`);
}

// 6. ratchet: baseline the current depth-violations, add a deeper function -> BLOCKED.
{
  const d = mkdtempSync(join(tmpdir(), 'arch-nest-'));
  writeFileSync(join(d, 'f.mjs'), 'export const ok = (x) => x;\n');
  const inv = invFile(3);
  const base = join(d, 'base.json');
  spawnSync('node', [GATE, d, '--invariants', inv, '--baseline', '--baseline-out', base], { encoding: 'utf8' });
  writeFileSync(join(d, 'f.mjs'), `export function deep(a, b, c, d) {
  if (a) { for (const x of b) { while (c) { if (d) { return x; } } } }
  return 0;
}
`);
  const r = gate(d, inv, ['--baseline-in', base]);
  expect('new deep function regresses the ratchet -> BLOCKED', r.code === 3, `exit ${r.code}: ${r.out}`);
}

console.log(failed === 0 ? '\nPASS: max_nesting_depth flags depth (not flat chains/switches), suppresses, ratchets ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
