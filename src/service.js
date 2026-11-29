/**
 * Service layer shared by the UI resolvers and the Rovo actions.
 * It loads the project model once and runs the deterministic rules on it.
 */
import { analyze, coverage, impact, goalsOf, LEVEL_LABELS, formatAsil } from './engine/trace.js';
import { loadProject, getIssueBasics } from './data/jira.js';

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const REQUIREMENT_LEVELS = ['safety-goal', 'fsr', 'tsr'];

function sortFindings(findings) {
  return [...findings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.key.localeCompare(b.key, 'en', { numeric: true }),
  );
}

/**
 * Whole-project report. options are passed to loadProject; the Rovo actions use
 * { createBaselines: false } so a question never writes to storage.
 */
export async function projectReport(projectKey, options = {}) {
  const model = await loadProject(projectKey, options);
  const findings = sortFindings(analyze(model));
  const bySeverity = { high: 0, medium: 0, low: 0 };
  for (const f of findings) bySeverity[f.severity] += 1;
  const byKey = new Map(model.nodes.map((n) => [n.key, n]));
  return {
    projectKey,
    truncated: model.truncated,
    itemCount: model.nodes.length,
    linkCount: model.links.length,
    bySeverity,
    coverage: coverage(model, findings),
    findings: findings.map((f) => ({
      ...f,
      summary: byKey.get(f.key) ? byKey.get(f.key).summary : '',
      level: byKey.get(f.key) ? LEVEL_LABELS[byKey.get(f.key).level] : '',
      goals: goalsOf(model, f.key)
        .filter((k) => k !== f.key)
        .map((k) => `${k} (ASIL ${formatAsil(byKey.get(k).asil)})`),
    })),
  };
}

/** How the baseline of one parent->child link was recorded, for the panel. */
function reviewInfo(ack) {
  if (!ack) return null;
  if (typeof ack === 'string' || ack.auto) return { kind: 'first-seen', at: ack.at || null };
  return { kind: 'reviewed', by: ack.by, at: ack.at };
}

export async function issueReport(issueKey, options = {}) {
  const basics = await getIssueBasics(issueKey);
  if (!basics.level) return { issueKey, projectKey: basics.projectKey, classified: false };

  // Read this issue directly as well, so a classification saved seconds ago is not lost to index lag.
  const model = await loadProject(basics.projectKey, { ...options, overlay: issueKey });
  const byKey = new Map(model.nodes.map((n) => [n.key, n]));
  const me = byKey.get(issueKey);
  const describe = (k) => {
    const n = byKey.get(k);
    return {
      key: k, summary: n.summary, level: LEVEL_LABELS[n.level], status: n.status,
      asil: REQUIREMENT_LEVELS.includes(n.level) ? formatAsil(n.asil) : '',
    };
  };
  const findings = sortFindings(analyze(model)).filter((f) => f.key === issueKey || (f.related || []).includes(issueKey));
  const level = me ? me.level : basics.level;
  return {
    issueKey,
    projectKey: basics.projectKey,
    classified: true,
    truncated: model.truncated,
    level,
    levelLabel: LEVEL_LABELS[level],
    isRequirement: REQUIREMENT_LEVELS.includes(level),
    asil: me ? formatAsil(me.asil) : basics.asil || 'not set',
    asilRaw: basics.asil,
    upstream: model.links.filter((l) => l.to === issueKey).map((l) => ({
      ...describe(l.from), review: reviewInfo(model.acks[`${l.from}->${issueKey}`]),
    })),
    downstream: model.links.filter((l) => l.from === issueKey).map((l) => describe(l.to)),
    impact: impact(model, issueKey).map((x) => ({ ...x, level: LEVEL_LABELS[x.level] })),
    findings,
  };
}

/** Plain-text versions for Rovo: short, factual, every line names its issue key. */
export function reportToText(report) {
  const lines = [
    `Trace Guard check for project ${report.projectKey}: ${report.itemCount} classified items, ${report.linkCount} trace links.`,
    `Findings: ${report.bySeverity.high} high, ${report.bySeverity.medium} medium, ${report.bySeverity.low} low.`,
    'Scope: Trace Guard checks trace links, ASIL inheritance and decomposition notation. It does not judge independence of decomposed elements or certify compliance.',
  ];
  if (report.truncated) lines.push('Note: only the first 1000 classified items were checked, so some links may be missing.');
  for (const c of report.coverage) {
    lines.push(`Safety goal ${c.key} (ASIL ${c.asil}): ${c.clean} of ${c.requirements} requirements below it have no high findings; ${c.testsPassed} of ${c.tests} verification tests below it are completed.`);
  }
  for (const f of report.findings) {
    const goal = f.goals && f.goals.length ? ` Under safety goal ${f.goals.join(', ')}.` : '';
    lines.push(`[${f.severity}] ${f.key} (${f.level}): ${f.message}${f.related && f.related.length ? ` Related: ${f.related.join(', ')}.` : ''}${goal}`);
  }
  return lines.join('\n');
}

export function impactToText(r) {
  if (!r.classified) return `${r.issueKey} is not classified in Trace Guard, so it has no trace chain.`;
  const lines = [`${r.issueKey} is a ${r.levelLabel}${r.isRequirement ? ` with ASIL ${r.asil}` : ''}.`];
  if (r.truncated) lines.push('Note: only the first 1000 classified items in the project were checked.');
  lines.push(r.upstream.length ? `Upstream: ${r.upstream.map((u) => `${u.key} (${u.level})`).join(', ')}.` : 'Upstream: none.');
  if (r.impact.length === 0) {
    lines.push('Nothing is traced below it, so a change affects no other item.');
  } else {
    lines.push(`A change to ${r.issueKey} affects ${r.impact.length} downstream items:`);
    for (const x of r.impact) lines.push(`- ${x.key} (${x.level}, ${x.depth} step${x.depth > 1 ? 's' : ''} down): ${x.summary}`);
  }
  for (const f of r.findings) lines.push(`[${f.severity}] ${f.key}: ${f.message}`);
  return lines.join('\n');
}
