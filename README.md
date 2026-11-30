# Trace Guard for Jira

Safety requirement traceability checks for automotive teams that keep their safety case in Jira.

Trace Guard follows the trace chain **safety goal, functional safety requirement, technical safety requirement, design element, verification test** and reports, with deterministic rules:

| Rule | Severity | What it catches |
|---|---|---|
| Missing downstream trace | high | A safety goal with no functional safety requirement, a functional safety requirement with no technical safety requirement, or a technical safety requirement without a design element (directly) and its own verification test (directly, or below a design element no other TSR shares) |
| Not traced upstream | high (medium for tests) | Anything except a safety goal with no parent in the project |
| Traced only outside this project | medium | An item whose only links go to another project; Trace Guard does not follow them |
| Trace skips a level | medium | For example a safety goal linked straight to a technical safety requirement. Tests may trace to any requirement or design element |
| ASIL not set / not readable | high | Safety goals and requirements without a usable ASIL |
| Safety goal rated QM | medium | A safety goal whose ASIL is QM |
| ASIL lower than parent | high | A requirement rated below the highest ASIL of its parents, with no decomposition recorded |
| Decomposition source mismatch | high | A decomposed requirement whose bracket is not the original ASIL above it, whose rating exceeds the rating it splits, or a safety goal written with a bracket |
| Invalid decomposition pair | high | The decomposed children of a parent cannot be grouped into pairs that are each a listed pair for the parent's ASIL or a pair with higher ratings (for example `B(D) + A(D)` under D is invalid; `C(D) + B(D)` is accepted) |
| Decomposition notation dropped | medium | A child of a decomposed parent written `B` instead of `B(D)`, so the decomposition is no longer visible |
| Decomposed parts share an element | high | The two parts of a valid decomposition are allocated to the same design element or requirement below. A shared verification test is fine |
| Suspect link | high | The parent's summary, description or ASIL changed after the baseline of the link. Summary or description edits made before Trace Guard first saw the link are caught by a trigger; ASIL changes made in the panel are always caught. Changing an issue's level or removing it marks its links as needing review again |
| Test not completed | low | A verification test with no recorded result whose Jira status is not in the Done category, or a recorded pass on a test still open in Jira |
| Link points the wrong way | medium | A link of a type with a declared direction is written the other way round from the trace levels |
| Test not specific to a requirement | medium | A technical safety requirement whose only tests sit below a design element shared with other requirements; link a test directly |
| Test not passed | high | A test with a recorded result of failed, or closed with a resolution such as Won't Do, Duplicate or Failed |

The bracket names the original ASIL, which is normally the ASIL of the safety goal above. Decomposition can be repeated: `D` to `B(D) + B(D)`, then a `B(D)` requirement may be refined by children that keep `B(D)` or split again into `A(D) + A(D)` or `B(D) + QM(D)`. The bracket always keeps the original ASIL. Several decompositions under one parent are accepted when the parts can be grouped into valid pairs. Tests may also trace to a safety goal (vehicle-level validation); they are not counted in the verified measure, which looks at technical safety requirements.

**Scope.** Trace Guard checks trace links, ASIL inheritance and the notation and pairing of decompositions. It does not judge whether decomposed elements are independent (dependent failure analysis), it counts a requirement as verified only when all its own tests have a recorded pass and nothing on the way has changed since (a test that is merely closed in Jira is shown separately), and it is not a certification tool.

The checks are plain JavaScript rules (`src/engine/trace.js`) with unit tests (`npm test`). The Rovo agent only explains what the rules found; it never decides whether a trace is valid and does not re-rank findings.

## Where it shows up

