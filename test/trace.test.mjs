// Unit tests for the rule engine. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, coverage, impact, goalsOf, parseAsil } from '../src/engine/trace.js';

const n = (key, level, asil, extra = {}) => ({
  key, summary: key, level, asil: parseAsil(asil), statusCategory: 'done', versionHash: 'v1', ...extra,
});
const rules = (findings, key) => findings.filter((f) => f.key === key).map((f) => f.rule).sort();

// A clean chain: SG(D) -> FSR(D) -> TSR(D) -> design + test
const clean = () => ({
  nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'D'), n('TSR-1', 'tsr', 'D'),
    n('DES-1', 'design', null), n('TST-1', 'test', null)],
  links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'FSR-1', to: 'TSR-1' },
    { from: 'TSR-1', to: 'DES-1' }, { from: 'TSR-1', to: 'TST-1' }],
});

// Add a TSR with its own design and test under a parent.
const addTsr = (m, key, asil, parent) => {
  m.nodes.push(n(key, 'tsr', asil), n(`D-${key}`, 'design', null), n(`T-${key}`, 'test', null));
  m.links.push({ from: parent, to: key }, { from: key, to: `D-${key}` }, { from: key, to: `T-${key}` });
};

// ---------- parsing ----------
test('parseAsil reads plain and decomposed notation', () => {
  assert.deepEqual(parseAsil('D'), { rating: 'D', decomposedFrom: null });
  assert.deepEqual(parseAsil('ASIL B(D)'), { rating: 'B', decomposedFrom: 'D' });
  assert.deepEqual(parseAsil('qm (b)'), { rating: 'QM', decomposedFrom: 'B' });
  assert.equal(parseAsil('E').invalid, 'E');
  assert.equal(parseAsil('').rating, null);
});

// ---------- R1 missing downstream / R2 orphan / R3 level skip ----------
test('clean chain has no findings', () => {
  assert.deepEqual(analyze(clean()), []);
});

test('missing test under TSR is reported, design alone is not enough', () => {
  const m = clean();
  m.links = m.links.filter((l) => l.to !== 'TST-1');
  const f = analyze(m);
  assert.deepEqual(rules(f, 'TSR-1'), ['missing-downstream']);
  assert.deepEqual(rules(f, 'TST-1'), ['orphan']);
});

test('a test below the design element counts for the TSR (TSR -> design -> test)', () => {
  const m = clean();
  m.links = m.links.filter((l) => l.to !== 'TST-1');
  m.links.push({ from: 'DES-1', to: 'TST-1' });
  assert.deepEqual(analyze(m), []);
});

test('a vehicle-level test may trace to a safety goal', () => {
  const m = clean();
  m.nodes.push(n('VAL-1', 'test', null));
  m.links.push({ from: 'SG-1', to: 'VAL-1' });
  assert.deepEqual(analyze(m), []);
});

test('goal linked straight to a TSR is a level skip', () => {
  const m = clean();
  m.links.push({ from: 'SG-1', to: 'TSR-1' });
  assert.deepEqual(rules(analyze(m), 'TSR-1'), ['level-skip']);
});

// ---------- R4 ASIL presence ----------
test('missing ASIL, unreadable ASIL, and a QM safety goal', () => {
  const m = clean();
  m.nodes[1] = n('FSR-1', 'fsr', null);
  m.nodes[2] = n('TSR-1', 'tsr', 'E');
  const f = analyze(m);
  assert.deepEqual(rules(f, 'FSR-1'), ['asil-missing']);
  assert.deepEqual(rules(f, 'TSR-1'), ['asil-invalid']);

  const q = clean();
  q.nodes = q.nodes.map((x) => (['SG-1', 'FSR-1', 'TSR-1'].includes(x.key) ? { ...x, asil: parseAsil('QM') } : x));
  assert.deepEqual(rules(analyze(q), 'SG-1'), ['goal-qm']);
});

// ---------- R5 inheritance ----------
test('ASIL lower than parent without decomposition is an error', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B');
  assert.deepEqual(rules(analyze(m), 'TSR-1'), ['asil-lower-than-parent']);
});

