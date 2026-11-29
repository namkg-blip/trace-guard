// Runs the rule engine on the demo spec without Jira, to check what the demo button should show.
// Run: node test/demo-sim.mjs
import { DEMO_SPEC } from '../src/data/demo-spec.js';
import { analyze, coverage, parseAsil } from '../src/engine/trace.js';

const nodes = DEMO_SPEC.items.map((i) => ({
  key: i.ref, summary: i.summary, level: i.level, asil: parseAsil(i.asil),
  statusCategory: i.done ? 'done' : 'new', result: i.result || '', versionHash: 'v',
}));
const links = DEMO_SPEC.links.map(([from, to]) => ({ from, to }));
const findings = analyze({ nodes, links });
console.log(`items ${nodes.length}, links ${links.length}`);
for (const f of findings) console.log(`${f.severity} ${f.key} ${f.rule}: ${f.message}`);
for (const c of coverage({ nodes, links }, findings)) console.log(JSON.stringify(c));
