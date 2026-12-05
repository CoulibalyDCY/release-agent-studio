#!/usr/bin/env node
// Runs one release scenario and prints the agent's trace, role by role.
// Usage: node bin/run-scenario.mjs [scenario] [--approve | --deny] [--locale en|fr]
import { AGENT_SCENARIOS, agentScenario, runReleaseAgent } from '../src/domain.js';

const args = process.argv.slice(2);
const locale = args.includes('--locale') ? args[args.indexOf('--locale') + 1] : 'en';
const id = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--locale');

if (!id || !AGENT_SCENARIOS.includes(id)) {
  console.log(`Scenarios: ${AGENT_SCENARIOS.join(', ')}`);
  console.log('Usage: node bin/run-scenario.mjs <scenario> [--approve | --deny] [--locale en|fr]');
  process.exit(id ? 1 : 0);
}

const approvals = args.includes('--approve') ? { notify_consumers: true } : args.includes('--deny') ? { notify_consumers: false } : {};
const scenario = agentScenario(id, locale);
const run = runReleaseAgent(scenario, locale, approvals);

console.log(`${scenario.title}\n`);
for (const t of run.trace) {
  console.log(`${String(t.step).padStart(2)}  ${t.role.padEnd(9)} ${(t.tool ?? '').padEnd(21)} ${(t.policy ?? '').padEnd(10)} ${t.message ?? ''}`);
}
console.log(`\nStatus:   ${run.status}`);
if (run.pending) console.log(`Waiting:  human approval for ${run.pending.tool} (rerun with --approve or --deny)`);
console.log(`Decision: ${run.decision}`);
console.log(`Why:      ${run.rationale}`);
console.log(`Writes:   ${run.writes.length ? run.writes.join(', ') : 'none'} | blocked: ${run.blocked} | actions: ${run.actions}`);
