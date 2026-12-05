import test from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS, getFixture, executeTool, simulateInvestigation, baseSpec, breakingSpec, safeSpec, analyzeSpec, calculateROI, evaluateBusinessCase, EVAL_CASES, EVAL_RULE, runContractEvaluation } from '../src/domain.js';

const copy = (v) => structuredClone(v);
const businessCase = { volume: 2400, minutes: 8, hourly: 45, perRun: 0.2, initial: 25000, adoption: 65, risk: 2 };
const reportOp = (spec) => spec.paths['/reports'].post;
const requestSchema = (spec) => reportOp(spec).requestBody.content['application/json'].schema;

test('all six localized scenarios expose the same numeric synthetic observations', () => {
  assert.deepEqual(SCENARIOS, ['stream', 'quality', 'batch']);
  for (const scenario of SCENARIOS) {
    const fr = getFixture(scenario, 'fr');
    const en = getFixture(scenario, 'en');
    assert.equal(fr.synthetic, true);
    assert.notEqual(fr.title, en.title);
    assert.equal(fr.checks.length, 3);
    for (const key of Object.keys(fr.metrics)) {
      if (typeof fr.metrics[key].value === 'number') assert.equal(fr.metrics[key].value, en.metrics[key].value);
    }
  }
  assert.equal(getFixture('stream').metrics.latencyP95.value, 21);
  assert.equal(getFixture('stream').metrics.latencyP95.threshold, 5);
  assert.equal(getFixture('quality').metrics.nullRate.value, 18);
  assert.equal(getFixture('quality').metrics.nullRate.baseline, 2);
  assert.equal(getFixture('batch').metrics.failureCode.value, 503);
});

test('tools accept only allowlisted names and isolated fixture copies', () => {
  assert.throws(() => executeTool('fetch_url', 'stream'));
  assert.throws(() => executeTool('__proto__', 'stream'));
  assert.throws(() => getFixture('customer-db'));
  assert.throws(() => getFixture('stream', 'de'));
  const metrics = executeTool('inspect_metrics', 'stream');
  metrics.latencyP95.value = -1;
  assert.equal(executeTool('inspect_metrics', 'stream').latencyP95.value, 21);
});

test('simulation records actual deterministic tool executions without LLM claims', () => {
  const run = simulateInvestigation('quality', 'en');
  assert.equal(run.engine, 'rules');
  assert.equal(run.synthetic, true);
  assert.deepEqual(run.trace.map((x) => x.tool), ['inspect_metrics', 'inspect_dependencies', 'read_runbook']);
  for (const entry of run.trace) {
    assert.equal(entry.input.scenario, 'quality');
    assert.ok(Number.isFinite(Date.parse(entry.startedAt)));
    assert.ok(entry.durationMs >= 0);
  }
  assert.equal(run.trace[0].output.nullRate.value, 18);
  assert.match(run.recommendation.uncertainty, /without LLM/);
});

test('included OpenAPI examples produce three changes and a scoped clean result', () => {
  const breaking = analyzeSpec(baseSpec, breakingSpec, 'en');
  assert.equal(breaking.checked, 2);
  assert.equal(breaking.issues.length, 3);
  assert.ok(breaking.issues.some((x) => /operation removed/.test(x.detail)));
  assert.ok(breaking.issues.some((x) => /required field/.test(x.detail)));
  assert.ok(breaking.issues.some((x) => /HTTP 200/.test(x.detail)));
  const safe = analyzeSpec(baseSpec, safeSpec, 'en');
  assert.equal(safe.issues.length, 0);
  assert.ok(safe.warnings.some((x) => /no compatibility certification/.test(x)));
});

test('OpenAPI malformed shapes, unsupported versions and forbidden keys are rejected', () => {
  for (const spec of [null, [], {}, { openapi: '31', paths: {} }, { openapi: '3.2.0', paths: {} }, { openapi: '3.0.3', paths: null }, { openapi: '3.0.3', paths: [] }, { openapi: '3.0.3', paths: { '/bad': [] } }]) {
    assert.throws(() => analyzeSpec(spec, safeSpec));
    assert.throws(() => analyzeSpec(baseSpec, spec));
  }
  const poisoned = JSON.parse('{"openapi":"3.0.3","paths":{},"__proto__":{"polluted":true}}');
  assert.throws(() => analyzeSpec(poisoned, safeSpec));
  assert.equal({}.polluted, undefined);
  const malformed = copy(baseSpec);
  requestSchema(malformed).required = true;
  assert.throws(() => analyzeSpec(baseSpec, malformed));
  malformed.paths['/reports'].parameters = {};
  assert.throws(() => analyzeSpec(malformed, safeSpec));
});

