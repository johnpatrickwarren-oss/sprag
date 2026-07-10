// Self-contained test for the swallowed-error tenets (E1–E4): the error-masking patterns agents
// produce under "make the tests pass" pressure (GitClear 2026: error-masking constructs +47%).
// Config-only — each is an ast_grep_tree rule shipped in library/tenets.json; this suite loads the
// rules FROM the library (by id), so the shipped catalog itself is what's tested (no drift).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, 'arch-gate.mjs');
let failed = 0;
const expect = (n, c, d) => { console.log(`${c ? 'ok  ' : 'FAIL'}  ${n}${c ? '' : '  -- ' + d}`); if (!c) failed++; };
const LIB = JSON.parse(readFileSync(join(HERE, 'library', 'tenets.json'), 'utf8')).tenets;
const invFor = (id) => {
  const t = LIB.find((x) => x.id === id);
  if (!t) throw new Error(`tenet ${id} not in library/tenets.json`);
  const f = mkdtempSync(join(tmpdir(), 'arch-err-inv-')) + '/inv.json';
  writeFileSync(f, JSON.stringify([t]));
  return f;
};
const metric = (dir, inv, id) => {
  const r = spawnSync('node', [GATE, dir, '--invariants', inv, '--json'], { encoding: 'utf8' });
  try { return JSON.parse(r.stdout).metrics[id]; } catch { return `ERR ${r.status}: ${r.stdout}${r.stderr}`; }
};
const dirWith = (name, body) => { const d = mkdtempSync(join(tmpdir(), 'arch-err-')); writeFileSync(join(d, name), body); return d; };

// E1 (js/ts): the empty catch is counted; a catch that HANDLES is not.
{
  const d = dirWith('a.ts', `function a() { try { x(); } catch (e) {} }
function b() { try { x(); } catch (e) { log(e); throw e; } }
`);
  const got = metric(d, invFor('no-empty-catch'), 'no-empty-catch');
  expect('E1: empty catch counted, handling catch not (= 1)', got === 1, `got ${got}`);
}

// E1 suppression: anchor:allow on the catch line drops the match.
{
  const d = dirWith('a.ts', `function a() { try { x(); } catch (e) {} } // anchor:allow no-empty-catch: poll loop, reviewed
function b() { try { x(); } catch (e) {} }
`);
  const got = metric(d, invFor('no-empty-catch'), 'no-empty-catch');
  expect('E1: suppressed empty catch not counted (= 1 of 2)', got === 1, `got ${got}`);
}

// E2 (js/ts): catch { return null } and catch { return undefined } counted; rethrow not.
{
  const d = dirWith('a.ts', `function a() { try { return g(); } catch (e) { return null; } }
function b() { try { return g(); } catch (e) { return undefined; } }
function c() { try { return g(); } catch (e) { throw e; } }
`);
  const got = metric(d, invFor('no-catch-return-null'), 'no-catch-return-null');
  expect('E2: catch-return-null/undefined counted (= 2), rethrow not', got === 2, `got ${got}`);
}

// E3 (python): `except: pass` counted; a handler that raises is not.
{
  const d = dirWith('a.py', `def f():
    try:
        g()
    except Exception:
        pass

def h():
    try:
        g()
    except Exception as e:
        raise
`);
  const got = metric(d, invFor('no-except-pass'), 'no-except-pass');
  expect('E3: except-pass counted (= 1), raising handler not', got === 1, `got ${got}`);
}

// E4 (go): the empty err-check block and the discarded err are counted; a handled err is not.
{
  const d = dirWith('a.go', `package p

func f() {
	if err != nil {}
	_ = err
}

func g() {
	if err != nil {
		return
	}
}
`);
  const got = metric(d, invFor('no-swallowed-err'), 'no-swallowed-err');
  expect('E4: empty err block + discarded err counted (= 2), handled err not', got === 2, `got ${got}`);
}

console.log(failed === 0 ? '\nPASS: swallowed-error tenets E1–E4 count masking patterns, honor suppression ✅' : `\nFAIL: ${failed}`);
process.exit(failed ? 1 : 0);
