# Trace Guard privacy policy

Last updated: 2026-11-30

Trace Guard is a Forge app that runs entirely on Atlassian's Forge platform. It has no servers of its own and sends no data outside Atlassian.

## What the app processes
- Jira issues in the project you are viewing: summary, description, status, resolution, issue type, issue links and the `traceguard` issue property. Issue text can contain whatever your team writes in it; the app reads it only to check the trace and to compute a short hash.
- All reads run as the current user, so Jira permissions apply as usual.

## What the app stores
- The `traceguard` issue property (trace level and ASIL) on issues you classify. It is stored in your Jira site.
- One record per project in Forge storage with review baselines: pairs of issue keys, a short hash of the parent issue's text, the time, and for a review that a person recorded, that person's Atlassian account ID. The account ID is kept so a review can be traced to who made it.
- One marker per project that the demo data was created.
- No user names, email addresses or issue text are stored by the app.

## What the app does not do
- It does not use analytics or tracking, and it does not share data with third parties.
- The Rovo agent answers from the app's rule results inside Atlassian Rovo; Trace Guard does not send data to any other AI service.

## Removing data
Uninstalling the app removes its Forge storage. Issue properties stay on the issues until deleted through the Jira REST API.

## Contact
Questions: open an issue in the project repository.
