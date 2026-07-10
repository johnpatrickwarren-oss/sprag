// Self-contained test for `duplicate_blocks` (C1): the clone ratchet. Regenerate-rather-than-reuse
// is the signature LLM failure (GitClear 2026: duplicated blocks +81% since 2023, refactoring -70%)
// and every copy individually passes the length/complexity gates — only a cross-tree duplication
// metric sees it. Metric = source LINES covered by any >=minLines run of normalized lines occurring
// more than once (within or across files). Deterministic, offline, no new deps.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const inv = (extra = {}) => {
  const f = mkdtempSync(join(tmpdir(), 'arch-dup-inv-')) + '/inv.json';
  writeFileSync(f, JSON.stringify([{ id: 'no-duplicate-blocks', intent: 'no duplicated blocks', check: { kind: 'duplicate_blocks', minLines: 5, ...extra }, mode: 'ratchet', severity: 'block' }]));
  return f;
};
const metric = (dir, invF) => {
  const r = spawnSync('node', [GATE, dir, '--invariants', invF, '--json'], { encoding: 'utf8' });
  try { return JSON.parse(r.stdout).metrics['no-duplicate-blocks']; } catch { return `ERR ${r.status}: ${r.stdout}${r.stderr}`; }
};
// six distinct statements — long enough for one 6-line duplicated block (minLines 5). The wrapper
// (function name) and the final return are DISTINCT per function, so the identical run is exactly
// the 6 BLOCK lines — the closing `}` can't join a window (its window spans the distinct return).
const BLOCK = ['const a1 = f(1);', 'const a2 = f(2);', 'const a3 = f(3);', 'const a4 = f(4);', 'const a5 = f(5);', 'const sum = a1 + a2 + a3 + a4 + a5;'];
const fn = (name, lines, indent = '  ') => `function ${name}() {\n${lines.map((l) => indent + l).join('\n')}\n${indent}return sum + '${name}';\n}\n`;

// 1. the same 6-line block in two files -> 12 duplicated lines (6 in each).
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK));
  writeFileSync(join(d, 'b.mjs'), fn('b', BLOCK));
  const got = metric(d, inv());
  expect('cross-file clone counted (= 12 lines)', got === 12, `got ${got}`);
}

// 2. an indentation/whitespace variant is STILL the same clone (normalization).
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK, '  '));
  writeFileSync(join(d, 'b.mjs'), fn('b', BLOCK, '\t\t'));
  const got = metric(d, inv());
  expect('whitespace-variant clone still counted (= 12)', got === 12, `got ${got}`);
}

// 3. unique code -> 0. (Blank + comment-only lines are excluded from windows, so sparse unique
//    code separated by boilerplate comments doesn't accidentally align.)
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK));
  writeFileSync(join(d, 'b.mjs'), '// note\nexport const x = 1;\nexport const y = 2;\n');
  const got = metric(d, inv());
  expect('unique code = 0 duplicated lines', got === 0, `got ${got}`);
}

// 4. a repeat SHORTER than minLines doesn't count (4 shared lines, minLines 5).
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  const short = BLOCK.slice(0, 4);
  writeFileSync(join(d, 'a.mjs'), fn('a', short));
  writeFileSync(join(d, 'b.mjs'), fn('b', short));
  const got = metric(d, inv());
  expect('sub-minLines repeat not counted (= 0)', got === 0, `got ${got}`);
}

// 5. within-file duplication counts too (paste-below-in-the-same-file is still a clone).
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK) + fn('b', BLOCK));
  const got = metric(d, inv());
  expect('within-file clone counted (= 12)', got === 12, `got ${got}`);
}

// 6. `exclude` drops fixture/vendored paths from the scan.
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK));
  mkdirSync(join(d, 'fixtures'));
  writeFileSync(join(d, 'fixtures', 'b.mjs'), fn('b', BLOCK));
  const got = metric(d, inv({ exclude: '(^|/)fixtures/' }));
  expect('excluded dir not scanned (= 0)', got === 0, `got ${got}`);
}

// 7. ratchet: baseline one clone pair, paste a THIRD copy -> BLOCKED.
{
  const d = mkdtempSync(join(tmpdir(), 'arch-dup-'));
  writeFileSync(join(d, 'a.mjs'), fn('a', BLOCK));
  writeFileSync(join(d, 'b.mjs'), fn('b', BLOCK));
  const invF = inv();
  const base = join(d, 'base.json');
  spawnSync('node', [GATE, d, '--invariants', invF, '--baseline', '--baseline-out', base], { encoding: 'utf8' });
  writeFileSync(join(d, 'c.mjs'), fn('c', BLOCK)); // the agent regenerates instead of reusing...
  const r = spawnSync('node', [GATE, d, '--invariants', invF, '--baseline-in', base], { encoding: 'utf8' });
  expect('third copy regresses the ratchet -> BLOCKED', r.status === 3 && /✗ \[no-duplicate-blocks\]/.test(r.stdout + r.stderr), `exit ${r.status}: ${r.stdout}${r.stderr}`);
}

console.log(failed === 0 ? '\nPASS: duplicate_blocks counts clones (cross-file, in-file, whitespace-blind), ratchets ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