test('OpenAPI byte and depth budgets reject resource exhaustion inputs', () => {
  const large = copy(baseSpec);
  large.description = 'x'.repeat(100001);
  assert.throws(() => analyzeSpec(large, safeSpec), /100/);
  const deep = copy(baseSpec);
  let cursor = deep;
  for (let i = 0; i < 30; i++) cursor = cursor.child = {};
  assert.throws(() => analyzeSpec(deep, safeSpec), /profond/);
});

test('path-level required parameters are merged with operation overrides', () => {
  const before = copy(baseSpec);
  const after = copy(baseSpec);
  after.paths['/reports'].parameters = [{ name: 'tenant', in: 'header', required: true, schema: { type: 'string' } }];
  assert.ok(analyzeSpec(before, after, 'en').issues.some((x) => /header:tenant/.test(x.detail)));
  reportOp(after).parameters = [{ name: 'tenant', in: 'header', required: false, schema: { type: 'string' } }];
  assert.equal(analyzeSpec(before, after, 'en').issues.length, 0);
});

test('new required body, nested field and request constraints are detected', () => {
  const before = copy(baseSpec);
  requestSchema(before).properties.address = { type: 'object', properties: { zip: { type: 'string' } } };
  const after = copy(before);
  reportOp(after).requestBody.required = true;
  requestSchema(after).properties.address.required = ['zip'];
  requestSchema(after).properties.period.minLength = 6;
  const issues = analyzeSpec(before, after, 'en').issues;
  assert.ok(issues.some((x) => /body is now required/.test(x.detail)));
  assert.ok(issues.some((x) => /address.*required field.*zip/.test(x.detail)));
  assert.ok(issues.some((x) => /minLength/.test(x.detail)));
});

test('response type changes, removed fields and authentication changes are surfaced', () => {
  const before = copy(baseSpec);
  reportOp(before).responses['200'].content = { 'application/json': { schema: { type: 'object', required: ['id', 'count'], properties: { id: { type: 'string' }, count: { type: 'integer' } } } } };
  const after = copy(before);
  const schema = reportOp(after).responses['200'].content['application/json'].schema;
  schema.properties.id.type = 'integer';
  delete schema.properties.count;
  schema.required = ['id'];
  after.security = [{ bearerAuth: [] }];
  const issues = analyzeSpec(before, after, 'en').issues;
  assert.ok(issues.some((x) => /type changed/.test(x.detail)));
  assert.ok(issues.some((x) => /response property removed.*count/.test(x.detail)));
  assert.ok(issues.some((x) => /authentication requirements/.test(x.detail)));
});

test('response schema removal reports a scoped risk; additions and references remain incomplete comparisons', () => {
  const before = copy(baseSpec);
  reportOp(before).responses['200'].content = { 'application/json': { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } } };
  const after = copy(before);
  delete reportOp(after).responses['200'].content['application/json'].schema;
  for (const locale of ['fr', 'en']) {
    const removed = analyzeSpec(before, after, locale);
    assert.equal(removed.issues.length, 1);
    assert.equal(removed.issues[0].level, 'RISK');
    assert.match(removed.issues[0].detail, locale === 'fr' ? /schéma de réponse retiré/ : /response schema removed/);
    assert.ok(removed.warnings.some(warning => /(?:incomplète|incomplete)/.test(warning)));
    const added = analyzeSpec(after, before, locale);
    assert.equal(added.issues.length, 0);
    assert.ok(added.warnings.some(warning => /(?:ajouté sans référence comparable|added without a comparable baseline)/.test(warning)));
    const withoutContent = copy(after);
    delete reportOp(withoutContent).responses['200'].content;
    const introducedContent = analyzeSpec(withoutContent, before, locale);
    assert.equal(introducedContent.issues.length, 0);
    assert.ok(introducedContent.warnings.some(warning => /(?:ajouté sans référence comparable|added without a comparable baseline)/.test(warning)));
  }
  reportOp(before).responses['200'].content['application/json'].schema = { $ref: '#/components/schemas/Item' };
  const referenced = analyzeSpec(before, after, 'en');
  assert.equal(referenced.issues.length, 0);
  assert.ok(referenced.warnings.some(warning => /unresolved references/.test(warning)));
});

