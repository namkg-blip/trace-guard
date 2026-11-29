# Trace Guard privacy policy

Last updated: 2026-11-30

Trace Guard is a Forge app that runs entirely on Atlassian's Forge platform. It has no servers of its own and sends no data outside Atlassian.

## What the app processes
- Jira issues in the project you are viewing: summary, description, status, resolution, issue type, project, issue links and the `traceguard` issue property. Issue text can contain whatever your team writes in it; the app reads it to check the trace, to compute a short hash of the summary, description and ASIL, and to show issue summaries in the app and in Rovo answers.
- Your own Jira permissions on the issue or project (to decide whether you may edit a classification, record a review or change settings), the project's issue types and the site's link types.
- When an issue is updated, an Atlassian event tells the app which issue changed; the app then reads that issue's links and the `traceguard` property of linked issues.
- UI and Rovo reads run as the current user, so Jira permissions apply as usual. The update event runs without a user and reads as the app.

## What the app writes in Jira
- The `traceguard` issue property when you classify an issue, and it deletes the property when you choose "Remove from trace".
- "Add demo safety case" creates 25 fictional issues, 21 issue links and some status transitions in the current project, as you.

## What the app stores
- The `traceguard` issue property (trace level, ASIL and test result) on issues you classify. It is stored in your Jira site.
- In Forge storage:
  - one review baseline per trace link, plus one record per review that a person made: the two issue keys, a short hash of the parent issue's summary, description and ASIL, the time, and for a review that a person recorded, that person's Atlassian account ID (the issue-updated trigger also writes baselines);
  - the classification history of each issue: the Atlassian account ID of the person who changed it, the time, and the level, ASIL and result before and after;
  - project settings (which link types count as trace links) and a marker that the demo data was created.
- Account IDs are kept so a review or a classification change can be traced to who made it. No user names, email addresses or issue text are stored by the app.

## What the app does not do
- It does not use analytics or tracking, and it does not share data with third parties.
- The Rovo agent answers from the app's rule results inside Atlassian Rovo; Trace Guard does not send data to any other AI service.

## Removing data
When the app is uninstalled, its Forge storage is soft-deleted and handled under Atlassian's Forge hosted storage data lifecycle. A reinstall starts with empty storage unless a recovery is requested within the period Atlassian documents. Issue properties stay on the issues until deleted through the Jira REST API or with "Remove from trace" in the issue panel.

## Contact
Questions: open an issue in the project repository.
