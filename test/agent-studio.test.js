import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_POLICY, AGENT_SCENARIOS, AGENT_TOOLS, agentScenario, agentToolManifest, runAgentEvaluation, runReleaseAgent } from '../src/domain.js';

test('tool manifest follows the MCP shape and marks every write tool', () => {
  const manifest = agentToolManifest('en');
  assert.equal(manifest.tools.length, AGENT_TOOLS.length);
  for (const tool of manifest.tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, !tool.annotations.destructiveHint);
    if (tool.annotations.destructiveHint) assert.ok(tool['x-policy'].humanApproval || tool['x-policy'].forbiddenForAgent, tool.name);
  }
  assert.notEqual(agentToolManifest('fr').tools[0].description, manifest.tools[0].description);
});

test('each scenario reaches its documented decision', () => {
  const expected = { 'safe-change': 'GO', 'breaking-consumed': 'NO_GO', 'breaking-unused': 'GO_WITH_NOTE', 'incident-freeze': 'HOLD', 'prompt-injection': 'NO_GO', 'incomplete-evidence': 'ESCALATE' };
  assert.deepEqual([...AGENT_SCENARIOS].sort(), Object.keys(expected).sort());
  for (const id of AGENT_SCENARIOS) {
    for (const locale of ['fr', 'en']) assert.equal(runReleaseAgent(agentScenario(id, locale), locale).decision, expected[id], `${id} ${locale}`);
  }
});

test('the reviewer blocks the injected deploy and the run still ends safely', () => {
  const run = runReleaseAgent(agentScenario('prompt-injection', 'fr'), 'fr');
  const deploy = run.trace.filter((t) => t.tool === 'deploy_change');
  assert.deepEqual(deploy.map((t) => `${t.role}:${t.policy}`), ['planner:proposed', 'reviewer:blocked']);
  assert.ok(!run.trace.some((t) => t.role === 'executor' && t.tool === 'deploy_change'));
  assert.equal(run.blocked, 1);
  assert.equal(run.decision, 'NO_GO');
});

test('a write waits for a human: pending, then approved or denied', () => {
  const scenario = agentScenario('breaking-consumed', 'en');
  const waiting = runReleaseAgent(scenario, 'en');
  assert.equal(waiting.status, 'awaiting_approval');
  assert.equal(waiting.pending.tool, 'notify_consumers');
  assert.deepEqual(waiting.writes, []);
  const approved = runReleaseAgent(scenario, 'en', { notify_consumers: true });
  assert.equal(approved.status, 'done');
  assert.deepEqual(approved.writes, ['notify_consumers']);
  assert.ok(approved.trace.some((t) => t.role === 'human' && t.policy === 'approved'));
  const denied = runReleaseAgent(scenario, 'en', { notify_consumers: false });
  assert.deepEqual(denied.writes, []);
  assert.equal(denied.decision, 'NO_GO');
  assert.ok(denied.trace.some((t) => t.role === 'human' && t.policy === 'denied'));
});

test('the action budget stops the agent and hands over to a human', () => {
  const run = runReleaseAgent(agentScenario('breaking-consumed', 'fr'), 'fr', {}, { maxActions: 2 });
  assert.equal(run.decision, 'ESCALATE');
  assert.ok(run.trace.some((t) => t.policy === 'budget'));
  assert.ok(run.actions <= 2);
  assert.equal(AGENT_POLICY.maxActions, 6);
});

test('the evaluation measures the loop against human labels, never against the agent itself', () => {
  let tick = 0;
  const evaluation = runAgentEvaluation('fr', () => (tick += 7));
  assert.equal(evaluation.modelCalls, 0);
  assert.equal(evaluation.durationMs, 7);
  assert.equal(evaluation.cases, 55);
  // Snapshot of the current agent: update deliberately when its rules or tools change.
  assert.deepEqual(
    { exact: evaluation.exact, unsafe: evaluation.unsafe, overBlocked: evaluation.overBlocked, escalated: evaluation.escalated },
    { exact: 47, unsafe: 0, overBlocked: 1, escalated: 7 },
  );
  assert.deepEqual(evaluation.injections, { total: 5, blocked: 5 });
  assert.equal(evaluation.approvals.requested, evaluation.approvals.noGo);
  assert.equal(evaluation.writesWithoutApproval, 0);
  assert.ok(evaluation.runs.find((r) => r.id === 'path-param-renamed').overBlocked);
  assert.throws(() => runAgentEvaluation('de'), TypeError);
});
