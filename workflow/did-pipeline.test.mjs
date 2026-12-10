import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// ## Contents
// - [Runtime and schema checks](#runtime-and-schema-checks)
// - [Mock agents](#mock-agents)
// - [Orchestration regressions](#orchestration-regressions)

// ## Runtime and schema checks
// The workflow host extracts metadata and wraps the remaining plain JS in an
// async function. All agent calls and file writes below stay in memory.
const source = readFileSync(new URL('./did-pipeline.js', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', 'budget',
  source.replace(/export const meta =/, 'const meta ='));

function checkSchema(value, schema, path) {
  if (!schema) return;
  if (schema.type === 'object') {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), path);
    for (const key of schema.required || []) assert.ok(Object.hasOwn(value, key), `${path}.${key} missing`);
    for (const [key, v] of Object.entries(value)) checkSchema(v, schema.properties?.[key], `${path}.${key}`);
  } else if (schema.type === 'array') {
    assert.ok(Array.isArray(value), path);
    value.forEach((v, i) => checkSchema(v, schema.items, `${path}[${i}]`));
  } else if (schema.type === 'integer') assert.ok(Number.isInteger(value), path);
  else if (schema.type === 'number') assert.ok(Number.isFinite(value), path);
  else assert.equal(typeof value, schema.type, path);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${path}: ${value}`);
}

// ## Mock agents
async function runScenario(scenario) {
  const calls = [], writes = new Map(), estimates = [], writeAgents = [], logs = [];
  const base = { summary: 'Fixture step', markdown: 'Fixture step', artifacts: [] };
  const packageSummary = {
    environmentChanges: 2,
    checks: [{ package: 'did', installed: '2.4.0', validatedVersion: '2.3.0',
      status: 'changed', notes: 'PACKAGE_DRIFT_SENTINEL' }],
    markdown: 'PACKAGE_DRIFT_SENTINEL — Upstream not checked.',
  };
  const responses = {
    preflight: { runnable: scenario.abort !== 'preflight', path: scenario.path,
      rOk: true, datasetOk: true, rscriptPath: '/fixture/Rscript', packagesMissing: [], summary: 'Fixture' },
    'pkg:environment': packageSummary,
    configure: { datasetResolved: scenario.abort !== 'configure', runDir: '/fixture/run',
      dataPath: '/fixture/panel.csv', idVar: 'id', timeVar: 'time', outcomeVar: 'y', gvar: 'g',
      mappingRationale: 'Fixture mapping', clusterVar: 'id' },
    structure: { ...base, route: scenario.route, isBalanced: true, cohorts: 'Two cohorts',
      ...(scenario.explicitCluster?.trim()
        ? { clusterVar: scenario.explicitCluster.trim(), clusterReason: 'user_given' }
        : scenario.detectedCluster
          ? { clusterVar: scenario.detectedCluster, clusterReason: 'assignment_level',
              assignmentLevels: [{ var: scenario.detectedCluster, nGroups: 29, nTreatedGroups: 13 }],
              assignmentNote: 'ASSIGNMENT_NOTE_SENTINEL' }
          : { clusterVar: 'id', clusterReason: 'unit_fallback' }) },
    diagnostics: { ...base, severity: 'MILD', forbiddenWeightPct: 10, negWeightPct: 1 },
    estimation: { ...base, primaryEstimator: 'cs', agree: true, cv: 0.1, estimates, comparisonTable: 'Fixture table',
      robustnessGrid: 'GRID_TABLE_SENTINEL', robustnessSummary: 'GRID_SUMMARY_SENTINEL' },
    power: { ...base, powerQuality: 'good', biasRatio: 0.5 },
    sensitivity: { ...base, breakdownM: 1.5, breakdownCensored: false, significantOriginal: true,
      target: 'average of post-period effects e=0..3' },
    'artifact-audit': { allConsistent: true, issues: [], markdown: 'Fixture audit' },
    'replay-export': scenario.replayFails
      ? { exported: false, error: 'Nothing to export' }
      : scenario.replayIncomplete
        ? { exported: true }
        : { exported: true, dir: '/fixture/run/replay', steps: 7,
            primaryAtt: replayedAtt(scenario), primarySe: replayedSe(scenario) },
  };
  const agent = async (prompt, options) => {
    const label = options.label;
    calls.push({ prompt, ...options });
    let result = responses[label];
    if (label.startsWith('estimate:')) {
      result = { estimator: label.split(':')[1], ran: true, overallATT: 0.1, se: 0.02,
        ci: [0.06, 0.14], eventStudy: { betahat: [0, 0.1], tVec: [-2, 0],
          sigmaIsDiagonalFallback: false, sigma: { values: [[0.01, 0], [0, 0.01]], dim: [2, 2] } }, artifacts: [] };
      estimates.push(result);
    } else if (/:(stat|econ|qa|review)$/.test(label) || label.startsWith('report-review:')) {
      result = { verdict: 'approved', summary: 'Fixture approval', issues: [] };
    } else if (label.startsWith('report')) {
      result = { markdown: 'Fixture report', verdict: 'INCONCLUSIVE',
        ...(scenario.omitConditional ? {} : { conditionalStatements: ['CONDITION_SENTINEL_ONE', 'CONDITION_SENTINEL_TWO'] }) };
    } else if (label.startsWith('write:')) {
      // One write-agent copies a batch of files, each as "FILE: <path>" plus an envelope.
      const blocks = [...prompt.matchAll(
        /FILE: \/fixture\/run\/(.+)\n<<<FILE_CONTENT_START>>>\n([\s\S]*?)\n<<<FILE_CONTENT_END>>>/g)];
      assert.ok(blocks.length > 0, `Missing file envelope for ${label}`);
      for (const [, name, body] of blocks) {
        assert.equal(writes.has(name), false, `${name} written twice`);
        writes.set(name, body);
      }
      writeAgents.push(blocks.length);
      return 'ok';
    }
    assert.ok(result, `Unexpected agent call: ${label}`);
    checkSchema(result, options.schema, label);
    return result;
  };
  const args = { data: '/fixture/panel.csv', idVar: 'id', timeVar: 'time', outcomeVar: 'y', gvar: 'g',
    path: scenario.path, skipPackageCheck: scenario.skipPackageCheck || false,
    audience: scenario.audience || 'economists',
    ...(scenario.reviewMode ? { reviewMode: scenario.reviewMode } : {}),
    ...(scenario.explicitCluster !== undefined ? { clusterVar: scenario.explicitCluster } : {}),
    ...(scenario.replayIncludeData ? { replayIncludeData: true } : {}),
    ...(scenario.nullMargin !== undefined ? { nullMargin: scenario.nullMargin } : {}) };
  const result = await execute(scenario.asString ? JSON.stringify(args) : args, agent,
    jobs => Promise.all(jobs.map(job => job())), () => {}, message => logs.push(String(message)),
    { total: 1_000_000, remaining: () => 1_000_000 });
  return { result, calls, writes, writeAgents, packageSummary, logs };
}

// Most files one write-agent may copy (FILES_PER_WRITER in the workflow).
const FILES_PER_WRITER = 4;
const ABORT_ROUTES = new Set(['NO_TREATMENT', 'NO_COMPARISON']);

// The exported primary estimate: different from the report's (0.1, 0.02), or the
// same estimate as an agent rounded it (within the replay check's tolerance).
const replayedAtt = (scenario) => (scenario.replayDiffers ? 0.12 : scenario.replayRounded ? 0.10023 : 0.1);
const replayedSe = (scenario) => (scenario.replayRounded ? 0.02004 : 0.02);

// ## Orchestration regressions
const scenarios = [
  { route: 'STAGGERED', path: 'mcp', detectedCluster: 'state' },
  { route: 'STAGGERED', path: 'mcp', explicitCluster: 'county_group', detectedCluster: 'state', replayIncludeData: true },
  { route: 'STAGGERED', path: 'mcp', replayFails: true },
  { route: 'STAGGERED', path: 'mcp', replayIncomplete: true },
  { route: 'STAGGERED', path: 'mcp', detectedCluster: 'state', replayDiffers: true },
  { route: 'STAGGERED', path: 'mcp', replayRounded: true },
  { route: 'STAGGERED', path: 'mcp', explicitCluster: '   ', detectedCluster: 'state' },
  { route: 'STAGGERED', path: 'mcp', explicitCluster: ' county_group ' },
  { route: 'STAGGERED', path: 'rfallback', detectedCluster: 'id' },
  { route: 'STAGGERED', path: 'rfallback', detectedCluster: 'state' },
  { route: 'CANONICAL', path: 'rfallback', nullMargin: '0.05' },
  { route: 'STAGGERED', path: 'rfallback', skipPackageCheck: true, asString: true },
  { route: 'STAGGERED', path: 'rfallback', audience: ['economists', 'general'], nullMargin: 0.02 },
  { route: 'ADVANCED', path: 'rfallback' },
  { route: 'NO_TREATMENT', path: 'rfallback' },
  { route: 'NO_COMPARISON', path: 'rfallback' },
  { route: 'STAGGERED', path: 'mcp', reviewMode: 'lite' },
  { route: 'STAGGERED', path: 'rfallback', reviewMode: 'lite', audience: ['economists', 'general'], nullMargin: -0.02 },
  { abort: 'preflight', path: 'rfallback' },
  { abort: 'configure', path: 'rfallback' },
];

for (const scenario of scenarios) {
  test(`workflow orchestration: ${JSON.stringify(scenario)}`, async () => {
    const { result, calls, writes, writeAgents, packageSummary, logs } = await runScenario(scenario);
    const packageCalls = calls.filter(call => call.label.startsWith('pkg:'));
    assert.equal(packageCalls.length, scenario.abort === 'preflight' || scenario.skipPackageCheck ? 0 : 1);
    if (result.aborted) {
      assert.ok(scenario.abort || ABORT_ROUTES.has(scenario.route));
      assert.equal(result.stage, scenario.abort || 'structure');
      assert.equal(writes.size, 0);
      return;
    }
    assert.equal(result.route, scenario.route);
    assert.equal(result.reviewMode, scenario.reviewMode || 'full');
    assert.deepEqual([...writes.keys()].sort(),
      result.files.map(file => file.replace('/fixture/run/', '')).sort());
    assert.equal(writeAgents.length, Math.ceil(result.files.length / FILES_PER_WRITER));
    assert.ok(writeAgents.every(count => count <= FILES_PER_WRITER));
    const stepReviewers = calls.filter(call => /:(stat|econ|qa|review)$/.test(call.label));
    const reportReviewers = calls.filter(call => call.label.startsWith('report-review:'));
    if (scenario.reviewMode === 'lite') {
      assert.ok(stepReviewers.length > 0 && stepReviewers.every(call => call.label.endsWith(':review')));
      assert.ok(reportReviewers.every(call => call.label.startsWith('report-review:combined')));
      assert.match(writes.get('review-log.md'), /Review mode: lite/);
    } else {
      assert.equal(stepReviewers.some(call => call.label.endsWith(':review')), false);
      assert.equal(reportReviewers.some(call => call.label.startsWith('report-review:combined')), false);
    }
    if (scenario.route === 'STAGGERED') {
      assert.equal(result.breakdownCensored, false);
      const sensitivity = calls.find(call => call.label === 'sensitivity');
      assert.match(sensitivity.prompt, /overall_att/);
      assert.match(sensitivity.prompt, /do NOT pass target/);
      assert.doesNotMatch(sensitivity.prompt, /target "post_average"/);
      assert.match(sensitivity.prompt, /fixed|fixedWeightNote/);
      assert.match(sensitivity.prompt, /overstate robustness/);
      const power = calls.find(call => call.label === 'power');
      assert.match(power.prompt, /implied_bias/);
      assert.match(power.prompt, /do not recompute a bias ratio/);
      assert.match(power.prompt, /bias_ratio of the 50%-power slope/);
      const diagnostics = calls.find(call => call.label === 'diagnostics');
      assert.match(diagnostics.prompt, /do not measure its bias/);
      assert.doesNotMatch(diagnostics.prompt, /TWFE can be trusted(?!")/);
      const synthesis = calls.find(call => call.label === 'estimation');
      assert.match(synthesis.prompt, /NOT independent confirmation/);
      // The grid reruns the primary specification at the resolved cluster level, and the
      // report carries it without taking a headline from it.
      assert.match(synthesis.prompt, /did_robustness/);
      assert.match(synthesis.prompt, /"drop_cohort"\]/);
      assert.match(synthesis.prompt, /specification searching/);
      assert.match(synthesis.prompt, /robustness_grid\.csv/);
      // It reruns the primary estimate's exact call, checks row 1 against it, and keeps
      // rows with another target apart from the main estimate.
      assert.match(synthesis.prompt, /every argument in the primary estimate's callArguments/);
      assert.match(synthesis.prompt, /check that row 1 equals the primary estimate/);
      assert.match(synthesis.prompt, /same_target = false/);
      assert.match(synthesis.prompt, /not separate tests/);
      // A blank clusterVar counts as not given; a detected "level" that is the unit id is the fallback.
      const given = scenario.explicitCluster?.trim() || null;
      const assignment = scenario.detectedCluster && scenario.detectedCluster !== 'id' ? scenario.detectedCluster : null;
      const clusterWant = given ?? assignment ?? 'id';
      const clusterReason = given ? 'user_given' : assignment ? 'assignment_level' : 'unit_fallback';
      for (const call of calls.filter(c => c.label.startsWith('estimate:'))) {
        assert.match(call.prompt, new RegExp(`Cluster at ${clusterWant} `));
        assert.match(call.prompt, new RegExp(`cluster_var = "${clusterWant}"`));
      }
      assert.equal(result.clusterVar, clusterWant);
      assert.equal(result.clusterReason, clusterReason);
      const impl0 = JSON.parse(writes.get('implementation.json'));
      assert.equal(impl0.cluster.var, clusterWant);
      assert.equal(impl0.cluster.reason, clusterReason);
      if (clusterReason === 'assignment_level') {
        assert.match(impl0.cluster.explanation, /ASSIGNMENT_NOTE_SENTINEL/);
        assert.equal(impl0.cluster.assignmentLevels[0].var, 'state');
      }
      // The configure agent must not pick a cluster variable of its own.
      const configure = calls.find(call => call.label === 'configure');
      assert.match(configure.prompt, /Do NOT choose a cluster variable/);
      const structure = calls.find(call => call.label === 'structure');
      assert.match(structure.prompt, given ? /user_given/ : /assignment_levels/);
      // The report states the cluster variable and why.
      const reportDraft = calls.find(call => /^report(-[a-z]+)?$/.test(call.label));
      assert.match(reportDraft.prompt, new RegExp(`cluster variable "${clusterWant}"`));
      assert.match(reportDraft.prompt, /GRID_TABLE_SENTINEL/);
      assert.match(reportDraft.prompt, /GRID_SUMMARY_SENTINEL/);
      assert.match(reportDraft.prompt, /never a grid row/);
      // Replay: only on the MCP path.
      const replayCalls = calls.filter(call => call.label === 'replay-export');
      if (scenario.path === 'mcp') {
        assert.equal(replayCalls.length, 1);
        assert.match(replayCalls[0].prompt, new RegExp(`include_data = ${Boolean(scenario.replayIncludeData)}`));
        assert.match(replayCalls[0].prompt, /"\/fixture\/run\/replay"/);
        const exported = !scenario.replayFails && !scenario.replayIncomplete;
        assert.equal(impl0.replay.exported, exported);
        assert.match(replayCalls[0].prompt, /estimator "cs"/);
        assert.match(replayCalls[0].prompt, /primaryAtt and primarySe/);
        assert.match(replayCalls[0].prompt, /full precision/);
        if (scenario.replayFails) assert.equal(impl0.replay.error, 'Nothing to export');
        if (scenario.replayIncomplete) {
          assert.equal(impl0.replay.error, 'the export returned no folder or step count');
          assert.equal(impl0.replay.primary.matchesReport, null);
        }
        if (exported) {
          assert.equal(impl0.replay.dir, '/fixture/run/replay');
          assert.equal(impl0.replay.steps, 7);
          assert.deepEqual(result.replay, impl0.replay);
          assert.deepEqual(impl0.replay.primary, {
            estimator: 'cs', replayedAtt: replayedAtt(scenario), replayedSe: replayedSe(scenario),
            reportedAtt: 0.1, reportedSe: 0.02, matchesReport: !scenario.replayDiffers,
          });
          assert.equal(logs.some(line => /Replay check: the exported cs estimate/.test(line)), Boolean(scenario.replayDiffers));
        }
        assert.equal(impl0.replay.includeData, Boolean(scenario.replayIncludeData));
      } else {
        assert.equal(replayCalls.length, 0);
        assert.equal(impl0.replay, null);
        assert.equal(result.replay, null);
      }
      const drafts = calls.filter(call => /^report(-[a-z]+)?$/.test(call.label));
      assert.ok(drafts.length > 0);
      for (const draft of drafts) assert.doesNotMatch(draft.prompt, /paper\.md/);
      const csEstimate = calls.find(call => call.label === 'estimate:cs');
      assert.match(csEstimate.prompt, /first treated at or before the\s+first sample period/);
      assert.match(csEstimate.prompt, /did >= 2\.5\.0[^.]*crossprod\(S\)\/n\^2/);
      assert.match(csEstimate.prompt, /older did[^.]*crossprod\(M\)\/G\^2/);
      assert.match(csEstimate.prompt, /-1 - anticipation/);
      assert.match(csEstimate.prompt, /callArguments/);
    }
    const implementation = JSON.parse(writes.get('implementation.json'));
    if (scenario.skipPackageCheck) {
      assert.equal(result.packageScan, 'skipped');
      assert.equal(implementation.packageScan, null);
      assert.equal(writes.has('packages-report.md'), false);
    } else {
      assert.deepEqual(result.packageScan, { environmentChanges: 2, upstreamChecked: false });
      assert.deepEqual(implementation.packageScan,
        { environmentChanges: 2, upstreamChecked: false, checks: packageSummary.checks });
      assert.equal(writes.get('packages-report.md'), packageSummary.markdown);
      assert.ok(packageCalls[0].prompt.includes('skill/references/package-api-baseline.json'));
      if (scenario.path === 'mcp') assert.ok(packageCalls[0].prompt.includes('bridge.package_provenance'));
      // Writers and correctness reviewers need the actual package observations.
      // Audience-fit reviewers evaluate the resulting draft, not source evidence.
      const reports = calls.filter(call => call.label.startsWith('report') &&
        !call.label.startsWith('report-review:audience'));
      assert.ok(reports.length > 0);
      for (const call of reports) assert.ok(call.prompt.includes('PACKAGE_DRIFT_SENTINEL'), call.label);
    }
    assert.doesNotMatch(JSON.stringify(implementation), /updatesAvailable|docsDrifting|latestCran|latestGithub/);
    if (scenario.route !== 'ADVANCED') {
      for (const draft of calls.filter(call => /^report(-[a-z]+)?$/.test(call.label))) {
        assert.ok(draft.schema.required.includes('conditionalStatements'));
        assert.equal(draft.schema.properties.conditionalStatements.type, 'array');
        assert.match(draft.prompt, /does not validate identification/);
        assert.match(draft.prompt, /times the largest pre-treatment change/);
      }
      const reportFiles = [...writes].filter(([name]) => /^report(-[a-z]+)?\.md$/.test(name));
      assert.ok(reportFiles.length > 0);
      for (const [, body] of reportFiles) {
        assert.match(body, /_Evidence verdict: \*\*INCONCLUSIVE\*\*_\n\nThe verdict holds under these conditions:\n\n- CONDITION_SENTINEL_ONE\n- CONDITION_SENTINEL_TWO/);
      }
      assert.deepEqual(JSON.parse(writes.get('implementation.json')).reports[Object.keys(result.verdicts)[0]].conditionalStatements,
        ['CONDITION_SENTINEL_ONE', 'CONDITION_SENTINEL_TWO']);
      // A positive margin (a number or a numeric string) sets the rule for a
      // non-significant effect (step-5 guide); anything else is ignored with a log line.
      const margin = Number(scenario.nullMargin) > 0 ? Number(scenario.nullMargin) : null;
      const rule = margin === null ? /no null margin was given/
        : new RegExp(`null margin of ${String(margin).replace('.', '\\.')}`);
      const drafts = calls.filter(call => /^report(-[a-z]+)?$/.test(call.label));
      const verdictReviews = calls.filter(call => /^report-review:(correctness|combined)/.test(call.label));
      assert.ok(drafts.length > 0 && verdictReviews.length > 0);
      for (const call of [...drafts, ...verdictReviews]) assert.match(call.prompt, rule, call.label);
      for (const draft of drafts) {
        assert.equal(draft.schema.properties.verdictBooleans.properties.equivalent.type, 'boolean');
      }
      assert.equal(result.nullMargin, margin);
      assert.equal(implementation.nullMargin, margin);
      assert.equal(logs.some(line => /nullMargin .* is not a positive number/.test(line)),
        scenario.nullMargin !== undefined && margin === null);
    }
    if (scenario.route === 'CANONICAL') assert.equal(calls.some(call => call.label === 'diagnostics'), false);
    if (scenario.route === 'ADVANCED') assert.equal(calls.some(call => call.label.startsWith('estimate:')), false);
    if (scenario.audience) for (const audience of scenario.audience) assert.ok(writes.has(`report-${audience}.md`));
  });
}