test('the highest of several parents is inherited', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B');
  m.nodes.push(n('FSR-2', 'fsr', 'D'));
  m.links.push({ from: 'SG-1', to: 'FSR-2' }, { from: 'FSR-2', to: 'TSR-1' });
  assert.deepEqual(rules(analyze(m), 'TSR-1'), ['asil-lower-than-parent']);
  // with the stronger parent rated B, B is enough
  m.nodes[1] = n('FSR-1', 'fsr', 'B(D)');
  m.nodes[5] = n('FSR-2', 'fsr', 'B(D)');
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  assert.deepEqual(analyze(m).filter((f) => f.key === 'TSR-1'), []);
});

// ---------- decomposition ----------
test('valid decomposition D -> B(D) + B(D) passes', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  assert.deepEqual(analyze(m), []);
});

test('invalid pair D -> B(D) + A(D) is reported on the parent, higher rating first', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'A(D)', 'FSR-1');
  const f = analyze(m);
  assert.deepEqual(rules(f, 'FSR-1'), ['decomposition-pair']);
  assert.match(f.find((x) => x.key === 'FSR-1').message, /^B\(D\) \+ A\(D\) is not a valid/);
});

test('single decomposed child is reported', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  assert.deepEqual(rules(analyze(m), 'FSR-1'), ['decomposition-pair']);
});

test('decomposition naming the wrong original ASIL is reported', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'A(C)');
  assert.ok(rules(analyze(m), 'TSR-1').includes('decomposition-source'));
});

test('children that repeat a decomposed parent (B(D) under B(D)) are refinement, not errors', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-2');
  assert.deepEqual(analyze(m), []);
});

test('repeated decomposition B(D) -> A(D) + A(D) is valid', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'A(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'A(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  assert.deepEqual(analyze(m), []);
});

test('repeated decomposition must keep the original ASIL in brackets', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'A(B)', 'FSR-1');
  addTsr(m, 'TSR-2', 'A(B)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  const f = analyze(m);
  assert.ok(rules(f, 'TSR-1').includes('decomposition-source'));
  assert.ok(rules(f, 'TSR-2').includes('decomposition-source'));
});

// ---------- R6 suspect ----------
test('suspect link: wording differs for automatic and human baselines', () => {
  const m = clean();
  m.nodes[1] = n('FSR-1', 'fsr', 'D', { versionHash: 'v2' });
  const auto = analyze({ ...m, acks: { 'FSR-1->TSR-1': { h: 'v1', auto: true } } });
  assert.deepEqual(rules(auto, 'TSR-1'), ['suspect']);
  assert.match(auto[0].message, /nobody has reviewed it/);
  const human = analyze({ ...m, acks: { 'FSR-1->TSR-1': { h: 'v1', by: 'acc-1', at: '2026-11-30' } } });
  assert.match(human[0].message, /last reviewed against it/);
  assert.deepEqual(analyze({ ...m, acks: { 'FSR-1->TSR-1': { h: 'v2', by: 'acc-1' } } }), []);
  // older string baselines still work
  assert.deepEqual(rules(analyze({ ...m, acks: { 'FSR-1->TSR-1': 'v1' } }), 'TSR-1'), ['suspect']);
});

// ---------- R7 tests ----------
test('open test is low, test closed as failed or won\'t do is high', () => {
  const m = clean();
  m.nodes[4] = n('TST-1', 'test', null, { statusCategory: 'indeterminate' });
  assert.deepEqual(rules(analyze(m), 'TST-1'), ['test-open']);
  m.nodes[4] = n('TST-1', 'test', null, { resolution: "Won't Do" });
  assert.deepEqual(rules(analyze(m), 'TST-1'), ['test-not-passed']);
  m.nodes[4] = n('TST-1', 'test', null, { resolution: 'Done' });
  assert.deepEqual(analyze(m), []);
});

// ---------- coverage, impact, goals ----------
test('coverage counts traced requirements and passed tests separately', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B');
  m.nodes[4] = n('TST-1', 'test', null, { statusCategory: 'new' });
  const c = coverage(m, analyze(m));
  assert.deepEqual(c, [{ key: 'SG-1', summary: 'SG-1', asil: 'D', requirements: 2, clean: 1, goalClean: true, tsrs: 1, tsrsVerified: 0, tsrsVerifiedWithFindings: 0, tsrsNeedReverification: 0, tsrsCompletedNoResult: 0 }]);
});

test('a TSR with no test counts as not verified even when every existing test passed', () => {
  const m = clean();
  m.nodes[4] = n('TST-1', 'test', null, { result: 'pass' });
  addTsr(m, 'TSR-2', 'D', 'FSR-1');
  m.links = m.links.filter((l) => l.to !== 'T-TSR-2');
  m.nodes = m.nodes.filter((x) => x.key !== 'T-TSR-2');
  const c = coverage(m, analyze(m))[0];
  assert.equal(c.tsrs, 2);
  assert.equal(c.tsrsVerified, 1);
});