test('local and remote refs and unsupported compositions are never silently certified', () => {
  const before = copy(baseSpec);
  requestSchema(before).properties.region = { $ref: 'https://example.invalid/customer-secret' };
  requestSchema(before).properties.period = { oneOf: [{ type: 'string' }, { type: 'number' }] };
  const result = analyzeSpec(before, copy(before), 'en');
  assert.equal(result.issues.length, 0);
  assert.ok(result.warnings.some((x) => /unresolved references/.test(x)));
  assert.ok(result.warnings.some((x) => /oneOf/.test(x)));
  const after = copy(baseSpec);
  after.paths['/reports'] = { $ref: '#/components/pathItems/Reports' };
  assert.equal(analyzeSpec(baseSpec, after, 'en').issues.length, 0);
});

test('ROI default calculation is reproducible and payback is mathematically grounded', () => {
  const result = calculateROI(businessCase);
  assert.equal(result.gross, 9360);
  assert.equal(result.variable, 312);
  assert.equal(result.monthly, 9048);
  assert.equal(result.annual, 83576);
  assert.equal(result.roi, 334.304);
  assert.ok(Math.abs(result.payback - 25000 / 9048) < 1e-12);
  assert.equal(result.stance, 'pilot-candidate');
});

test('ROI zero investment, zero adoption, negative savings and compliance gate', () => {
  const free = calculateROI({ ...businessCase, initial: 0 });
  assert.equal(free.roi, null);
  assert.equal(free.payback, 0);
  const noAdoption = calculateROI({ ...businessCase, adoption: 0 });
  assert.equal(noAdoption.gross, 0);
  assert.equal(noAdoption.annual, -25000);
  assert.equal(noAdoption.payback, null);
  assert.equal(noAdoption.stance, 'not-recommended');
  const expensive = calculateROI({ ...businessCase, perRun: 100 });
  assert.ok(expensive.monthly < 0);
  assert.equal(expensive.payback, null);
  assert.equal(calculateROI({ ...businessCase, risk: 4 }).stance, 'compliance-review');
  assert.equal(calculateROI({ ...businessCase, adoption: 20 }).stance, 'milestone-pilot');
});

test('ROI rejects nonfinite, missing, negative, out-of-range and string values', () => {
  for (const value of [NaN, Infinity, -1, 1000001, '2400', undefined]) assert.throws(() => calculateROI({ ...businessCase, volume: value }));
  assert.throws(() => calculateROI({ ...businessCase, adoption: 101 }));
  assert.throws(() => calculateROI({ ...businessCase, minutes: 241 }));
  assert.throws(() => calculateROI({ ...businessCase, risk: 0 }));
  assert.throws(() => calculateROI(null));
});

test('recurring costs reduce every month and a negative year requires reframing', () => {
  const implicitZero = calculateROI(businessCase);
  assert.deepEqual(calculateROI({ ...businessCase, fixedMonthly: 0 }), implicitZero);
  const recurring = calculateROI({ ...businessCase, fixedMonthly: 1000 });
  assert.equal(recurring.operatingCost, 1312);
  assert.equal(recurring.monthly, 8048);
  assert.equal(recurring.annual, 71576);
  assert.ok(Math.abs(recurring.payback - 25000 / 8048) < 1e-12);
  const delayed = calculateROI({ ...businessCase, initial: 1000000 });
  assert.equal(delayed.annual, -891424);
  assert.equal(delayed.economicStatus, 'negative-year');
  assert.equal(delayed.stance, 'reframe-case');
  const idle = calculateROI({ ...businessCase, adoption: 0, fixedMonthly: 500 });
  assert.equal(idle.monthly, -500);
  assert.equal(idle.annual, -31000);
  for (const fixedMonthly of [undefined, null, '1000', NaN, Infinity, -1, 1000001]) assert.throws(() => calculateROI({ ...businessCase, fixedMonthly }));
});

test('the compliance gate stays visible independently of unfavorable economics', () => {
  const result = calculateROI({ ...businessCase, perRun: 100, risk: 5 });
  assert.equal(result.economicStatus, 'non-positive-monthly');
  assert.equal(result.complianceRequired, true);
  assert.equal(result.stance, 'compliance-review');
  assert.equal(calculateROI(businessCase).complianceRequired, false);
});

