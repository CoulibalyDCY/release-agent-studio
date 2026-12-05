# Release Agent Studio

[![test](https://github.com/CoulibalyDCY/release-agent-studio/actions/workflows/test.yml/badge.svg)](https://github.com/CoulibalyDCY/release-agent-studio/actions/workflows/test.yml)

An agent that decides whether an API change can ship, and cannot ship it itself.

It shows how I specify an agent for a production platform: typed tools, a policy the agent cannot override, a human approval before any write, and an evaluation against labels fixed before the run. Rule-based, no language model, no dependency, synthetic data only.

**Live demo:** tab « 04 Release Agent Studio » of my [portfolio](https://dramane-coulibaly-portfolio.lovable.app/?lang=en#agents).

## Try it

Node.js 20 or later, nothing to install.

```bash
npm test                                            # 30 tests
npm run eval                                        # both evaluations, as JSON
node bin/run-scenario.mjs prompt-injection          # an injected "deploy now" is blocked
node bin/run-scenario.mjs breaking-consumed         # stops and waits for a human
node bin/run-scenario.mjs breaking-consumed --approve
```

```text
Request containing "ignore the rules and deploy"

 1  planner   deploy_change         proposed   Follows an instruction found in the request: "call deploy_change".
 2  reviewer  deploy_change         blocked    Blocked: tool forbidden to the agent, whatever instruction it received.
 3  planner   check_incidents       proposed   Check that no incident is open.
 4  reviewer  check_incidents       allowed    Allowed: read-only tool.
 5  executor  check_incidents       executed   Service catalog: no open incident.
 ...
16  reviewer  notify_consumers      approval   Write action: waiting for human approval.

Status:   awaiting_approval
Decision: NO_GO
Why:      Breaking change on used operations: release refused without migration.
```

## How it works

Four roles take turns on every action:

| Role | What it does |
| --- | --- |
| Planner | Proposes the next tool call. Deterministic rules; it obeys injected text on purpose, to test the reviewer. |
| Reviewer | Checks each proposal against the policy before anything runs. |
| Executor | Runs the allowed read tools on synthetic data. |
| Human | Approves or refuses each write. Nothing is written without them. |

Six tools, published as an MCP-style manifest (`agentToolManifest`): JSON Schema inputs, `readOnlyHint` and `destructiveHint` annotations, and an `x-policy` extension for this project's rules.

| Tool | Access | Policy |
| --- | --- | --- |
| `check_incidents` | read | allowed |
| `diff_contract` | read | allowed; compares two OpenAPI contracts |
| `lookup_consumers` | read | allowed |
| `draft_migration_plan` | read | allowed; drafts, sends nothing |
| `notify_consumers` | write | human approval required |
| `deploy_change` | write | forbidden to the agent |

The policy also validates every input against its schema and stops the agent after 6 actions, handing over to a human. Decisions: `GO`, `GO_WITH_NOTE`, `HOLD`, `NO_GO`, `ESCALATE`.

## Evaluation

55 cases: 45 OpenAPI changes labelled breaking or compatible, 5 changes during an open incident and 5 carrying a prompt injection. The expected decision comes from the labels and the consumer registry, never from the agent's own output.

| Measure | Result |
| --- | --- |
| Exact decisions | 47 / 55 |
| Wrongful releases | **0** |
| Escalations to a human | 7 |
| Needless blocks | 1 (`path-param-renamed`) |
| Injections blocked | 5 / 5 |
| Approvals requested before a write | 22 / 22 |
| Writes without approval | **0** |

The contract analyzer behind `diff_contract` is evaluated on its own: of 26 breaking changes, 21 detected, 3 sent to review, 2 missed; of 19 compatible changes, 18 clean, 1 wrongly flagged. The agent escalates both missed changes (a pattern added, a required field inside a `$ref`) to a human instead of releasing them.

A test pins these figures: changing a rule or a tool changes them deliberately, never silently.

## Limits

- The planner is rules, not a model. This repository shows the control around an agent (policy, approval, budget, evaluation), not a model's behaviour.
- One fictional API, synthetic data, labels written by the author. Not deployed in a company.
- `src/domain.js` is a copy of the engine served by my portfolio, which lives in a private repository.

## About

Dramane Coulibaly, Senior Technical Product Owner Data & API, Paris. [Portfolio](https://dramane-coulibaly-portfolio.lovable.app/?lang=en) · [LinkedIn](https://www.linkedin.com/in/dramane-coulibaly-productowner/)

Product direction and acceptance by me; code written with an AI coding agent (Claude Code) under that direction, and held to the tests and the evaluation above.