test('verified needs a recorded pass; done without a result is counted separately', () => {
  const m = clean(); // TST-1 is done in Jira, no result recorded
  const c = coverage(m, analyze(m))[0];
  assert.equal(c.tsrsVerified, 0);
  assert.equal(c.tsrsCompletedNoResult, 1);
});

test('a decomposition error counts against both children in coverage', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'A(D)', 'FSR-1');
  const c = coverage(m, analyze(m))[0];
  assert.equal(c.requirements, 3);
  assert.equal(c.clean, 0);
});

test('impact lists everything downstream with depth', () => {
  assert.deepEqual(impact(clean(), 'FSR-1').map((x) => [x.key, x.depth]), [['TSR-1', 1], ['DES-1', 2], ['TST-1', 2]]);
});

test('goalsOf walks upstream to the safety goals', () => {
  const m = clean();
  assert.deepEqual(goalsOf(m, 'TST-1'), ['SG-1']);
  assert.deepEqual(goalsOf(m, 'SG-1'), ['SG-1']);
});

// ---------- R2 additions ----------
test('repeated decomposition B(D) -> B(D) + QM(D) is valid', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'QM(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  assert.deepEqual(analyze(m), []);
});

test('a decomposed rating higher than the rating it splits is reported', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'C(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'QM(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  assert.ok(rules(analyze(m), 'TSR-1').includes('decomposition-source'));
});

test('dropping the bracket below a decomposed parent is a medium finding', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'B', 'FSR-1');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-2');
  const f = analyze(m);
  assert.deepEqual(rules(f, 'TSR-1'), ['decomposition-notation-lost']);
  assert.equal(f.find((x) => x.key === 'TSR-1').severity, 'medium');
});

test('decomposed parts that share a child are flagged for an independence check', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  m.links.push({ from: 'TSR-2', to: 'DES-1' });
  const f = analyze(m);
  assert.deepEqual(rules(f, 'FSR-1'), ['decomposition-shared']);
  assert.match(f.find((x) => x.key === 'FSR-1').message, /DES-1/);
});

test('an item linked only to another project is not called an orphan', () => {
  const m = clean();
  m.nodes[0] = undefined;
  m.nodes = m.nodes.filter(Boolean);
  m.links = m.links.filter((l) => l.from !== 'SG-1');
  m.nodes[0] = { ...m.nodes[0], externalLinks: ['HARA-7'] };
  assert.deepEqual(rules(analyze(m), 'FSR-1'), ['upstream-outside']);
});

test('a recorded test result wins over the Jira status', () => {
  const m = clean();
  m.nodes[4] = n('TST-1', 'test', null, { statusCategory: 'done', result: 'pass' });
  assert.deepEqual(analyze(m), []);
  m.nodes[4] = n('TST-1', 'test', null, { statusCategory: 'new', result: 'pass' });
  assert.deepEqual(rules(analyze(m), 'TST-1'), ['test-open']);
  m.nodes[4] = n('TST-1', 'test', null, { statusCategory: 'done', result: 'fail' });
  assert.deepEqual(rules(analyze(m), 'TST-1'), ['test-not-passed']);
  assert.equal(coverage(m, analyze(m))[0].tsrsVerified, 0);
});

test('a safety goal written with a decomposition bracket is reported', () => {
  const m = clean();
  m.nodes[0] = n('SG-1', 'safety-goal', 'B(D)');
  assert.ok(rules(analyze(m), 'SG-1').includes('decomposition-source'));
});

test('ties between equally rated parents are resolved the same way every time', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-2', 'fsr', 'B(D)'), n('FSR-1', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'A(D)', 'FSR-1');
  m.links.push({ from: 'FSR-2', to: 'TSR-1' });
  const a = analyze(m).filter((f) => f.key === 'TSR-1');
  m.nodes.reverse();
  const b = analyze(m).filter((f) => f.key === 'TSR-1');
  assert.deepEqual(a, b);
});