- **Issue panel "Trace Guard"** (add it from the issue's apps menu): classify an issue (level, ASIL, for a decomposed requirement the original ASIL, and for a test its result), see its upstream and downstream chain with who reviewed each upstream link and when, its findings, which items a change would affect, and its classification history. Users who can edit the issue can change the classification, remove it from the trace, and record a review of a suspect link.
- **Project page "Trace Guard"** (a project tab, under More if hidden): per safety goal a *traced* bar (requirements with no high finding) and a *verified* bar (technical safety requirements whose own tests all have a recorded pass, with no change to the requirement or its design element since; this counts test evidence only, ASIL findings are shown next to it), every finding numbered in the order to fix it, how many links a person has reviewed against the current version, and the trace link type setting. An empty project offers **Add demo safety case**.
- **Rovo agent "Trace Guard"** with two read-only actions: *Check project trace* and *Change impact*.

## How data is stored

- Level, ASIL and test result: issue property `traceguard`, indexed for JQL, for example `issue.property[traceguard].level = "tsr"`. No custom field or screen setup is needed.
- Links: the higher level is treated as upstream. For a directional link type (different inward and outward wording, such as "implements / is implemented by"), project and Jira administrators can say which side of the wording is upstream; a link written the other way round is then reported (medium) while the trace still follows the levels. Symmetric types such as Relates have no direction to read. By default only link types whose name means a trace relation count (Relates, and types named like verifies, implements, satisfies, refines, derives, traces or covers); blocks, duplicates, clones and splits never count. Project and Jira administrators can choose the trace link types on the project page. The higher level is treated as upstream. Links between two items of the same level are ignored, and links to issues in other projects are not followed.
- Forge storage, one key per record so concurrent users do not overwrite each other:
  - one review baseline per trace link: a hash of the parent's summary, description and ASIL, and the time, marked "first seen" when recorded automatically, or with the reviewer's Atlassian account ID when a person reviewed it;
  - the classification history of each issue, one record per change made in the panel: who, when, before and after (changes made directly through the REST API or automation are not recorded);
  - project settings and a demo data marker.
- An issue-updated trigger records a summary or description edit of a parent made before Trace Guard first saw the link, if the child was already classified at that time.
- UI and Rovo calls to Jira run as the current user, so Jira permissions apply as usual; the trigger has no user and reads issue properties and links as the app. No data leaves Atlassian. The Rovo actions never write anything.
- Measured on a Forge demo site with 210 classified items and 200 trace links: the project page opened in about 13 seconds the first time (when Trace Guard records all baselines) and about 4 seconds after that, inside the 25 second limit. Trace Guard reads up to 1000 classified items and records at most 250 new baselines per open; larger projects were not measured, and above 1000 items the app shows a warning.

## Trying it (for judges)

1. Install the app with the installation link from the submission.
2. Create an empty Jira software project (tested with the Kanban template), or open an existing empty one.
3. In the project, open the **Trace Guard** tab (under More if hidden) and click **Add demo safety case**. It creates 25 fictional issues (a power seat, its backrest lock and a brake light) and 21 links as you, then waits (up to about 30 seconds) until Jira has indexed them.
4. Expected result: 3 high, 1 medium and 1 low finding. Number 1 is the invalid decomposition `B(D) + A(D)` under the ASIL D goal; numbers 2 and 3 are a requirement with no test whose ASIL (A) is lower than its parent (C). The power seat goal shows 2 of 3 technical safety requirements verified, the backrest goal 0 of 3 requirements traced, the brake light goal 0 of 1 verified.
5. Open the issue with the lower ASIL (the finding links to it) and add the **Trace Guard** panel from the issue's apps menu. Click **Edit classification**, set ASIL C and save: the ASIL finding disappears and the classification history shows the change. Because the ASIL changed, its design element below now shows a suspect link; that is the next step.
6. Open that design element (or edit the description of any requirement that has items below it and open a child), then click **I reviewed this against ...**. The Review column shows who and when.
7. Rovo (on a site with Rovo): open Rovo chat, choose the **Trace Guard** agent, and ask "What are the open trace gaps in project <KEY>?" or "What is affected if I change <KEY>-2?".

The demo data is invented. It does not come from any real vehicle, supplier or company.

## Development

```
npm install
npm test                  # rule engine unit tests
node test/demo-sim.mjs    # what the demo button should show, without Jira
forge deploy
forge install --site <your-site>.atlassian.net --product jira
```

License: MIT.