test('the adoption threshold covers twelve months of recurring costs and investment', () => {
  const input = { ...businessCase, fixedMonthly: 1000 };
  const evaluation = evaluateBusinessCase(input);
  const threshold = evaluation.breakEvenAdoption;
  assert.equal(threshold.reachable, true);
  assert.equal(threshold.reason, 'attainable');
  assert.ok(Math.abs(threshold.percent - 100 * (1000 + 25000 / 12) / (2400 * (8 / 60 * 45 - 0.2))) < 1e-12);
  assert.ok(Math.abs(calculateROI({ ...input, adoption: threshold.percent }).annual) < 1e-8);
  assert.ok(calculateROI({ ...input, adoption: threshold.percent - 0.01 }).annual < 0);
  assert.ok(calculateROI({ ...input, adoption: threshold.percent + 0.01 }).annual > 0);
  assert.deepEqual(evaluateBusinessCase({ ...businessCase, initial: 0 }).breakEvenAdoption, { percent: 0, reachable: true, reason: 'attainable' });
  const exactlyCovered = evaluateBusinessCase({ volume: 100, adoption: 50, minutes: 60, hourly: 1, perRun: 0, fixedMonthly: 0, initial: 1200, risk: 2 });
  assert.deepEqual(exactlyCovered.breakEvenAdoption, { percent: 100, reachable: true, reason: 'attainable' });
});

test('unreachable adoption and non-positive contribution never imply a feasible break-even', () => {
  const oversized = evaluateBusinessCase({ ...businessCase, initial: 1000000 });
  assert.equal(oversized.breakEvenAdoption.reachable, false);
  assert.equal(oversized.breakEvenAdoption.reason, 'above-capacity');
  assert.ok(oversized.breakEvenAdoption.percent > 100);
  for (const input of [{ ...businessCase, perRun: 100 }, { ...businessCase, minutes: 0, perRun: 0, initial: 0 }]) {
    assert.deepEqual(evaluateBusinessCase(input).breakEvenAdoption, { percent: null, reachable: false, reason: 'non-positive-contribution' });
  }
  const tiny = evaluateBusinessCase({ ...businessCase, volume: 1, adoption: 0, minutes: Number.MIN_VALUE * 60, hourly: 1, perRun: 0 });
  assert.deepEqual(tiny.breakEvenAdoption, { percent: null, reachable: false, reason: 'above-capacity' });
});

test('round-off at exact twelve-month equilibrium does not become a loss or impossible threshold', () => {
  const input = { volume: 1, minutes: 2, hourly: 10, perRun: 0.25, fixedMonthly: 0, adoption: 100, initial: 1, risk: 2 };
  const equilibrium = evaluateBusinessCase(input);
  assert.equal(equilibrium.reference.annual, 0);
  assert.equal(equilibrium.reference.economicStatus, 'non-negative-year');
  assert.equal(equilibrium.reference.stance, 'milestone-pilot');
  assert.deepEqual(equilibrium.breakEvenAdoption, { percent: 100, reachable: true, reason: 'attainable' });
  const centLoss = evaluateBusinessCase({ ...input, initial: 1.01 });
  assert.ok(Math.abs(centLoss.reference.annual + 0.01) < 1e-14);
  assert.equal(centLoss.reference.stance, 'reframe-case');
  assert.equal(centLoss.breakEvenAdoption.reachable, false);
  const aboveBoundary = evaluateBusinessCase({ ...input, initial: 1.000000001 });
  assert.ok(aboveBoundary.reference.annual < 0);
  assert.ok(aboveBoundary.breakEvenAdoption.percent > 100);
  assert.equal(aboveBoundary.breakEvenAdoption.reason, 'above-capacity');
});

test('unrepresentable derived values fail explicitly and exported reports retain every finite number', () => {
  const unrepresentable = [
    { ...businessCase, initial: Number.MIN_VALUE },
    { ...businessCase, volume: 1, adoption: 100, minutes: Number.MIN_VALUE * 60, hourly: 1, perRun: 0 },
  ];
  for (const input of unrepresentable) {
    for (const calculate of [calculateROI, evaluateBusinessCase]) {
      assert.throws(() => calculate(input), { name: 'RangeError', message: 'Business case numeric result is not representable' });
    }
  }
  const assertFiniteNumbers = value => {
    if (typeof value === 'number') assert.equal(Number.isFinite(value), true);
    else if (value !== null && typeof value === 'object') for (const child of Object.values(value)) assertFiniteNumbers(child);
  };
  for (const input of [
    businessCase,
    { ...businessCase, initial: 0, fixedMonthly: 1000 },
    { ...businessCase, volume: 1, adoption: 0, minutes: Number.MIN_VALUE * 60, hourly: 1, perRun: 0 },
    { ...businessCase, volume: 1000000, adoption: 100, minutes: 240, hourly: 1000, perRun: 100, fixedMonthly: 1000000, initial: 10000000 },
  ]) {
    const evaluation = evaluateBusinessCase(input);
    assertFiniteNumbers(evaluation);
    assert.deepEqual(JSON.parse(JSON.stringify(evaluation)), evaluation);
  }
});