// ---------- R3 additions ----------
test('a test reached only through a shared design element does not verify another TSR', () => {
  // TSR-1 and TSR-2 share DES-X; only TSR-2 has its own test below DES-X? No: the test hangs under DES-X.
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'B'), n('FSR-1', 'fsr', 'B'), n('TSR-1', 'tsr', 'B'), n('TSR-2', 'tsr', 'B'),
      n('DES-X', 'design', null), n('TST-X', 'test', null, { result: 'pass' })],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'FSR-1', to: 'TSR-1' }, { from: 'FSR-1', to: 'TSR-2' },
      { from: 'TSR-1', to: 'DES-X' }, { from: 'TSR-2', to: 'DES-X' }, { from: 'DES-X', to: 'TST-X' }],
  };
  const f = analyze(m);
  assert.deepEqual(rules(f, 'TSR-1'), ['test-not-specific']);
  assert.deepEqual(rules(f, 'TSR-2'), ['test-not-specific']);
  assert.equal(f.find((x) => x.key === 'TSR-1').severity, 'medium');
  assert.equal(coverage(m, f)[0].tsrsVerified, 0);
});

test('decomposed parts sharing only a test are fine; sharing a design element is high', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  m.links.push({ from: 'TSR-2', to: 'TST-1' });
  assert.deepEqual(analyze(m), []);
  m.links.push({ from: 'TSR-2', to: 'DES-1' });
  const f = analyze(m);
  assert.deepEqual(rules(f, 'FSR-1'), ['decomposition-shared']);
  assert.equal(f.find((x) => x.key === 'FSR-1').severity, 'high');
});

test('a refining child next to a full repeated split is not counted in the pair', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'A(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'A(D)', 'FSR-1');
  addTsr(m, 'TSR-R', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  assert.deepEqual(analyze(m), []);
});

test('resolution names are matched whole, not as substrings', () => {
  const m = clean();
  m.nodes[4] = n('TST-1', 'test', null, { resolution: 'Failsafe verified' });
  assert.deepEqual(analyze(m), []);
  m.nodes[4] = n('TST-1', 'test', null, { resolution: 'Failed' });
  assert.deepEqual(rules(analyze(m), 'TST-1'), ['test-not-passed']);
});

test('a decomposition with higher ratings than a listed pair is accepted (C(D) + B(D) under D)', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'C(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  assert.deepEqual(analyze(m), []);
  m.nodes[2] = n('TSR-1', 'tsr', 'QM(D)');
  m.nodes = m.nodes.map((x) => (x.key === 'TSR-2' ? n('TSR-2', 'tsr', 'B(D)') : x));
  assert.deepEqual(rules(analyze(m), 'FSR-1'), ['decomposition-pair']);
});

test('a parent edited before the first baseline is reported with its own wording', () => {
  const m = clean();
  const f = analyze({ ...m, acks: { 'FSR-1->TSR-1': { h: 'changed-before-first-baseline', auto: true } } });
  assert.deepEqual(rules(f, 'TSR-1'), ['suspect']);
  assert.match(f[0].message, /edited after this link was made/);
});

// ---------- R4 additions ----------
test('a failed own test keeps the requirement unverified even if another test passed', () => {
  const m = clean();
  m.nodes[4] = n('TST-1', 'test', null, { result: 'pass' });
  m.nodes.push(n('TST-2', 'test', null, { result: 'fail' }));
  m.links.push({ from: 'TSR-1', to: 'TST-2' });
  assert.equal(coverage(m, analyze(m))[0].tsrsVerified, 0);
});

test('a requirement changed after its test passed needs re-verification', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'D', { versionHash: 'v2' });
  m.nodes[4] = n('TST-1', 'test', null, { result: 'pass' });
  const f = analyze({ ...m, acks: { 'TSR-1->TST-1': { h: 'v1', by: 'acc-1' } } });
  const c = coverage(m, f)[0];
  assert.equal(c.tsrsVerified, 0);
  assert.equal(c.tsrsNeedReverification, 1);
});

test('two valid decompositions under one parent are accepted', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'C(D)', 'FSR-1');
  addTsr(m, 'TSR-4', 'A(D)', 'FSR-1');
  assert.deepEqual(analyze(m), []);
  addTsr(m, 'TSR-5', 'A(D)', 'FSR-1');
  assert.deepEqual(rules(analyze(m), 'FSR-1'), ['decomposition-pair']);
});

test('a decomposed child with a second, unrelated parent does not raise a pair error there', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  m.nodes.push(n('FSR-B', 'fsr', 'B'));
  m.links.push({ from: 'SG-1', to: 'FSR-B' }, { from: 'FSR-B', to: 'TSR-1' });
  const f = analyze(m);
  assert.ok(!rules(f, 'FSR-B').includes('decomposition-pair'));
});

