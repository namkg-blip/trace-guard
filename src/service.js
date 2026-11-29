/**
 * Service layer shared by the UI resolvers and the Rovo actions.
 * It loads the project model once and runs the deterministic rules on it.
 * Ordering of findings is decided here too (not by the AI): severity, then the highest ASIL
 * of the safety goals above the finding, then issue key.
 */
import { analyze, coverage, impact, goalsOf, LEVEL_LABELS, formatAsil } from './engine/trace.js';
import { loadProject, getIssueBasics, canEditIssue, getHistory } from './data/jira.js';

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const RANK = { QM: 0, A: 1, B: 2, C: 3, D: 4 };
const REQUIREMENT_LEVELS = ['safety-goal', 'fsr', 'tsr'];
const SCOPE_NOTE = 'Scope: Trace Guard checks trace links, ASIL inheritance and decomposition notation and pairing. It does not judge independence of decomposed elements or certify compliance.';

/** Attach the safety goals above each finding and sort deterministically. */
function enrich(findings, model) {
  const byKey = new Map(model.nodes.map((n) => [n.key, n]));
  const withGoals = findings.map((f) => {
    const goalKeys = goalsOf(model, f.key);
    const goalRank = Math.max(-1, ...goalKeys.map((k) => RANK[byKey.get(k).asil.rating] ?? -1));
    return {
      ...f,
      summary: byKey.get(f.key) ? byKey.get(f.key).summary : '',
      level: byKey.get(f.key) ? LEVEL_LABELS[byKey.get(f.key).level] : '',
      goals: goalKeys.filter((k) => k !== f.key).map((k) => `${k} (ASIL ${formatAsil(byKey.get(k).asil)})`),
      goalRank,
    };
  });
  withGoals.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    || b.goalRank - a.goalRank
    || a.key.localeCompare(b.key, 'en', { numeric: true }));
  return withGoals.map((f, i) => ({ ...f, rank: i + 1 }));
}

/**
 * Whole-project report. options are passed to loadProject; the Rovo actions use
 * { createBaselines: false } so a question never writes to storage.
 */
export async function projectReport(projectKey, options = {}) {
  const model = await loadProject(projectKey, options);
  const findings = enrich(analyze(model), model);
  const bySeverity = { high: 0, medium: 0, low: 0 };
  for (const f of findings) bySeverity[f.severity] += 1;
  // A person's review counts only while it still matches the parent's current version.
  const parentHash = new Map(model.nodes.map((n) => [n.key, n.versionHash]));
  const linkAcks = model.links.map((l) => {
    const a = model.acks[`${l.from}->${l.to}`];
    return a && typeof a === 'object' && a.h === parentHash.get(l.from) ? a : null;
  });
  return {
    projectKey,
    truncated: model.truncated,
    itemCount: model.nodes.length,
    linkCount: model.links.length,
    linksReviewedByPerson: linkAcks.filter((a) => a && typeof a === 'object' && !a.auto).length,
    traceLinkTypes: model.settings && model.settings.traceLinkTypes,
    bySeverity,
    coverage: coverage(model, findings),
    findings,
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
  if (!basics.level) {
    return {
      issueKey, projectKey: basics.projectKey, classified: false,
      canEdit: options.withPermissions ? await canEditIssue(issueKey) : false,
      history: options.withHistory ? await getHistory(issueKey, 5) : [],
    };
  }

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
  const all = enrich(analyze(model), model);
  const findings = all.filter((f) => f.key === issueKey || (f.related || []).includes(issueKey));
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
    result: basics.result,
    canEdit: options.withPermissions ? await canEditIssue(issueKey) : false,
    history: options.withHistory ? await getHistory(issueKey, 5) : [],
    externalLinks: me ? me.externalLinks : [],
    upstream: model.links.filter((l) => l.to === issueKey).map((l) => ({
      ...describe(l.from), review: reviewInfo(model.acks[`${l.from}->${issueKey}`]),
    })),
    downstream: model.links.filter((l) => l.from === issueKey).map((l) => describe(l.to)),
    impact: impact(model, issueKey).map((x) => ({ ...x, level: LEVEL_LABELS[x.level] })),
    findings,
  };
}