test('sensitivity scenarios show effective bounded assumptions without mutating or exporting unrelated fields', () => {
  const input = Object.freeze({ ...businessCase, adoption: 90, minutes: 220, fixedMonthly: 1000, unrelated: 'SYNTHETIC_EXTRA_FIELD' });
  const evaluation = evaluateBusinessCase(input);
  assert.equal(evaluation.horizonMonths, 12);
  assert.equal(Object.hasOwn(evaluation.assumptions, 'unrelated'), false);
  assert.equal(JSON.stringify(evaluation).includes('SYNTHETIC_EXTRA_FIELD'), false);
  assert.deepEqual(evaluation.scenarios.map(({ id, factor, adoption, minutes }) => ({ id, factor, adoption, minutes })), [
    { id: 'stress', factor: 0.75, adoption: 67.5, minutes: 165 },
    { id: 'reference', factor: 1, adoption: 90, minutes: 220 },
    { id: 'upside', factor: 1.25, adoption: 100, minutes: 240 },
  ]);
  assert.deepEqual(evaluation.scenarios[1].result, evaluation.reference);
  for (const scenario of evaluation.scenarios) {
    const expected = calculateROI({ ...evaluation.assumptions, adoption: scenario.adoption, minutes: scenario.minutes });
    assert.deepEqual(scenario.result, expected);
  }
  assert.equal(input.adoption, 90);
  assert.equal(input.minutes, 220);
  assert.equal(evaluateBusinessCase(businessCase).assumptions.fixedMonthly, 0);
});

test('sensitivity distinguishes reference loss, fragility and a non-negative stress case', () => {
  assert.equal(evaluateBusinessCase(businessCase).robustness, 'stress-non-negative');
  assert.equal(evaluateBusinessCase({ ...businessCase, initial: 75000 }).robustness, 'reference-sensitive');
  assert.equal(evaluateBusinessCase({ ...businessCase, initial: 1000000 }).robustness, 'reference-negative');
});

test('contract evaluation cases are labelled, unique and localized', () => {
  const ids = EVAL_CASES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of EVAL_CASES) {
    assert.ok(['breaking', 'compatible'].includes(c.label), c.id);
    assert.ok(c.fr && c.en && c.fr !== c.en, c.id);
  }
  assert.notEqual(EVAL_RULE.fr, EVAL_RULE.en);
});

test('contract evaluation reports detections, misses and false alerts computed from the analyzer', () => {
  let tick = 0;
  const run = runContractEvaluation('fr', () => (tick += 5));
  assert.equal(run.method, 'dc-contract-eval/1');
  assert.equal(run.modelCalls, 0);
  assert.equal(run.synthetic, true);
  assert.equal(run.durationMs, 5);
  // Snapshot of the current analyzer: update deliberately when its rules change.
  assert.deepEqual(run.breaking, { total: 26, detected: 21, review: 3, missed: 2 });
  assert.deepEqual(run.compatible, { total: 19, clean: 18, review: 0, falseBreaking: 1 });
  const outcome = (id) => run.results.find((r) => r.id === id);
  assert.equal(outcome('pattern-added').predicted, 'none');
  assert.equal(outcome('ref-required').predicted, 'none');
  assert.ok(outcome('ref-required').specificWarnings > 0);
  assert.equal(outcome('auth-changed').predicted, 'review');
  assert.equal(outcome('path-param-renamed').predicted, 'breaking');
  assert.equal(run.results.length, run.cases);
  assert.equal(run.breaking.total + run.compatible.total, run.cases);
  const en = runContractEvaluation('en', () => 0);
  assert.deepEqual(en.breaking, run.breaking);
  assert.notEqual(en.results[0].title, run.results[0].title);
  assert.throws(() => runContractEvaluation('de'), TypeError);
});