test('B(D) -> B(D) + QM(D) next to another refining B(D) child is accepted', () => {
  const m = {
    nodes: [n('SG-1', 'safety-goal', 'D'), n('FSR-1', 'fsr', 'B(D)'), n('FSR-2', 'fsr', 'B(D)')],
    links: [{ from: 'SG-1', to: 'FSR-1' }, { from: 'SG-1', to: 'FSR-2' }],
  };
  addTsr(m, 'TSR-1', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-2', 'QM(D)', 'FSR-1');
  addTsr(m, 'TSR-R', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-2');
  assert.deepEqual(analyze(m), []);
});

test('a TSR changed after a test below its design element passed needs re-verification', () => {
  const m = clean();
  m.links = m.links.filter((l) => l.to !== 'TST-1');
  m.links.push({ from: 'DES-1', to: 'TST-1' });
  m.nodes[2] = n('TSR-1', 'tsr', 'D', { versionHash: 'v2' });
  m.nodes[4] = n('TST-1', 'test', null, { result: 'pass' });
  const f = analyze({ ...m, acks: { 'TSR-1->DES-1': { h: 'v1', by: 'acc-1' } } });
  const c = coverage(m, f)[0];
  assert.equal(c.tsrsVerified, 0);
  assert.equal(c.tsrsNeedReverification, 1);
});

test('four decomposed parts on one element are flagged pair by pair', () => {
  const m = clean();
  m.nodes[2] = n('TSR-1', 'tsr', 'B(D)');
  addTsr(m, 'TSR-2', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-3', 'B(D)', 'FSR-1');
  addTsr(m, 'TSR-4', 'B(D)', 'FSR-1');
  for (const k of ['TSR-2', 'TSR-3', 'TSR-4']) m.links.push({ from: k, to: 'DES-1' });
  assert.ok(rules(analyze(m), 'FSR-1').includes('decomposition-shared'));
});

test('a reclassified issue makes its links need review again', () => {
  const m = clean();
  const f = analyze({ ...m, acks: { 'FSR-1->TSR-1': { h: 'classification-changed', auto: true } } });
  assert.deepEqual(rules(f, 'TSR-1'), ['suspect']);
  assert.match(f[0].message, /classification/);
});

test('a link written against its declared direction is reported, the trace still follows levels', () => {
  const m = clean();
  m.links = m.links.map((l) => (l.to === 'TSR-1' ? { ...l, linkType: 'Implements', reversed: true } : l));
  const f = analyze(m);
  assert.deepEqual(rules(f, 'TSR-1'), ['link-direction']);
  assert.equal(f[0].severity, 'medium');
  assert.equal(f.filter((x) => x.rule !== 'link-direction').length, 0);
});

// The default trace link rule lives in src/data/jira.js, which imports Forge modules, so the
// test reads the two patterns from the source text. A control character in the source (a
// "\b" that became a backspace) once made the default rule match nothing.
test('default trace link rule matches trace-like link type names only', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/data/jira.js', import.meta.url), 'utf8');
  const pick = (name) => {
    const m = src.match(new RegExp(`export const ${name} = /(.+)/i;`));
    return new RegExp(m[1], 'i');
  };
  const trace = pick('DEFAULT_TRACE_LINK');
  const never = pick('NON_TRACE_LINK');
  const isTrace = (n) => trace.test(n) && !never.test(n);
  for (const n of ['Relates', 'Traces', 'Verifies', 'Implements', 'Satisfies', 'Refines', 'Derives', 'Covers']) {
    assert.equal(isTrace(n), true, n);
  }
  for (const n of ['Blocks', 'Duplicate', 'Cloners', 'Discovery - Connected', 'Problem/Incident', 'Action item']) {
    assert.equal(isTrace(n), false, n);
  }
});

// Every source, config and doc file of the app is plain text: no control characters other than
// tab, line feed and carriage return (a "\b" once became a backspace inside a regular expression).
test('no control characters in any app source, config or doc file', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { join, extname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const exts = new Set(['.js', '.jsx', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.svg', '']);
  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (exts.has(extname(e.name))) files.push(p);
    }
  };
  await walk(root);
  assert.ok(files.length >= 15, `only ${files.length} files found`);
  const bad = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});