/** Plain-text versions for Rovo: short and factual; findings are numbered in the order to fix them. */
export function reportToText(report) {
  if (report.itemCount === 0) {
    return `No issues in project ${report.projectKey} are classified in Trace Guard yet. Classify issues in the Trace Guard issue panel, or add the demo safety case from the project's Trace Guard page.`;
  }
  const lines = [
    `Trace Guard check for project ${report.projectKey}: ${report.itemCount} classified items, ${report.linkCount} trace links (${report.linksReviewedByPerson} reviewed by a person).`,
    `Findings: ${report.bySeverity.high} high, ${report.bySeverity.medium} medium, ${report.bySeverity.low} low. They are listed in the order to fix them: severity, then the highest ASIL of the safety goal above, then issue key.`,
    SCOPE_NOTE,
  ];
  if (report.truncated) lines.push('Note: only the first 1000 classified items were checked, so some links may be missing.');
  for (const c of report.coverage) {
    lines.push(`Safety goal ${c.key} (ASIL ${c.asil}): ${c.clean} of ${c.requirements} requirements below it have no high findings; ${c.tsrsVerified} of ${c.tsrs} technical safety requirements below it have a test with a recorded pass${c.tsrsVerifiedWithFindings ? ` (${c.tsrsVerifiedWithFindings} of those still have high findings)` : ''}${c.tsrsNeedReverification ? `; ${c.tsrsNeedReverification} need re-verification because they changed after their test passed` : ''}${c.tsrsCompletedNoResult ? `; ${c.tsrsCompletedNoResult} more have a test that is done but has no recorded result` : ''}.`);
  }
  const LIMIT = 40;
  for (const f of report.findings.slice(0, LIMIT)) {
    const goal = f.goals && f.goals.length ? ` Under safety goal ${f.goals.join(', ')}.` : '';
    lines.push(`${f.rank}. [${f.severity}] ${f.key} (${f.level}): ${f.message}${f.related && f.related.length ? ` Related: ${f.related.join(', ')}.` : ''}${goal}`);
  }
  if (report.findings.length > LIMIT) lines.push(`${report.findings.length - LIMIT} more findings are listed on the project's Trace Guard page.`);
  return lines.join('\n');
}

export function impactToText(r) {
  if (!r.classified) return `${r.issueKey} is not classified in Trace Guard, so it has no trace chain.`;
  const lines = [`${r.issueKey} is a ${r.levelLabel}${r.isRequirement ? ` with ASIL ${r.asil}` : ''}.`, SCOPE_NOTE];
  if (r.truncated) lines.push('Note: only the first 1000 classified items in the project were checked.');
  lines.push(r.upstream.length
    ? `Upstream (listed for context only; Trace Guard calculates change impact downstream): ${r.upstream.map((u) => `${u.key} (${u.level})`).join(', ')}.`
    : 'Upstream: none.');
  if (r.impact.length === 0) {
    lines.push(`Nothing is traced below ${r.issueKey}, so a change to it affects no other traced item.`);
  } else {
    lines.push(`A change to ${r.issueKey} affects ${r.impact.length} downstream items:`);
    for (const x of r.impact) lines.push(`- ${x.key} (${x.level}, ${x.depth} step${x.depth > 1 ? 's' : ''} down): ${x.summary}`);
  }
  for (const f of r.findings) {
    const goal = f.goals && f.goals.length ? ` Under safety goal ${f.goals.join(', ')}.` : '';
    lines.push(`[${f.severity}] ${f.key}: ${f.message}${goal}`);
  }
  return lines.join('\n');
}
