/**
 * Rovo actions. Each one runs the same deterministic rules as the UI and returns plain text.
 * The agent explains results; it never decides whether a trace is valid. Actions never write.
 */
import { projectReport, issueReport, reportToText, impactToText } from '../service.js';
import { onIssueUpdated } from '../data/jira.js';

const clean = (v) => String(v || '').trim().toUpperCase();

/** Turn Jira errors into a sentence the agent can pass on. */
function explain(e, what) {
  if (e.status === 404) return `${what} was not found, or you do not have permission to see it.`;
  if (e.status === 403 || e.status === 401) return `You do not have permission to read ${what}.`;
  if (e.status === 400) return `Jira did not accept the request for ${what}. Check the key.`;
  return `Trace Guard could not check ${what} right now (${String(e.message).slice(0, 120)}).`;
}

export async function checkProject(payload) {
  const projectKey = clean(payload.projectKey);
  if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) return 'Please give a Jira project key, for example SAFE.';
  try {
    return reportToText(await projectReport(projectKey, { createBaselines: false }));
  } catch (e) {
    return explain(e, `project ${projectKey}`);
  }
}

export async function changeImpact(payload) {
  const issueKey = clean(payload.issueKey);
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return 'Please give a Jira issue key, for example SAFE-12.';
  try {
    return impactToText(await issueReport(issueKey, { createBaselines: false }));
  } catch (e) {
    return explain(e, `issue ${issueKey}`);
  }
}

/** Trigger handler for avi:jira:updated:issue. */
export async function issueUpdated(event) {
  try {
    await onIssueUpdated(event);
  } catch (e) {
    console.error('Trace Guard issue-updated trigger failed', e.message);
  }
}
