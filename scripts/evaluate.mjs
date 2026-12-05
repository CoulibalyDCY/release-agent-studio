// Prints both evaluations: the contract analyzer (45 cases) and the release agent (55 cases).
import { runAgentEvaluation, runContractEvaluation } from '../src/domain.js';

const summary = (evaluation) => Object.fromEntries(Object.entries(evaluation).filter(([key]) => !['runs', 'results', 'rule', 'durationMs'].includes(key)));
console.log(JSON.stringify({ contract: summary(runContractEvaluation('en')), agent: summary(runAgentEvaluation('en')) }, null, 2));
