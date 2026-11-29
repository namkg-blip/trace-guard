/**
 * Rovo actions. Each one runs the same deterministic rules as the UI and returns plain text.
 * The agent explains results; it never decides whether a trace is valid.
 */
import { projectReport, issueReport, reportToText, impactToText } from '../service.js';

const clean = (v) => String(v || '').trim().toUpperCase();

export async function checkProject(payload) {
  const projectKey = clean(payload.projectKey);
  if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) return 'Please give a Jira project key, for example SAFE.';
  return reportToText(await projectReport(projectKey, { createBaselines: false }));
}

export async function changeImpact(payload) {
  const issueKey = clean(payload.issueKey);
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return 'Please give a Jira issue key, for example SAFE-12.';
  return impactToText(await issueReport(issueKey, { createBaselines: false }));
}
