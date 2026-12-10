// did-pipeline.js — a Claude Code dynamic workflow that runs a complete, reviewed
// Difference-in-Differences analysis end-to-end on a panel dataset. It is named apart from
// the repo's `did-analysis` skill so the two never share a slash command.
//
// It is the orchestration counterpart to the repo's `skill/` (the 5-step DiD method
// guides + R recipes) and `mcp/` (the did_* tool server). The workflow:
//   1. reports the installed R environment against the observed API baseline and
//      last-validated versions (offline, report-only);
//   2. runs the 5-step Roth et al. procedure, with EACH step gated by three independent
//      reviewers — statistical, economic, and artifact-QA — looping until none has an
//      open blocking issue (reviewMode "lite" uses one combined reviewer instead);
//   3. audits all generated artifacts for cross-consistency, then writes an
//      audience-tailored report that two independent reviewers (correctness + audience
//      fit) sign off on (one combined reviewer in lite mode).
//
// Install: copy to `.claude/workflows/did-pipeline.js` in a project, or link it to
//          `~/.claude/workflows/did-pipeline.js` (what install.sh does) to use it
//          everywhere; the repo's Claude Code plugin ships it as
//          `/did-analysis:did-pipeline`. Invoke as `/did-pipeline` or:
//   Workflow({
//     name: "did-pipeline",
//     args: {
//       data: "/abs/path/panel.csv",   // CSV/Parquet panel
//       idVar: "state", timeVar: "year", outcomeVar: "emp",
//       gvar: "first_treat",           // TIMING var (cohort), NOT a 0/1 indicator
//       covariates: ["lpop"],          // optional
//       clusterVar: "state",           // optional; default: the design profile's assignment level (e.g. state), else idVar
//       neverTreatedSourceCoding: "0", // how the raw data marks never-treated: 0 | NA | Inf | sentinel
//       estimators: ["cs","sa","did2s","bjs","staggered"],
//       audience: "economists",        // economists | statisticians | general | applied (or an array)
//       outputDir: "analyses",         // base dir; a per-run subfolder is minted under it
//       path: "auto",                  // auto | mcp | rfallback (force the execution path)
//       skipPackageCheck: false,
//       reviewMode: "full",            // full | lite (one combined reviewer, one round by default)
//       maxStepReviewRounds: 2,        // default 2 (1 in lite mode)
//       maxReportReviewRounds: 2,      // default 2 (1 in lite mode)
//       replayIncludeData: false,      // MCP path: copy the data into the replay folder (default: no)
//     },
//   })
//
// The workflow script never touches the filesystem or runs R itself — agents do. When
// the did_* MCP tools are registered they are preferred; otherwise agents run the R
// recipes documented in skill/references/did-step-*.md via Rscript.

// ## Contents
// - [Configuration](#configuration)
// - [Contracts](#contracts)
// - [Execution](#execution)
//   (Step 1 resolves the cluster variable; Step 3 uses it; the report states it; the replay
//   export runs after the report on the MCP path and before Compile)

// ## Configuration
export const meta = {
  name: 'did-pipeline',
  description:
    'Run a complete, reviewed Difference-in-Differences analysis on a panel dataset: inspect installed package provenance against the last-validated environment (offline, report-only), then execute the 5-step Roth et al. procedure (treatment structure, TWFE diagnostics, robust estimation, pre-trends power, HonestDiD sensitivity for the overall ATT) where EVERY step is gated by three independent reviewers — statistical, economic, and artifact-QA (one combined reviewer with reviewMode "lite") — looping until no blocking issue remains; audit all artifacts for cross-consistency; and write an audience-tailored report that a correctness reviewer and an audience-fit reviewer sign off on.',
  whenToUse:
    'When the user has a panel dataset (state-year, firm-quarter, etc.) with a treatment-timing variable and wants a credible, end-to-end DiD analysis with built-in statistical + economic review at each step, integrity-checked CSV/figure/table outputs, and a written report for a chosen audience.',
  phases: [
    { title: 'Preflight',          detail: 'Check Rscript + P0 packages, dataset readability, MCP-vs-R path' },
    { title: 'Packages',           detail: 'Installed versions + source revisions vs recorded environment (offline, report-only)' },
    { title: 'Configure',          detail: 'Resolve dataset, infer/validate column mapping, mint the run directory' },
    { title: 'Step 1 Structure',   detail: 'Panel integrity + design profile → route; gated by stat/econ/QA reviewers' },
    { title: 'Step 2 Diagnostics', detail: 'Bacon decomposition + negative weights → severity (STAGGERED only)' },
    { title: 'Step 3 Estimation',  detail: 'Robust estimators in parallel + reviewed synthesis/comparison + robustness grid' },
    { title: 'Step 4 Power',       detail: 'pretrends power analysis on the primary event study' },
    { title: 'Step 5 Sensitivity', detail: 'HonestDiD relative-magnitudes breakdown for the overall ATT (treated-unit-weighted post-period effects)' },
    { title: 'Artifact Audit',     detail: 'Consolidated integrity gate over every generated CSV/figure/table' },
    { title: 'Report',             detail: 'Audience-tailored write-up with the 7-label evidence verdict and conditional statements' },
    { title: 'Report Review',      detail: 'Correctness + audience-fit reviewers loop until both approve' },
    { title: 'Replay',             detail: 'MCP path: export an agent-free replay folder (did_export_replay)' },
    { title: 'Compile',            detail: 'Write artifacts, implementation.json, report(s), and review log' },
  ],
}

// ---------- args + defaults ----------
// Args may arrive either as a parsed object or as a JSON-encoded string (depending on how
// the workflow is invoked). Normalize so a.data/a.estimators/etc. resolve in both cases.
const a = (() => {
  const raw = args ?? {}
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return {}
    try { const parsed = JSON.parse(s); return parsed && typeof parsed === 'object' ? parsed : {} }
    catch { return {} }
  }
  return typeof raw === 'object' ? raw : {}
})()
const dataPath   = a.data ?? a.dataPath ?? null
const idVar      = a.idVar ?? null
const timeVar    = a.timeVar ?? null
const outcomeVar = a.outcomeVar ?? null
const gvar       = a.gvar ?? a.gVar ?? null            // treatment-TIMING (cohort) variable
const covariates = Array.isArray(a.covariates) ? a.covariates : []
// The cluster variable is resolved in Step 1 from the design profile's assignment level (the
// script body cannot compute it); an explicit clusterVar always wins, idVar is the last resort.
const userClusterVar = typeof a.clusterVar === 'string' && a.clusterVar.trim() ? a.clusterVar.trim() : null
const replayIncludeData = a.replayIncludeData === true || a.replayIncludeData === 'true'
const neverTreatedSourceCoding = String(a.neverTreatedSourceCoding ?? 'unknown')
const weightsVar = a.weightsVar ?? null
// Smallest effect that would matter, in outcome units, set before seeing the results. A
// non-significant ATT is evidence of a null only if its 95% CI lies within ±nullMargin.
const toPositive = (v) => {
  const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}
const nullMargin = toPositive(a.nullMargin)
if (a.nullMargin != null && nullMargin === null) {
  log(`nullMargin ${JSON.stringify(a.nullMargin)} is not a positive number in outcome units; ignoring it, so a non-significant ATT is INCONCLUSIVE.`)
}
const nullMarginRule = nullMargin === null
  ? 'A non-significant ATT is INCONCLUSIVE: no null margin was given, so the data cannot show that no effect that matters exists (equivalent = false).'
  : `A non-significant ATT is judged against the null margin of ${nullMargin} (outcome units, set before the analysis): UNINFORMATIVE if its 95% CI reaches beyond ±${nullMargin}, EVIDENCE OF NULL if the CI lies within ±${nullMargin} and the pre-test passes, otherwise INCONCLUSIVE.`
const DEFAULT_ESTIMATORS = ['cs', 'sa', 'did2s', 'bjs', 'staggered']
const estimators = (Array.isArray(a.estimators) && a.estimators.length ? a.estimators : DEFAULT_ESTIMATORS)
  .map((e) => String(e).toLowerCase())
const outputDirBase = String(a.outputDir ?? 'analyses')
const skipPackageCheck = a.skipPackageCheck ?? false
const pathMode = String(a.path ?? 'auto').toLowerCase()    // auto | mcp | rfallback
// Coerce to a non-negative integer even when a value arrives as a string (e.g. "2").
const toInt = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d }
// reviewMode 'full' (default): three independent step reviewers (stat · econ · QA) and two report
// reviewers. 'lite': one combined reviewer per step and per report and one revision round by
// default — about a third fewer agents with no revisions, under half at the round limits
// (see workflow/README.md).
const reviewMode = String(a.reviewMode ?? 'full').toLowerCase() === 'lite' ? 'lite' : 'full'
const DEFAULT_REVIEW_ROUNDS = reviewMode === 'lite' ? 1 : 2
const maxStepReviewRounds   = toInt(a.maxStepReviewRounds, DEFAULT_REVIEW_ROUNDS)
const maxReportReviewRounds = toInt(a.maxReportReviewRounds, DEFAULT_REVIEW_ROUNDS)
// Compile: each write-agent copies up to this many finished files verbatim.
const FILES_PER_WRITER = 4
// Don't start a fresh review round below these remaining-token floors.
const STEP_BUDGET_FLOOR   = 60_000
const REPORT_BUDGET_FLOOR = 50_000

// Audience profiles steer the report writer + audience-fit reviewer. The user may pass a
// single audience or an array (one report variant per audience).
const AUDIENCE_PROFILE = {
  economists:    'Lead with the causal estimand and its economic magnitude/mechanism, then policy relevance. Econometric rigor (identification, robust estimator, sensitivity) is present but in service of the economics. Report effects in interpretable units and benchmark magnitudes against the relevant literature.',
  statisticians: 'Foreground estimator properties, identification assumptions, the TWFE-bias diagnosis, inference (clustering, event-study coefficients), and the HonestDiD/pre-trends sensitivity analysis. Be precise about what is assumed vs. what is tested.',
  general:       'Plain-language and intuition-first, with minimal jargon. Explain what difference-in-differences asks, what the headline effect means in concrete terms, and how much to trust it. Relegate technical detail (estimators, matrices, breakdown M) to an appendix.',
  applied:       'Lead with the decision and the bottom-line effect, then practical caveats and what it implies for policy/practice. Keep technical machinery light; emphasize whether the finding is robust enough to act on.',
}
const SUPPORTED_AUDIENCES = Object.keys(AUDIENCE_PROFILE)
const audiences = (Array.isArray(a.audience) ? a.audience : [a.audience ?? 'economists'])
  .map((x) => String(x).toLowerCase())
  .filter((x) => SUPPORTED_AUDIENCES.includes(x))
const audienceList = [...new Set(audiences.length ? audiences : ['economists'])]

// BEGIN GENERATED PACKAGE INVENTORY
// Source: skill/references/package-registry.json; run node scripts/package-maintenance.mjs sync.
const PACKAGES = [
  {"name":"did","priority":"P0","install":"required","source":"cran","repo":"bcallaway11/did"},
  {"name":"fixest","priority":"P0","install":"required","source":"cran","repo":"lrberge/fixest"},
  {"name":"did2s","priority":"P0","install":"required","source":"cran","repo":"kylebutts/did2s"},
  {"name":"didimputation","priority":"P0","install":"required","source":"cran","repo":"kylebutts/didimputation"},
  {"name":"staggered","priority":"P0","install":"required","source":"cran","repo":"jonathandroth/staggered"},
  {"name":"bacondecomp","priority":"P0","install":"required","source":"cran"},
  {"name":"TwoWayFEWeights","priority":"P0","install":"required","source":"cran"},
  {"name":"HonestDiD","priority":"P0","install":"required","source":"cran","repo":"asheshrambachan/HonestDiD"},
  {"name":"pretrends","priority":"P0","install":"required","source":"github","repo":"jonathandroth/pretrends"},
  {"name":"panelView","priority":"P0","install":"required","source":"cran"},
  {"name":"DRDID","priority":"P1","install":"optional","source":"cran"},
  {"name":"etwfe","priority":"P1","install":"optional","source":"cran"},
  {"name":"DIDmultiplegt","priority":"P1","install":"optional","source":"cran"},
  {"name":"DIDmultiplegtDYN","priority":"P1","install":"optional","source":"cran"},
  {"name":"gsynth","priority":"P1","install":"optional","source":"cran"},
  {"name":"synthdid","priority":"P1","install":"optional","source":"github","repo":"synth-inference/synthdid"},
  {"name":"contdid","priority":"P1","install":"manual","source":"cran","repo":"bcallaway11/contdid"},
  {"name":"triplediff","priority":"P1","install":"manual","source":"cran","repo":"marcelortizv/triplediff"},
  {"name":"fect","priority":"P1","install":"optional","source":"cran","repo":"xuyiqing/fect"},
  {"name":"DIDHAD","priority":"P1","install":"optional","source":"cran","repo":"chaisemartinPackages/did_had"},
  {"name":"YatchewTest","priority":"P2","install":"manual","source":"cran"},
  {"name":"jsonlite","priority":null,"install":"required","source":"cran"},
  {"name":"data.table","priority":null,"install":"required","source":"cran"},
  {"name":"ggplot2","priority":null,"install":"required","source":"cran"},
  {"name":"arrow","priority":null,"install":"manual","source":"cran"},
  {"name":"polars","priority":null,"install":"manual","source":"r-universe"},
]
// END GENERATED PACKAGE INVENTORY

// Repo locations agents read recipes / package docs from. The workflow is part of the repo,
// so these resolve relative to the working tree; agents resolve them with Glob/Read if the
// relative path misses (e.g. when the workflow is symlinked into ~/.claude/workflows).
const SKILL = 'skill'
const STEP_GUIDE = {
  structure:   `${SKILL}/references/did-step-1-treatment-structure.md`,
  diagnostics: `${SKILL}/references/did-step-2-diagnostics.md`,
  estimation:  `${SKILL}/references/did-step-3-estimation.md`,
  power:       `${SKILL}/references/did-step-4-power-analysis.md`,
  sensitivity: `${SKILL}/references/did-step-5-sensitivity-inference.md`,
}

// ---------- shared context for every agent ----------
const SHARED = `
You are an agent inside an automated Difference-in-Differences (DiD) analysis workflow.

Dataset:        ${dataPath ?? '(not given — the Configure agent must locate it)'}
Column mapping: id=${idVar ?? '?'}, time=${timeVar ?? '?'}, outcome=${outcomeVar ?? '?'}, gvar(timing)=${gvar ?? '?'}
Covariates:     ${covariates.length ? covariates.join(', ') : '(none)'}
Cluster var:    ${userClusterVar ? `${userClusterVar} (given by the user)` : '(not given: Step 1 sets it to the design profile\'s assignment level, falling back to the unit id)'}
Weights var:    ${weightsVar ?? '(none — run unweighted)'}
Never-treated raw coding: ${neverTreatedSourceCoding}

Execution path:
- If did_* MCP tools are available to you (search for them with ToolSearch, e.g. "did_estimate"),
  PREFER them and pass handle ids forward WITHIN your own turn only.
- Otherwise (the common case), run the R recipes documented in the repo's skill guides via Rscript
  through the Bash tool. The relevant guide for each step is named in your task.
- Do NOT mix the two paths within one analysis; use whichever the Preflight reported.
- Repo paths such as skill/... are relative to the DID repo checkout. If one does not resolve (the
  workflow can run from ~/.claude/workflows or a plugin cache), locate the skill folder first:
  ./skill, ~/.claude/skills/did-analysis, or Glob for "**/did-step-1-treatment-structure.md".

Hard rules:
- NEVER fabricate data, results, figures, or numbers. If something cannot be computed, say so plainly.
- 'gvar' is the treatment-TIMING (cohort) variable — the period a unit is first treated — NOT a 0/1
  indicator. Never-treated units are recoded PER ESTIMATOR: Callaway-Sant'Anna (did)=0; Sun-Abraham
  (fixest sunab) and staggered=Inf; BJS (didimputation)=0 (no balanced panel needed);
  Gardner (did2s) builds an explicit 0/1 'treat' from gvar. Units first treated at or before the
  first sample period (always-treated) are DROPPED, never recoded as never-treated.
- Estimator conventions (they match the step-3 guide and the did_* tools): Callaway-Sant'Anna event
  studies use base_period = "universal" (the reference is e = -1, or -1 - anticipation). Wrap did2s() in
  fixest::setFixest_estimation(fixef.rm = "none") and reset it afterwards, or check that no cohort
  was dropped. Overall ATTs are comparable static aggregations: cs aggte(type = "simple"); sa
  aggregate(model, agg = "ATT"); bjs did_imputation() without horizon; did2s second stage
  ~ i(treat, ref = FALSE); staggered estimand = "simple". Time-invariant covariates enter sa, did2s
  and bjs interacted with time; staggered cannot use covariates. Without never-treated units, sa
  uses the last-treated cohort as the control and drops the periods from its adoption on.
  did2s and staggered pre-period coefficients are not comparable placebo estimates (did2s fits its
  first stage on them; staggered assumes random treatment timing), so Steps 4-5 use cs or sa.
- Sampling weights: ${weightsVar ? `the weights column is "${weightsVar}" — pass it to estimators that accept weights (e.g. did::att_gt(weightsname="${weightsVar}"), feols(weights=~${weightsVar}), DRDID) and report the weighted estimate; note any estimator that cannot use it.` : 'no weights column was supplied — run unweighted and say so.'}
- Never print rows of the input dataset (no head(), print(df) or row dumps): everything you print is
  sent to the model provider. Print column names, counts, ranges and summary tables instead.
- Cross-stage state lives ONLY in files under the run directory and in the JSON you return. Earlier
  agents' in-memory R/MCP handles do not survive to you; re-derive from the data + saved artifacts.
- Save every artifact you generate under the run directory: tables/CSVs in <runDir>/tables/, figures in
  <runDir>/figures/. Return a manifest of what you wrote.
- Output Markdown in any prose fields.
`.trim()

// ---------- schemas ----------
const ISSUE = {
  type: 'object',
  required: ['severity', 'issue', 'status'],
  properties: {
    severity:    { type: 'string', enum: ['blocking', 'major', 'minor'] },
    issue:       { type: 'string', description: 'The problem or question, stated concretely.' },
    suggestedFix:{ type: 'string', description: 'A concrete change that would resolve it.' },
    status:      { type: 'string', enum: ['open', 'resolved'], description: 'resolved only if a prior round already addressed it.' },
  },
}
const REVIEW_SCHEMA = {
  type: 'object',
  required: ['verdict', 'summary', 'issues'],
  properties: {
    verdict: { type: 'string', enum: ['approved', 'changes-requested'] },
    summary: { type: 'string', description: 'One-paragraph verdict from this reviewer\'s lens.' },
    issues:  { type: 'array', items: ISSUE },
  },
}

const ARTIFACT = {
  type: 'object',
  required: ['path', 'type', 'role'],
  properties: {
    path:            { type: 'string', description: 'Path under the run directory.' },
    type:            { type: 'string', enum: ['csv', 'figure', 'table', 'json'] },
    role:            { type: 'string', description: 'What this file is (e.g. "event-study coefficients", "rollout plot").' },
    expectedHeaders: { type: 'array', items: { type: 'string' } },
    expectedRows:    { type: 'integer' },
    keyValues:       { type: 'string', description: 'Headline numbers the file should contain, for cross-checking.' },
  },
}
const STEP_BASE_PROPS = {
  summary:   { type: 'string', description: 'What this step found, in prose.' },
  markdown:  { type: 'string', description: 'A self-contained Markdown writeup of this step (for the per-step .md file).' },
  artifacts: { type: 'array', items: ARTIFACT, description: 'Every file this step wrote under the run directory.' },
  rCode:     { type: 'string', description: 'The exact R (or tool calls) that produced these results, for reproducibility.' },
}

const PREFLIGHT_SCHEMA = {
  type: 'object',
  required: ['runnable', 'path', 'rOk', 'datasetOk', 'summary'],
  properties: {
    runnable:    { type: 'boolean', description: 'False if the analysis cannot proceed (missing R/packages/dataset).' },
    path:        { type: 'string', enum: ['mcp', 'rfallback'], description: 'Which execution path downstream agents should use.' },
    rOk:         { type: 'boolean' },
    rscriptPath: { type: 'string' },
    rVersion:    { type: 'string' },
    packagesMissing: { type: 'array', items: { type: 'string' }, description: 'Required packages that are absent or failed a load check; metadata alone does not check loadability.' },
    datasetOk:   { type: 'boolean' },
    columns:     { type: 'array', items: { type: 'string' }, description: 'Detected columns in the dataset.' },
    blockers:    { type: 'array', items: { type: 'string' } },
    summary:     { type: 'string' },
  },
}

const PKG_SUMMARY_SCHEMA = {
  type: 'object',
  required: ['environmentChanges', 'checks', 'markdown'],
  properties: {
    environmentChanges: { type: 'integer' },
    checks: { type: 'array', items: { type: 'object', required: ['package', 'installed', 'status'], properties: {
      package: { type: 'string' }, installed: { type: 'string', description: 'Observed version, missing, or unknown.' },
      validatedVersion: { type: 'string' }, remoteSha: { type: 'string' },
      status: { type: 'string', enum: ['matches', 'changed', 'missing', 'unknown'] },
      notes: { type: 'string' },
    } } },
    headline:         { type: 'string' },
    markdown:         { type: 'string', description: 'Offline package provenance report; never claim an upstream release was checked.' },
  },
}

const CONFIG_SCHEMA = {
  type: 'object',
  required: ['datasetResolved', 'runDir', 'dataPath', 'idVar', 'timeVar', 'outcomeVar', 'gvar', 'mappingRationale'],
  properties: {
    datasetResolved: { type: 'boolean', description: 'False if no real user dataset could be resolved (then the workflow aborts rather than analyzing a stand-in).' },
    abortReason:     { type: 'string', description: 'If datasetResolved is false, the message to show the user.' },
    runDir:        { type: 'string', description: 'The created per-run output directory (absolute or repo-relative).' },
    dataPath:      { type: 'string' },
    idVar:         { type: 'string' },
    timeVar:       { type: 'string' },
    outcomeVar:    { type: 'string' },
    gvar:          { type: 'string', description: 'Treatment-timing/cohort column (confirmed constant within unit and non-binary).' },
    covariates:    { type: 'array', items: { type: 'string' } },
    clusterVar:    { type: 'string', description: 'Only the cluster variable the USER supplied; leave empty otherwise (Step 1 detects the assignment level).' },
    neverTreatedSourceCoding: { type: 'string', enum: ['0', 'NA', 'Inf', 'sentinel', 'unknown'] },
    weightsVar:    { type: 'string' },
    gvarValidated: { type: 'boolean', description: 'True if gvar is constant within unit and not a 0/1 indicator.' },
    warnings:      { type: 'array', items: { type: 'string' } },
    mappingRationale: { type: 'string', description: 'Why these columns were chosen — so a wrong guess is catchable.' },
  },
}

// ## Contracts
const EVENT_STUDY = {
  type: 'object',
  required: ['betahat', 'tVec', 'sigmaIsDiagonalFallback'],
  properties: {
    betahat: { type: 'array', items: { type: 'number' }, description: 'Event-study coefficients in tVec order.' },
    tVec:    { type: 'array', items: { type: 'number' }, description: 'Relative event times (e.g. -3..4), excluding the reference period.' },
    sigma:   {
      type: 'object',
      properties: {
        values: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'VCOV as nested rows.' },
        dim:    { type: 'array', items: { type: 'integer' }, description: '[nrow, ncol].' },
      },
    },
    sigmaIsDiagonalFallback: { type: 'boolean', description: 'True unless a full matched VCOV was extracted (cs via its influence function, sa via sunab_beta_vcv, did2s via vcov(model)); bjs and staggered fall back to diag(se^2).' },
  },
}
const ESTIMATE_SCHEMA = {
  type: 'object',
  required: ['estimator', 'ran', 'eventStudy'],
  properties: {
    estimator:  { type: 'string', enum: ['cs', 'sa', 'did2s', 'bjs', 'staggered'] },
    ran:        { type: 'boolean' },
    overallATT: { type: 'number' },
    se:         { type: 'number' },
    ci:         { type: 'array', items: { type: 'number' }, description: '[low, high].' },
    eventStudy: EVENT_STUDY,
    neverTreatedRecode: { type: 'string', description: 'How never-treated was coded for this estimator.' },
    metadata:   { type: 'string', description: 'Clustering, covariates, reference period, package version.' },
    callArguments: { type: 'string', description: 'The exact call behind overallATT, so it can be rerun: MCP, the did_estimate arguments as JSON (seed included); R, the estimator call with its seed.' },
    estimand:   { type: 'string', description: 'What the overall ATT averages (overall ATT = the average effect over treated unit-periods) and its weights.' },
    comparisonGroup: { type: 'string', description: 'The comparison group (never-treated, not-yet-treated, last-treated cohort, imputed counterfactual).' },
    clusters: {
      type: 'object',
      description: 'From the estimate metadata (MCP: clusters) or counted in R.',
      properties: {
        var:               { type: 'string' },
        nClusters:         { type: 'integer' },
        nTreatedClusters:  { type: 'integer' },
        applied:           { type: 'boolean', description: 'False when the estimator could not cluster at this variable (e.g. staggered).' },
      },
    },
    eventComposition: { type: 'string', description: 'For thin event times (fewer than 10 treated clusters): event time, cohorts, treated units and treated clusters (MCP: event_composition).' },
    reliabilityNotes: { type: 'array', items: { type: 'string' }, description: 'The estimate\'s reliability_notes, verbatim.' },
    artifacts:  { type: 'array', items: ARTIFACT },
    error:      { type: 'string', description: 'If ran=false, why.' },
  },
}
const ESTIMATION_SUMMARY_SCHEMA = {
  type: 'object',
  required: ['primaryEstimator', 'agree', 'estimates', 'summary', 'markdown', 'artifacts'],
  properties: {
    primaryEstimator: { type: 'string', description: 'The estimator carried forward to Steps 4-5: cs by default, sa if cs failed. did2s, bjs and staggered only as a last resort (their pre-period coefficients are not comparable placebo estimates).' },
    cv:               { type: 'number', description: 'Coefficient of variation of overall ATT across estimators that ran.' },
    agree:            { type: 'boolean', description: 'True if the comparable overall ATTs agree (cv < 0.2 and signs match). Agreement is not independent confirmation: the estimators share the data and the parallel-trends assumption.' },
    clusterVar:       { type: 'string', description: 'The cluster variable the estimators used.' },
    clusterSummary:   { type: 'string', description: 'n_clusters and n_treated_clusters for that variable, and any estimator that could not cluster.' },
    estimates:        { type: 'array', items: ESTIMATE_SCHEMA },
    comparisonTable:  { type: 'string', description: 'Markdown table of estimator vs overall ATT, SE, CI.' },
    robustnessGrid:   { type: 'string', description: 'Markdown table of every robustness-grid row around the primary estimator\'s main specification (change, estimator, status, ATT, SE, 95% CI, whether the row keeps the main target; skipped and failed rows with their reason).' },
    robustnessSummary: { type: 'string', description: 'The grid in a few sentences: whether row 1 reproduced the primary estimate; the ATT range over rows that keep the main target; rows that change it (a cohort left out or lost to anticipation), each compared with an estimate for the same cohorts; rows with the opposite sign; rows whose 95% CI includes zero when the main one\'s excludes it, or the reverse, and what each of those rows changed.' },
    summary:          { type: 'string' },
    markdown:         { type: 'string' },
    artifacts:        { type: 'array', items: ARTIFACT },
  },
}

const STRUCTURE_SCHEMA = {
  type: 'object',
  required: ['route', 'isBalanced', 'clusterVar', 'clusterReason', 'summary', 'markdown', 'artifacts'],
  properties: {
    route:      { type: 'string', enum: ['CANONICAL', 'STAGGERED', 'ADVANCED', 'NO_TREATMENT', 'NO_COMPARISON'], description: 'NO_COMPARISON: every unit is treated at the same date and none stays untreated, so there is no valid comparison group.' },
    isBalanced: { type: 'boolean' },
    nUnits:     { type: 'integer' },
    nPeriods:   { type: 'integer' },
    cohorts:    { type: 'string', description: 'Cohort summary (timing dates + sizes).' },
    integrityIssues: { type: 'array', items: { type: 'string' } },
    routeReason: { type: 'string' },
    clusterVar:  { type: 'string', description: 'The cluster variable for all later steps: the user-given one, else the first assignment level of the design profile, else the unit id.' },
    clusterReason: { type: 'string', enum: ['user_given', 'assignment_level', 'unit_fallback'], description: 'Why clusterVar was chosen.' },
    assignmentLevels: {
      type: 'array',
      description: 'did_profile_design assignment_levels (finest grouping first), or the R-fallback equivalent.',
      items: { type: 'object', properties: { var: { type: 'string' }, nGroups: { type: 'integer' }, nTreatedGroups: { type: 'integer' } } },
    },
    assignmentNote: { type: 'string', description: 'did_profile_design assignment_note, or the fallback equivalent; empty if no assignment level was found.' },
    ...STEP_BASE_PROPS,
  },
}
const TWFE_SCHEMA = {
  type: 'object',
  required: ['severity', 'summary', 'markdown', 'artifacts'],
  properties: {
    forbiddenWeightPct: { type: 'number', description: 'Goodman-Bacon forbidden-comparison weight share, % ("Later vs Earlier Treated" + "Later vs Always Treated").' },
    negWeightPct:       { type: 'number', description: 'TwoWayFEWeights negative-weight share, % (descriptive only: it cannot exceed 50 because the weights sum to 1).' },
    negWeightSum:       { type: 'number', description: 'Sum of the negative weights, in absolute value.' },
    negCellSharePct:    { type: 'number', description: 'Share of treated (g,t) cells with a negative weight, %.' },
    sensitivityRatio:   { type: 'number', description: 'TwoWayFEWeights sensitivity measure sigma_fe/|beta_fe|, when available.' },
    severity:           { type: 'string', enum: ['MINIMAL', 'MILD', 'MODERATE', 'SEVERE'] },
    recommendation:     { type: 'string' },
    ...STEP_BASE_PROPS,
  },
}
const POWER_SCHEMA = {
  type: 'object',
  required: ['powerQuality', 'biasRatio', 'summary', 'markdown', 'artifacts'],
  properties: {
    detectableSlope50: { type: 'number', description: 'Detectable linear-trend slope at 50% power, in outcome units per period.' },
    detectableSlope80: { type: 'number', description: 'Detectable linear-trend slope at 80% power, in outcome units per period.' },
    pretrendsP:        { type: 'number', description: 'Joint pre-trends test p-value.' },
    target:            { type: 'string', description: 'The target the bias is computed for (default overall_att, the same as Step 5), with its label.' },
    targetNotes:       { type: 'array', items: { type: 'string' }, description: 'Every entry of did_power_analysis notes, verbatim (a target that leaves out event times an event window cut, or a default that fell back to equal weights).' },
    targetEstimate:    { type: 'number' },
    impliedBias50:     { type: 'number', description: 'Bias in the target if the 50%-power linear trend continued after treatment (did_power_analysis implied_bias).' },
    impliedBias80:     { type: 'number', description: 'Same for the 80%-power slope.' },
    biasRatio80:       { type: 'number', description: 'bias_ratio of the 80%-power slope: |implied bias| / |target estimate|.' },
    biasRatio:         { type: 'number', description: 'bias_ratio of the 50%-power slope: |implied bias| / |target estimate|. Below 1 is "powered" in the verdict. Taken from did_power_analysis, not recomputed.' },
    powerQuality:      { type: 'string', enum: ['excellent', 'good', 'moderate', 'poor'], description: 'Secondary label only; the verdict uses biasRatio.' },
    diagonalCaveat:    { type: 'boolean', description: 'True if computed from a diagonal-sigma fallback (an approximation that ignores correlation between event-time estimates).' },
    ...STEP_BASE_PROPS,
  },
}
const SENSITIVITY_SCHEMA = {
  type: 'object',
  required: ['breakdownM', 'breakdownCensored', 'significantOriginal', 'target', 'summary', 'markdown', 'artifacts'],
  properties: {
    breakdownM:          { type: 'number', description: 'Largest relative-magnitude Mbar whose robust CI excludes zero; 0 when the original CI already includes zero.' },
    breakdownCensored:   { type: 'boolean', description: 'True if every tested Mbar still excludes zero, so the breakdown is at least breakdownM.' },
    significantOriginal: { type: 'boolean', description: 'True if the original (Mbar = 0) CI excludes zero.' },
    target:              { type: 'string', description: 'The analyzed parameter (target_label), e.g. "overall ATT (post-period effects e=0..3 weighted by treated units: 191, 60, 20, 20)".' },
    targetEstimate:      { type: 'number', description: 'target_estimate.' },
    targetSe:            { type: 'number', description: 'target_se: sqrt(l\'Sigma l) with the weights held fixed.' },
    notes:               { type: 'array', items: { type: 'string' }, description: 'Every entry of the tool\'s notes, verbatim (thin event times in the target; a target that leaves out event times a window cut; a default that fell back to equal weights; fixed-weight SE note).' },
    fixedWeightNote:     { type: 'boolean', description: 'True if the note that the estimator\'s own overall-ATT SE exceeds 1.2 times target_se fired (the breakdown may overstate robustness).' },
    robustCIs:           { type: 'string', description: 'Markdown table of M (Mbar) vs robust CI.' },
    diagonalCaveat:      { type: 'boolean' },
    ...STEP_BASE_PROPS,
  },
}

const REPLAY_SCHEMA = {
  type: 'object',
  required: ['exported'],
  properties: {
    exported: { type: 'boolean' },
    dir:      { type: 'string', description: 'Absolute folder of the replay (did_export_replay dir).' },
    steps:    { type: 'integer', description: 'Number of recorded steps (did_export_replay steps).' },
    primaryAtt: { type: 'number', description: 'overall.att of the primary estimate in the exported expected/ files, at full precision.' },
    primarySe:  { type: 'number', description: 'overall.se of the primary estimate in the exported expected/ files, at full precision.' },
    error:    { type: 'string', description: 'If exported is false, the tool message.' },
  },
}

// The replay must reproduce the estimate the report uses: its primary ATT and SE are compared
// with Step 3's at this relative tolerance, which allows for an agent rounding either number to
// three significant digits; a different estimate (another estimator, sample or clustering)
// almost always differs by more.
const REPLAY_MATCH_REL_TOL = 5e-3
const finiteOrNull = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
const closeTo = (x, y) => Math.abs(x - y) <= REPLAY_MATCH_REL_TOL * Math.max(Math.abs(x), Math.abs(y), 1e-12)

const AUDIT_SCHEMA = {
  type: 'object',
  required: ['allConsistent', 'issues', 'markdown'],
  properties: {
    allConsistent: { type: 'boolean' },
    checked:       { type: 'integer', description: 'Number of artifacts checked.' },
    issues:        { type: 'array', items: ISSUE },
    offendingStep: { type: 'string', description: 'If a single step is responsible for blocking issues, name it; else empty.' },
    markdown:      { type: 'string', description: 'The artifact-audit.md body.' },
  },
}

const REPORT_SCHEMA = {
  type: 'object',
  required: ['markdown', 'verdict', 'conditionalStatements'],
  properties: {
    markdown: { type: 'string', description: 'The full report body for this audience.' },
    verdict:  { type: 'string', enum: ['STRONG EVIDENCE', 'MIXED', 'FRAGILE', 'SUGGESTIVE', 'EVIDENCE OF NULL', 'UNINFORMATIVE', 'INCONCLUSIVE'] },
    conditionalStatements: { type: 'array', items: { type: 'string' }, description: 'The verdict as short conditional statements: the estimate and its precision; the null margin when relevant; the sensitivity result; the open assumptions (parallel trends, no anticipation, the clustering level). Empty only for a routing report.' },
    verdictBooleans: {
      type: 'object',
      properties: {
        attSig:         { type: 'boolean' },
        powered:        { type: 'boolean' },
        pretestPass:    { type: 'boolean' },
        robust:         { type: 'boolean' },
        estimatorsAgree:{ type: 'boolean' },
        equivalent:     { type: 'boolean', description: '95% CI within ±nullMargin; false when no margin was given.' },
      },
    },
  },
}

// ---------- helpers ----------
const lbl = (base, it) => (it === 0 ? base : `${base} (round ${it})`)
const openIssues = (reviews) =>
  (reviews ?? [])
    .flatMap((r) => (r && Array.isArray(r.issues) ? r.issues : []))
    .filter((i) => i && i.severity !== 'minor' && i.status !== 'resolved')
const issueBlock = (reviews) =>
  openIssues(reviews)
    .map((i) => `- [${i.severity}] ${i.issue}${i.suggestedFix ? ` — suggested fix: ${i.suggestedFix}` : ''}`)
    .join('\n') || '(none)'

// Render a compact, prompt-safe view of a result object for downstream agents.
const brief = (obj) => {
  try { return JSON.stringify(obj, (k, v) => (k === 'rCode' || k === 'markdown' ? undefined : v)) } catch { return String(obj) }
}

// ---------- the reviewed-step engine ----------
// One executor + three independent reviewers (statistical, economic, artifact-QA) run in
// parallel each round; the step finishes only when no reviewer has an open blocking/major issue.
const runReviewedStep = async ({ title, label, guide, runDir, execSchema, execPrompt, criteria }) => {
  phase(title)
  let result = await agent(execPrompt(null), { label, phase: title, schema: execSchema })

  const reviewFull = (res) =>
    parallel([
      () => agent(
        `${SHARED}\n\nYou are the STATISTICAL reviewer for the "${title}" step (independent of the analyst). Read the step guide at ${guide}.\n\nThe analyst returned:\n${brief(res)}\n\nScrutinize statistical correctness: ${criteria.stat}\nRaise concrete blocking/major issues where the method, assumptions, coding, or inference are wrong or unjustified. Approve only if sound. Return JSON.`,
        { label: `${label}:stat`, phase: title, schema: REVIEW_SCHEMA },
      ),
      () => agent(
        `${SHARED}\n\nYou are the ECONOMIC reviewer for the "${title}" step (independent of the analyst). Judge whether the results are economically SENSIBLE in this applied context.\n\nThe analyst returned:\n${brief(res)}\n\nConsider: ${criteria.econ}\nRaise blocking/major issues if signs/magnitudes are implausible, mechanisms are missing, or the framing oversells. Approve if economically reasonable. Return JSON.`,
        { label: `${label}:econ`, phase: title, schema: REVIEW_SCHEMA },
      ),
      () => agent(
        `${SHARED}\n\nYou are the ARTIFACT-QA reviewer for the "${title}" step. The report agent will consume these files later, so verify their integrity using Bash/Read on the run directory ${runDir}.\n\nThe analyst declared these artifacts:\n${brief((res && res.artifacts) || [])}\n\nCheck EACH: file exists and is non-empty; CSVs parse with the expected headers, row counts, and finite values (no stray NA where a number is expected); figures are valid non-empty images (PNG/PDF header, size > 0); tables are well-formed; AND ${criteria.qa}. Cross-check that values in the files match the analyst's returned numbers. Raise blocking issues for anything malformed, missing, or inconsistent. Return JSON.`,
        { label: `${label}:qa`, phase: title, schema: REVIEW_SCHEMA },
      ),
    ])
  // Lite mode: one reviewer covers all three lenses.
  const reviewLite = (res) =>
    parallel([
      () => agent(
        `${SHARED}\n\nYou are the single REVIEWER for the "${title}" step (lite review mode; independent of the analyst). Read the step guide at ${guide}.\n\nThe analyst returned:\n${brief(res)}\n\nCheck three things and raise concrete blocking/major issues for any failure: (1) statistical correctness — ${criteria.stat} (2) economic sense — ${criteria.econ} (3) artifact integrity — using Bash/Read on ${runDir}, every declared artifact exists, parses or renders, matches the returned numbers, and ${criteria.qa}. Approve only if all three are sound. Return JSON.`,
        { label: `${label}:review`, phase: title, schema: REVIEW_SCHEMA },
      ),
    ])
  const review = reviewMode === 'lite' ? reviewLite : reviewFull

  let reviews = await review(result)
  let round = 0
  while (openIssues(reviews).length) {
    if (round >= maxStepReviewRounds) { log(`${title}: reached max ${maxStepReviewRounds} review round(s) with open issues — proceeding and flagging them.`); break }
    if (budget.total && budget.remaining() < STEP_BUDGET_FLOOR) { log(`${title}: token budget low — stopping the review loop and flagging open issues.`); break }
    round++
    log(`${title}: revising to address ${openIssues(reviews).length} open issue(s) (round ${round}).`)
    result = await agent(execPrompt(reviews), { label: lbl(label, round), phase: title, schema: execSchema })
    reviews = await review(result)
  }
  return { result, reviews, rounds: round, openIssues: openIssues(reviews) }
}

// =====================================================================================
// ## Execution
// =====================================================================================

// ---- 1. Preflight -------------------------------------------------------------------
phase('Preflight')
const preflight = await agent(
  `${SHARED}\n\nPreflight the environment using read-only Bash. Do NOT install anything or modify files.\n` +
  `1. Confirm Rscript is on PATH (capture its path + version), OR detect that the did_* MCP tools are registered.\n` +
  `2. Probe the registry-required packages: ${PACKAGES.filter(p => p.install === 'required').map(p => p.name).join(', ')} (use Rscript -e 'requireNamespace(...)' with options(rgl.useNULL=TRUE); for MCP use did_ping bridge.package_provenance and state that metadata confirms installation, not namespace loadability); list any that fail. Optional packages should be checked only if the chosen method needs them.\n` +
  `3. Confirm the dataset ${dataPath ?? '(path not supplied — note this; Configure will locate it)'} is readable and list its columns + row count.\n` +
  `4. Decide the execution path: "mcp" only if did_* tools are actually available, else "rfallback". (Requested: ${pathMode}.)\n` +
  `Set runnable=false (with blockers) if R is missing AND MCP is unavailable, or if no dataset can be read. If a P0 package is missing, note that the user should run Rscript mcp/r/install_packages.R — do NOT install it yourself. Return JSON.`,
  { label: 'preflight', phase: 'Preflight', schema: PREFLIGHT_SCHEMA },
)
if (!preflight.runnable) {
  log(`Preflight failed — cannot run the analysis: ${(preflight.blockers ?? []).join('; ') || preflight.summary}`)
  return { aborted: true, stage: 'preflight', blockers: preflight.blockers ?? [], summary: preflight.summary }
}
const execPath = pathMode === 'mcp' || pathMode === 'rfallback' ? pathMode : preflight.path
log(`Preflight OK — execution path: ${execPath}; missing P0 packages: ${(preflight.packagesMissing ?? []).join(', ') || 'none'}.`)

// ---- 2. Packages (offline, report-only) ---------------------------------------------
let pkgSummary = null
let pkgChecks = []
if (!skipPackageCheck) {
  phase('Packages')
  log('Inspecting the installed R environment (offline)...')
  pkgSummary = await agent(
    `${SHARED}\n\nInspect package provenance once, locally. Do not browse upstream, install packages, rewrite a baseline, or read entire package manuals.\n` +
    `Selected execution path: ${execPath}. For MCP, call did_ping and use bridge.package_provenance from the server's actual R environment. For rfallback, run the preflight Rscript (${preflight.rscriptPath || 'Rscript'}) with ${SKILL}/scripts/package-status.R; resolve the installed skill location if needed.\n` +
    `Compare observations with ${SKILL}/references/package-versions.md (last validated, NOT pinned) and ${SKILL}/references/package-api-baseline.json (observed API baseline, NOT a validation certificate). Missing optional/manual packages are informational. Missing required packages or changed versions need explicit notes. A matching version is not a full compatibility test.\n` +
    `Return checks and a packages-report.md table with package, installed version, last-validated version, source SHA and status; count changed installed versions/revisions in environmentChanges. Use unknown if inspection is unavailable. Say upstream releases were not checked. For a needed argument, use ${SKILL}/scripts/package-doc.R PACKAGE TOPIC in the same R environment.`,
    { label: 'pkg:environment', phase: 'Packages', schema: PKG_SUMMARY_SCHEMA },
  )
  pkgChecks = pkgSummary.checks ?? []
  log(`Package environment: ${pkgSummary.environmentChanges} observed change(s).`)
} else {
  log('Skipping package environment report (skipPackageCheck=true).')
}

// ---- 3. Configure -------------------------------------------------------------------
phase('Configure')
const config = await agent(
  `${SHARED}\n\nYou are the configuration agent. Read the step-1 guide at ${STEP_GUIDE.structure} for what a valid DiD design needs.\n` +
  `1. Resolve the dataset:\n` +
  (dataPath
    ? `   A path WAS supplied: "${dataPath}". Use it VERBATIM (quote it when passing to R/Bash — it may contain spaces). Do NOT substitute any other file. If this exact file cannot be read/parsed, set datasetResolved=false with a clear abortReason — do NOT fall back to any other dataset.\n`
    : `   No path was supplied. Search the working tree for a genuine USER panel dataset (CSV/Parquet/DTA), but EXCLUDE these directories entirely: mcp/, test/, tests/, fixtures/, node_modules/, analyses/, .git/, and anything under skill/. A file under any of those (e.g. mcp/test/fixtures/mpdta.csv) is a TEST FIXTURE, not user data — NEVER analyze it. If the only candidates are test fixtures, or nothing plausible is found, set datasetResolved=false with abortReason asking the user to pass an explicit \`data\` path. Never invent or stand in a dataset.\n`) +
  `2. Read the header and summarize each column with R (type, number of distinct values, range; for candidate timing columns, the distinct values and their counts) without printing data rows, then confirm/infer the column mapping (id, time, outcome, gvar-timing, covariates, weights). Do NOT choose a cluster variable: set clusterVar only to the one the user supplied (${userClusterVar ?? 'none was supplied'}); Step 1 detects the assignment level from the design profile. ` +
  `Validate that gvar is the treatment-TIMING variable: it must be constant within unit and NOT a 0/1 indicator. If the supplied gvar looks like a 0/1 treat dummy, flag it loudly in warnings and pick the real timing column if one exists.\n` +
  `3. Only if a real dataset resolved: mint a run directory under "${outputDirBase}/": choose a short slug from the dataset basename (e.g. ${outputDirBase}/<dataset-slug>), create it plus tables/ and figures/ subfolders with Bash (mkdir -p), and return its path as runDir.\n` +
  `Set datasetResolved=true only when a real user dataset was read. State your inferred mapping and the reasoning in mappingRationale so a wrong guess is catchable. Return JSON.`,
  { label: 'configure', phase: 'Configure', schema: CONFIG_SCHEMA },
)
if (config.datasetResolved === false) {
  log(`Configure could not resolve a real dataset — aborting: ${config.abortReason || 'no usable dataset; pass an explicit `data` path.'}`)
  return { aborted: true, stage: 'configure', reason: config.abortReason || 'No usable dataset resolved; pass an explicit `data` path.' }
}
const runDir = config.runDir
log(`Run directory: ${runDir}; mapping: id=${config.idVar}, time=${config.timeVar}, y=${config.outcomeVar}, gvar=${config.gvar}.`)

// A compact context string threaded into each step executor.
let cfgContext =
  `Config: ${brief(config)}\nRun directory: ${runDir} (write tables to ${runDir}/tables, figures to ${runDir}/figures).\nExecution path: ${execPath}.`

const steps = {}            // collected step results
let report = null
const reportVariants = {}   // audience -> {markdown, verdict}

// ---- 4. Step 1: Treatment structure -------------------------------------------------
const step1 = await runReviewedStep({
  title: 'Step 1 Structure',
  label: 'structure',
  guide: STEP_GUIDE.structure,
  runDir,
  execSchema: STRUCTURE_SCHEMA,
  criteria: {
    stat: 'are the six integrity checks (uniqueness, timing consistency, balance, sentinel values, already-treated, future-treatment) actually run? Are always-treated units dropped (never recoded as never-treated)? Is the route (CANONICAL/STAGGERED/ADVANCED/NO_TREATMENT/NO_COMPARISON) justified by the cohort structure, with CANONICAL only when never-treated or not-yet-treated comparison units exist? Is balance correctly determined (the did package drops units with missing periods unless allow_unbalanced_panel = TRUE)?',
    econ: 'does the treatment-timing structure match the institutional reality of this setting? Are the cohorts and rollout plausible? Are there obvious confounding adoption patterns worth flagging?',
    qa: 'the rollout/cohort plot renders and the cohort summary table has one row per cohort with sane counts',
  },
  execPrompt: (reviews) =>
    `${SHARED}\n\n${cfgContext}\n\nSTEP 1 — assess treatment structure. Follow ${STEP_GUIDE.structure}.\n` +
    `Run the panel integrity checks and design profiling on the dataset; classify the route (did_profile_design reports route NONE both when no unit is ever treated — return NO_TREATMENT — and when has_comparison_group is false — return NO_COMPARISON); determine if the panel is balanced; summarize cohorts; produce a rollout/cohort plot (save to ${runDir}/figures) and a cohort-summary CSV (save to ${runDir}/tables).\n` +
    `CLUSTER VARIABLE — decide it here and return it as clusterVar with clusterReason. ` +
    (userClusterVar
      ? `The user gave clusterVar = "${userClusterVar}": use it, set clusterReason = "user_given", and still report the design's assignment levels.\n`
      : `The user gave none. MCP: take the FIRST entry of did_profile_design's assignment_levels (finest grouping first: a column constant within unit, coarser than the unit, that nests treatment timing) and return all of them as assignmentLevels plus assignment_note as assignmentNote; clusterReason = "assignment_level". R fallback: apply the same rule yourself — a column that is constant within unit, has 2 <= groups <= units/2, has more groups than distinct treatment timings, has one treatment timing per group, and has no NAs; take the finest such column. If none is found, use the unit id ("${idVar ?? 'the id column'}") and set clusterReason = "unit_fallback". Say in the writeup that clustering by the unit would understate uncertainty if treatment was assigned at the coarser level.\n`) +
    (reviews ? `\nReviewers requested changes — address every open issue, regenerate affected artifacts, and mark them resolved:\n${issueBlock(reviews)}\n` : '') +
    `Return JSON including route, isBalanced, the artifact manifest, and a Markdown writeup.`,
})
if (!step1.result) {
  log('Step 1 (structure) produced no result — aborting.')
  return { aborted: true, stage: 'structure', runDir, reason: 'Step 1 (treatment structure) returned no result.' }
}
steps.structure = step1.result
const route = step1.result.route
log(`Step 1 route: ${route} (balanced=${step1.result.isBalanced}).`)

// Resolve the cluster variable: an explicit arg wins; else the assignment level Step 1 detected; else the unit id.
// The reason follows the variable actually used: a detected level that is the unit id itself is
// the unit fallback, whatever reason Step 1 gave.
const unitVar = config.idVar ?? idVar
const detectedCluster = typeof step1.result.clusterVar === 'string' && step1.result.clusterVar.trim() ? step1.result.clusterVar.trim() : null
const assignmentCluster = detectedCluster && detectedCluster !== unitVar ? detectedCluster : null
const clusterVar = userClusterVar ?? assignmentCluster ?? unitVar
const clusterReason = userClusterVar ? 'user_given' : assignmentCluster ? 'assignment_level' : 'unit_fallback'
const clusterReasonText = {
  user_given: `given by the user (clusterVar = "${clusterVar}")`,
  assignment_level: `the treatment-assignment level detected in the design profile (${step1.result.assignmentNote || `"${clusterVar}" is constant within unit and nests treatment timing`})`,
  unit_fallback: `the unit id ("${clusterVar}"): no assignment level coarser than the unit was found, so this may understate uncertainty if treatment was assigned at a coarser level`,
}[clusterReason]
const clusterInfo = { var: clusterVar, reason: clusterReason, explanation: clusterReasonText, assignmentLevels: step1.result.assignmentLevels ?? [] }
log(`Cluster variable: ${clusterVar} — ${clusterReasonText}.`)
cfgContext += `\nCluster variable (resolved in Step 1): "${clusterVar}" — ${clusterReasonText}. Use it for every estimator (MCP: cluster_var = "${clusterVar}"), and state it, with the reason, in your writeup.`

if (route === 'NO_TREATMENT') {
  log('No treatment variation detected — DiD is not applicable. Stopping after Step 1.')
  return { aborted: true, stage: 'structure', route, runDir, reason: 'No treatment variation in the panel — DiD is not applicable.' }
}
if (route === 'NO_COMPARISON') {
  log('Every unit is treated at the same date and none stays untreated — no valid comparison group. Stopping after Step 1.')
  return { aborted: true, stage: 'structure', route, runDir, reason: 'No valid comparison group: every unit is treated at the same date and no unit stays untreated, so DiD cannot identify the effect.' }
}
const advanced = route === 'ADVANCED'
if (advanced) {
  log('Route is ADVANCED (reversible/continuous/non-binary treatment) — out of scope for the 5-step pipeline. Will report and point to skill/references/did-advanced-methods.md.')
}
const proceed = route === 'CANONICAL' || route === 'STAGGERED'

// ---- 5. Step 2: TWFE diagnostics (STAGGERED only) -----------------------------------
if (proceed && route === 'STAGGERED') {
  const step2 = await runReviewedStep({
    title: 'Step 2 Diagnostics',
    label: 'diagnostics',
    guide: STEP_GUIDE.diagnostics,
    runDir,
    execSchema: TWFE_SCHEMA,
    criteria: {
      stat: 'are both the Goodman-Bacon decomposition and the TwoWayFEWeights weights computed? Does the forbidden share include both "Later vs Earlier Treated" and "Later vs Always Treated"? Is the severity band (MINIMAL/MILD/MODERATE/SEVERE) set from the forbidden share and the negative-weight measures (sum of negative weights, share of negative cells, sigma_fe/|beta|) as the step-2 guide defines, not from the negative-weight percentage alone (it cannot exceed 50%)?',
      econ: 'does the diagnosis lead to a sensible recommendation for this policy/setting, framed as which comparisons TWFE makes (not as a bias estimate or a test of the design, and with no claim that TWFE can be trusted)?',
      qa: 'the Bacon decomposition table parses with finite weights summing sensibly, and any decomposition plot renders',
    },
    execPrompt: (reviews) =>
      `${SHARED}\n\n${cfgContext}\n\nSTEP 2 — diagnose TWFE problems on the staggered design. Follow ${STEP_GUIDE.diagnostics}.\n` +
      `Run the Goodman-Bacon decomposition and TwoWayFEWeights; report the forbidden-comparison weight % (Later vs Earlier Treated + Later vs Always Treated), the negative-weight %, the sum of negative weights, the share of negative cells, and sigma_fe/|beta| when available; classify severity with the step-2 guide's thresholds and give a recommendation. FRAMING: these diagnostics describe which comparisons a two-way fixed-effects regression makes (forbidden comparisons, negative weights). They do not measure its bias and they do not test the design. Say so in the writeup and recommendation; never write that TWFE "can be trusted" or "is unbiased" because the severity is low — low severity only means TWFE makes few problematic comparisons. Save the decomposition table to ${runDir}/tables and any plot to ${runDir}/figures.\n` +
      (reviews ? `\nReviewers requested changes — address every open issue and regenerate affected artifacts:\n${issueBlock(reviews)}\n` : '') +
      `Return JSON with the artifact manifest and a Markdown writeup.`,
  })
  steps.diagnostics = step2.result
  log(`Step 2 severity: ${step2.result.severity} (forbidden ${step2.result.forbiddenWeightPct}%, negative ${step2.result.negWeightPct}%).`)
} else if (proceed) {
  log('Route is CANONICAL (single treatment date) — TWFE diagnostics not required; standard DiD/TWFE is acceptable. Skipping Step 2.')
}

// ---- 6. Step 3: Robust estimation ---------------------------------------------------
if (proceed) {
  phase('Step 3 Estimation')
  const selected = estimators
  log(`Running estimators in parallel: ${selected.join(', ')}.`)
  const estimateResults = (await parallel(
    selected.map((est) => () =>
      agent(
        `${SHARED}\n\n${cfgContext}\n\nSTEP 3 — estimate with the "${est}" estimator. Follow ${STEP_GUIDE.estimation} (use that estimator's recipe exactly).\n` +
        `Apply the correct never-treated recoding for THIS estimator (cs=0; sa/staggered=Inf; bjs=0 — didimputation does not need a balanced panel; did2s builds an explicit 0/1 treat from gvar) and drop always-treated units. Cluster at ${clusterVar} (${clusterReasonText}); MCP: pass cluster_var = "${clusterVar}" to did_estimate. Follow the estimator conventions in the hard rules (cs base_period = "universal"; did2s wrapped in setFixest_estimation(fixef.rm = "none"); a static overall ATT; covariates interacted with time where required; no covariates for staggered).\n` +
        `Produce: the overall ATT (with SE + 95% CI) and the event-study coefficients. Extract the {betahat, tVec, sigma} triple without the reference period (e = -1, or -1 - anticipation for cs). With the MCP path, did_extract_event_study returns it (cs uses the influence-function covariance; sa and did2s keep their full matched covariance). With the R path: for cs use V = crossprod(IF)/n^2 with IF = aggte(cs, type = "dynamic")$inf.function$dynamic.inf.func.e; when clustering above the unit, combine the IF rows within clusters as the installed did does: did >= 2.5.0 clusters with or without the bootstrap, so use V = crossprod(S)/n^2, S being the matrix of cluster sums; older did clusters only when bstrap = TRUE, so use V = crossprod(M)/G^2 there, M being the matrix of the G cluster means (with bstrap = FALSE it ignores clustervars, so keep the unit-level V); then drop the reference period (sigmaIsDiagonalFallback=false); for sa use HonestDiD:::sunab_beta_vcv() (sigmaIsDiagonalFallback=false); for did2s extract the full vcov(model), match rows and columns to event-study coefficient names, and sort/trim coefficients and both covariance axes together (sigmaIsDiagonalFallback=false); fail explicitly on missing/duplicate names or an invalid covariance; bjs and staggered have no full covariance, so build sigma = diag(se^2) after filtering finite positive SEs (sigmaIsDiagonalFallback=true). Also return: the estimand (the overall ATT is the average effect over treated unit-periods) and the comparison group; the cluster variable with n_clusters and n_treated_clusters (MCP: the estimate metadata's clusters; R: count them, and for the thin ones report treated_clusters_by_cohort); the event-time composition for thin event times, i.e. those resting on fewer than 10 treated clusters (MCP: event_composition: cohorts, n_treated_units, n_treated_clusters per event time); and the reliability notes verbatim (MCP: reliability_notes, which flag fewer than 10 treated clusters overall or at some event times and an estimator, e.g. staggered, that cannot cluster). Save the event-study coefficients CSV to ${runDir}/tables/event_study_${est}.csv and an event-study plot to ${runDir}/figures/event_study_${est}.png.\n` +
        `Return the exact call behind the overall ATT as callArguments (MCP: the did_estimate arguments as JSON, seed included; R: the call and its seed), so the robustness grid can rerun it.\n` +
        `Return JSON for this single estimator (set ran=false + error if it cannot run). Do NOT fabricate numbers.`,
        { label: `estimate:${est}`, phase: 'Step 3 Estimation', schema: ESTIMATE_SCHEMA },
      ),
    ),
  )).filter(Boolean)

  const step3 = await runReviewedStep({
    title: 'Step 3 Estimation',
    label: 'estimation',
    guide: STEP_GUIDE.estimation,
    runDir,
    execSchema: ESTIMATION_SUMMARY_SCHEMA,
    criteria: {
      stat: 'is each estimator\'s never-treated recoding correct, with always-treated units dropped? Are the overall ATTs comparable static aggregations (not unweighted averages of event-time effects)? Did did2s keep every cohort? Is the cluster variable the resolved one and are n_clusters / n_treated_clusters reported? Are the {betahat,tVec,sigma} triples valid (right length, finite, reference period excluded, sigmaIsDiagonalFallback set honestly)? Is the primary estimator cs (or sa if cs failed), not did2s/bjs/staggered whose pre-period coefficients are not comparable placebo estimates? Were always-treated units dropped, and for sa without never-treated units was the last-treated cohort used as the control with later periods dropped? Was the robustness grid run on the primary estimator\'s main specification (its callArguments: outcome, covariates, weights, cluster variable, comparison group, anticipation, estimation method, event window, bootstrap settings and seed), one change per row, with every row reported, including skipped and failed ones, and does row 1 equal the primary estimate (ATT and SE)?',
      econ: 'do the estimators broadly agree, and is the headline ATT economically plausible in sign and magnitude for this policy? Are disagreements between estimators explained rather than hidden, and is agreement described as robustness to comparison-group/imputation choices (shared data and parallel-trends assumption) rather than independent confirmation? Are the estimand, comparison group, cluster variable with cluster counts, thin event times and reliability notes reported? Is the robustness grid read as sensitivity (the range over rows that keep the main target, sign changes, rows whose CI includes zero when the main one\'s excludes it or the reverse, and what each changed) without taking a new headline from it? Are rows that change the target (a cohort left out, or lost to anticipation) compared with an estimate for the same cohorts rather than with the main estimate, rows not treated as separate tests, and estimator rows compared by their estimates more than by their intervals?',
      qa: 'each event_study_<est>.csv parses with finite coefficients/SEs and matches the returned triple, each event-study figure renders, and robustness_grid.csv parses with one row per grid row and matches robustnessGrid',
    },
    execPrompt: (reviews) =>
      `${SHARED}\n\n${cfgContext}\n\nSTEP 3 SYNTHESIS — you are the estimation lead. The per-estimator runs returned:\n${brief(estimateResults)}\n\n` +
      `Assemble the comparison: a Markdown table of estimator vs overall ATT/SE/CI (each a comparable static aggregation); compute the coefficient of variation across estimators that ran; set agree=true if cv<0.2 and signs match; choose the primary estimator for Steps 4-5: cs by default, sa if cs failed (both carry a full covariance and valid pre-period estimates). did2s pre-period coefficients come from units used in its first stage and staggered's assume random treatment timing, so neither is a comparable placebo test; use did2s, bjs or staggered only if cs and sa both failed, and say so. Carry forward the primary estimator's event-study triple. In the comparison table and writeup give, per estimator, the estimand (overall ATT = average effect over treated unit-periods), the comparison group, the cluster variable with n_clusters / n_treated_clusters, the event-time composition for thin event times and the reliability notes. AGREEMENT WORDING: estimators that agree share the same data and the same parallel-trends assumption, so agreement shows the answer does not hinge on the choice of comparison group or imputation; it is NOT independent confirmation of the assumption. Return clusterVar and clusterSummary. Save a comparison table CSV to ${runDir}/tables/estimator_comparison.csv.\n` +
      `ROBUSTNESS GRID — once the primary estimator is chosen, rerun its main specification with one choice changed per row. MCP: load the panel (did_load_panel) and call did_robustness with estimator = the primary and every argument in the primary estimate's callArguments (outcome, covariates, weights, control_group, anticipation, est_method, base_period, min_e/max_e, bstrap, cband, seed), cluster_var = "${clusterVar}" and vary = ["estimator", "control_group", "anticipation", "covariates", "est_method", "cluster", "drop_cohort"]; check that row 1 equals the primary estimate (ATT and SE; if it does not, find the setting that differs and rerun); read its summary and notes. R: follow the Robustness Grid section of ${STEP_GUIDE.estimation} (one call per changed argument with the same seed for every row; the other estimators' overall ATTs from the runs above; each treated cohort left out in turn). If ${runDir}/tables/robustness_grid.csv already exists and the primary estimator and its specification are unchanged, reuse it. Save every row, including skipped and failed ones with their reason, to ${runDir}/tables/robustness_grid.csv, and return the table as robustnessGrid and a few sentences as robustnessSummary (whether row 1 reproduced the primary estimate; the ATT range over rows that keep the main target; rows that change it; rows with the opposite sign; rows whose 95% CI includes zero when the main one's excludes it, or the reverse, and what each changed). The main estimate stays the primary estimator's: the grid shows how much it depends on each choice, and choosing a row after seeing the grid is specification searching. A row without a cohort estimates the remaining cohorts' ATT, and anticipation = 1 can leave out an early cohort (same_target = false): compare such a row with an estimate for the same cohorts, not with the main estimate. Rows share the data and are not separate tests: for a row whose CI changes, say whether the estimate moved toward zero or the interval widened. Estimator rows' standard errors come from each package's own variance estimator, so compare those rows by their estimates. A cluster row changes only the standard error (when the cluster column has no missing values); the unit-level row is not an alternative standard error to report.\n` +
      `If a reviewer flags a specific estimator as miscoded, RE-RUN that one estimator's recipe via Rscript, fix it, and update the synthesis (regenerate its CSV/figure too).\n` +
      (reviews ? `\nOpen review issues to resolve:\n${issueBlock(reviews)}\n` : '') +
      `Return JSON: include the full per-estimator estimates array, the comparison, the artifact manifest, and a Markdown writeup.`,
  })
  steps.estimation = step3.result
  log(`Step 3 primary: ${step3.result.primaryEstimator}; estimators agree=${step3.result.agree} (cv=${step3.result.cv}).`)

  // ---- 7. Step 4: Power analysis ----------------------------------------------------
  const step4 = await runReviewedStep({
    title: 'Step 4 Power',
    label: 'power',
    guide: STEP_GUIDE.power,
    runDir,
    execSchema: POWER_SCHEMA,
    criteria: {
      stat: 'is slope_for_power applied to the PRIMARY estimator\'s event-study triple at 50% and 80% power with referencePeriod set to the omitted reference period of the event study (-1, or -1 - anticipation) and passed explicitly (the hypothesized trend is slope x (t - referencePeriod))? Are implied_bias and bias_ratio taken from did_power_analysis (target defaulting to the Step 5 target), not recomputed by the agent, and is biasRatio the bias_ratio of the 50%-power slope? Is the diagonal-sigma caveat surfaced when the primary triple lacks a full VCOV? Is the non-significant-pretest-vs-underpowered distinction made?',
      econ: 'is the detectable slope stated in outcome units per period and the implied bias for the target interpreted in economically meaningful terms (could a plausible pre-trend masquerade as the effect)?',
      qa: 'the power/detectable-trend plot renders and any power table parses',
    },
    execPrompt: (reviews) =>
      `${SHARED}\n\n${cfgContext}\n\nSTEP 4 — pre-trends power analysis. Follow ${STEP_GUIDE.power}.\n` +
      `Read the primary estimator's event-study from ${runDir}/tables (primary = ${steps.estimation.primaryEstimator}) or reconstruct its {betahat,tVec,sigma} triple. Use pretrends::slope_for_power with referencePeriod = the event study's omitted reference period (-1 without anticipation; MCP: did_power_analysis with target_powers [0.5, 0.8], which reads it from the event-study handle) to get detectable linear-trend slopes at 50% and 80% power; report the joint pre-trends test p-value; classify power quality as a secondary label. BIAS: do not recompute a bias ratio. MCP: did_power_analysis returns target {target, target_label, l_vec, estimate}, notes (return every entry verbatim as targetNotes: they say when the target leaves out event times an event window cut, so it is not the overall ATT, or fell back to equal weights) and, per detectable_slopes entry, slope (outcome units per period), implied_bias (the bias that linear trend would cause in the target if it continued after treatment = slope x sum of l_e (e - ref)) and bias_ratio (|implied_bias| / |target estimate|); leave target unset so it defaults to overall_att, the same target as Step 5 (unless the user asked for another). Report the detectable slope in outcome units per period, the implied bias for the target, and the ratio; set biasRatio to the bias_ratio of the 50%-power slope (the verdict's "powered (bias ratio < 1)") and also return the 80% values. R fallback: the same definitions with l weights proportional to the treated units observed at each post event time e >= 0 (anticipation periods weight 0), normalised to sum to 1: implied_bias = slope x sum(l_e x (e - ref)), bias_ratio = |implied_bias| / |sum(l_e x beta_e)|. Surface the diagonal-sigma caveat if applicable (an approximation that ignores correlation between event-time estimates). Save a power plot to ${runDir}/figures and a power table to ${runDir}/tables.\n` +
      (reviews ? `\nOpen review issues to resolve:\n${issueBlock(reviews)}\n` : '') +
      `Return JSON with the artifact manifest and a Markdown writeup.`,
  })
  steps.power = step4.result
  log(`Step 4 power quality: ${step4.result.powerQuality} (bias ratio ${step4.result.biasRatio}).`)

  // ---- 8. Step 5: Sensitivity -------------------------------------------------------
  const step5 = await runReviewedStep({
    title: 'Step 5 Sensitivity',
    label: 'sensitivity',
    guide: STEP_GUIDE.sensitivity,
    runDir,
    execSchema: SENSITIVITY_SCHEMA,
    criteria: {
      stat: 'is HonestDiD relative-magnitudes run on the primary triple with the event window sliced to about [-5,5] (reference period t=-1 excluded), the target stated (default: the overall ATT, i.e. post-period effects weighted by the treated units observed at each event time via l_vec), and an Mbar grid from 0 to 2? Are target_label, target_estimate, target_se and every entry of notes reported, and, if the fixed-weight note fired, is the breakdown said to possibly overstate robustness? Is the breakdown correct — the largest Mbar whose robust CI excludes zero, 0 when the original CI already includes zero, and reported as "at least" when every tested value excludes zero? Is the diagonal-sigma caveat carried?',
      econ: 'is the breakdown M interpreted in plain terms — how large a violation of parallel trends would overturn the result, and is that plausible here — together with the thin-event-time and fixed-weight caveats?',
      qa: 'the HonestDiD sensitivity plot renders and the robust-CI table parses with one row per Mbar',
    },
    execPrompt: (reviews) =>
      `${SHARED}\n\n${cfgContext}\n\nSTEP 5 — HonestDiD sensitivity. Follow ${STEP_GUIDE.sensitivity}.\n` +
      `Read the primary estimator's event-study triple (primary = ${steps.estimation.primaryEstimator}). MCP: call did_honest_sensitivity with method "relative_magnitudes" and do NOT pass target unless the user asked for another: the default is overall_att (post-period effects weighted by the treated units observed at each event time, which equals the estimators' overall ATT; it falls back to post_average when the event study has no recorded composition). Its breakdown_M, breakdown_censored and significant_original fields follow the definitions below; return target_label as target, plus target_estimate, target_se (sqrt(l'Sigma l), weights held fixed) and EVERY entry of notes verbatim (event times in the target resting on fewer than 10 treated clusters; and, when the estimator's own overall-ATT SE exceeds 1.2 x target_se, a note that HonestDiD holds the weights fixed so the breakdown may overstate robustness; set fixedWeightNote accordingly). R: slice the window to about [-5,5], drop the reference period (t=-1), build l_vec from the treated-unit counts at each post event time e >= 0 (l_e = n_e / sum n_e, anticipation periods weight 0; HonestDiD's own default is only the first post-period effect), compute target_estimate = l'beta and target_se = sqrt(l'Sigma l), add the same two notes by hand when they apply, and pass l_vec to constructOriginalCS and createSensitivityResults_relativeMagnitudes over Mbarvec = c(0, 0.5, 1, 1.5, 2), refining between the last excluding and the first covering value if needed. The breakdown is the largest Mbar whose robust CI excludes zero; it is 0 when the original CI already includes zero (significantOriginal=false); when every tested value excludes zero, set breakdownCensored=true and report it as "at least". Report the target (label, estimate, SE), the robust CIs per Mbar, the breakdown and the notes; if the fixed-weight note fired, say the breakdown value may overstate robustness. Save the sensitivity plot to ${runDir}/figures and the robust-CI table to ${runDir}/tables.\n` +
      (reviews ? `\nOpen review issues to resolve:\n${issueBlock(reviews)}\n` : '') +
      `Return JSON with the artifact manifest and a Markdown writeup.`,
  })
  steps.sensitivity = step5.result
  log(`Step 5 breakdown Mbar: ${step5.result.breakdownCensored ? 'at least ' : ''}${step5.result.breakdownM} (target: ${step5.result.target}).`)

  // ---- 9. Artifact Audit ------------------------------------------------------------
  phase('Artifact Audit')
  const allArtifacts = Object.values(steps).flatMap((s) => (s && s.artifacts) || [])
  let audit = await agent(
    `${SHARED}\n\n${cfgContext}\n\nCONSOLIDATED ARTIFACT AUDIT — the report agent depends on these files. Using Bash/Read on ${runDir}, verify EVERY artifact across all steps:\n${brief(allArtifacts)}\n\n` +
    `Each file exists, is non-empty, and parses/renders; CSVs have expected headers and finite values; figures are valid non-empty images. CRITICALLY, check MUTUAL CONSISTENCY across steps and against the step results: the event-study CSV must match the event-study figure and the comparison table; the primary estimator's ATT must be identical wherever it appears; the power and sensitivity inputs must match the primary event study.\n` +
    `Return JSON: allConsistent, the issues list (blocking for any malformed/missing/inconsistent file), and an artifact-audit.md body. If one step is responsible for blocking issues, name it in offendingStep.`,
    { label: 'artifact-audit', phase: 'Artifact Audit', schema: AUDIT_SCHEMA },
  )
  // Bounded remediation: one targeted re-run of an offending step's executor, then re-audit.
  if (!audit.allConsistent && audit.offendingStep && (!budget.total || budget.remaining() > STEP_BUDGET_FLOOR)) {
    log(`Artifact audit found blocking issues in ${audit.offendingStep} — one remediation pass.`)
    await agent(
      `${SHARED}\n\n${cfgContext}\n\nThe artifact audit found these blocking issues attributed to the "${audit.offendingStep}" step:\n${issueBlock([audit])}\n\n` +
      `Re-run the relevant part of that step via Rscript and regenerate the offending file(s) under ${runDir} so they are correct and consistent with the step result. Return a short JSON note of what you fixed.`,
      { label: 'artifact-remediate', phase: 'Artifact Audit', schema: { type: 'object', required: ['fixed'], properties: { fixed: { type: 'string' } } } },
    )
    audit = await agent(
      `${SHARED}\n\n${cfgContext}\n\nRe-audit the run directory ${runDir} after remediation. Verify all artifacts now parse/render and are mutually consistent. Return JSON (allConsistent, residual issues, artifact-audit.md body).`,
      { label: 'artifact-audit (round 1)', phase: 'Artifact Audit', schema: AUDIT_SCHEMA },
    )
  }
  steps._audit = audit
  log(`Artifact audit: ${audit.allConsistent ? 'all consistent' : `${openIssues([audit]).length} open issue(s) flagged for the report`}.`)
}

// ---- 10/11. Report + Report Review (per audience) -----------------------------------
const analysisContext =
  `${cfgContext}\n\nStep results (summaries; full artifacts are under ${runDir}):\n` +
  `- package environment: ${pkgSummary ? brief({ environmentChanges: pkgSummary.environmentChanges, upstreamChecked: false, checks: pkgChecks }) : 'inspection skipped'}\n` +
  `- structure: ${brief({ route, isBalanced: steps.structure?.isBalanced, cohorts: steps.structure?.cohorts, summary: steps.structure?.summary })}\n` +
  `- cluster variable: ${clusterVar} — ${clusterReasonText}\n` +
  (steps.diagnostics ? `- diagnostics: ${brief({ severity: steps.diagnostics.severity, forbiddenWeightPct: steps.diagnostics.forbiddenWeightPct, negWeightPct: steps.diagnostics.negWeightPct, negWeightSum: steps.diagnostics.negWeightSum, negCellSharePct: steps.diagnostics.negCellSharePct, sensitivityRatio: steps.diagnostics.sensitivityRatio })}\n` : '- diagnostics: (skipped — canonical or advanced)\n') +
  (steps.estimation ? `- estimation: ${brief({ primary: steps.estimation.primaryEstimator, agree: steps.estimation.agree, cv: steps.estimation.cv, clusterSummary: steps.estimation.clusterSummary, table: steps.estimation.comparisonTable, robustnessSummary: steps.estimation.robustnessSummary, robustnessGrid: steps.estimation.robustnessGrid, estimates: (steps.estimation.estimates ?? []).map((e) => ({ estimator: e.estimator, ran: e.ran, estimand: e.estimand, comparisonGroup: e.comparisonGroup, clusters: e.clusters, eventComposition: e.eventComposition, reliabilityNotes: e.reliabilityNotes })) })}\n` : '') +
  (steps.power ? `- power: ${brief(steps.power)}\n` : '') +
  (steps.sensitivity ? `- sensitivity: ${brief(steps.sensitivity)}\n` : '') +
  (steps._audit ? `- artifact audit: ${steps._audit.allConsistent ? 'all consistent' : 'issues flagged: ' + issueBlock([steps._audit])}\n` : '') +
  (advanced ? `\nNOTE: route is ADVANCED — the 5-step pipeline does not apply; the report must say so and point to ${SKILL}/references/did-advanced-methods.md.\n` : '') +
  (route === 'NO_TREATMENT' ? `\nNOTE: no treatment variation — DiD is not applicable; the report must say so.\n` : '')

if (!proceed) {
  // ADVANCED route (NO_TREATMENT already returned). No ATT/power/sensitivity exists, so write a
  // routing report instead of forcing the evidence verdict, and skip the review loop.
  phase('Report')
  const aud0 = audienceList[0]
  log('Route is ADVANCED — writing a routing report (the 5-step verdict does not apply).')
  const note = await agent(
    `${SHARED}\n\n${analysisContext}\n\nThe treatment design is ADVANCED (reversible / continuous / non-binary), so the standard 5-step staggered DiD pipeline does NOT apply and no ATT / power / sensitivity was computed. Write a concise report for a ${aud0.toUpperCase()} audience that summarizes the Step-1 treatment-structure findings (route, cohorts, balance), explains why the heterogeneity-robust staggered estimators are not valid for this design, and points the reader to ${SKILL}/references/did-advanced-methods.md for the appropriate methods (DIDmultiplegtDYN, fect, contdid, DIDHAD, triplediff, synthdid). Do NOT fabricate an effect or an evidence verdict. Return JSON with markdown, verdict="INCONCLUSIVE" and conditionalStatements=[].`,
    { label: 'report:routing', phase: 'Report', schema: REPORT_SCHEMA },
  )
  reportVariants[aud0] = { markdown: note.markdown, verdict: note.verdict || 'INCONCLUSIVE', conditionalStatements: note.conditionalStatements ?? [], reviewRounds: 0 }
  report = reportVariants[aud0]
} else {
for (const audience of audienceList) {
  phase('Report')
  const variantSuffix = audienceList.length > 1 ? `-${audience}` : ''
  log(`Drafting report for audience: ${audience}.`)
  let draft = await agent(
    `${SHARED}\n\n${analysisContext}\n\nWrite the overall DiD analysis report for a ${audience.toUpperCase()} audience.\n` +
    `Audience profile: ${AUDIENCE_PROFILE[audience]}\n` +
    `Structure: Data & design (state the cluster variable "${clusterVar}" and why: ${clusterReasonText}) → package status (1-2 lines from the local environment report) → TWFE diagnostics (describe which comparisons a two-way fixed-effects regression makes; they do not measure its bias or test the design; never say TWFE can be trusted) → estimation & comparison (per estimator: estimand = average effect over treated unit-periods, comparison group, cluster variable with n_clusters / n_treated_clusters, event-time composition for thin event times, reliability notes; estimators that agree share the data and the parallel-trends assumption, so agreement shows the answer does not hinge on comparison-group or imputation choices, it is NOT independent confirmation) → robustness grid (the full Step 3 grid and its summary: the ATT range over rows that keep the main target, any row with the opposite sign or whose 95% CI includes zero when the main one's excludes it (or the reverse), and what that row changed; a row that changes the target (a cohort left out, or lost to anticipation) is compared with an estimate for the same cohorts; the main estimate stays the primary estimator's, never a grid row) → pre-trends & power (detectable slope in outcome units per period, implied bias for the target, bias ratio; a passed pre-test does not validate identification) → sensitivity (target label, target estimate and SE, breakdown, every note; if the fixed-weight note fired, say the breakdown value may overstate robustness) → VERDICT & caveats. Reference the figures/tables in ${runDir} by path. Use ONLY numbers present in the step results/artifacts — never invent.\n` +
    `Compute the evidence VERDICT as final_evidence_assessment in ${STEP_GUIDE.sensitivity} does, from six booleans: attSig (the 95% CI of the primary ATT excludes zero), powered (bias ratio < 1), pretestPass (pre-trends p > 0.05; an unavailable pre-test counts as passing), robust (breakdownM >= 1, where breakdownM is the largest Mbar whose robust CI excludes zero; a censored breakdown of at least 1 counts), estimatorsAgree (cv < 0.2) and equivalent (the 95% CI lies within ±nullMargin). Also return conditionalStatements: a short array of strings that state the verdict as conditions — (1) the estimate and its precision (ATT, SE, 95% CI, clustered at "${clusterVar}"); (2) the null margin when relevant (e.g. the CI lies within or reaches beyond ±nullMargin); (3) the sensitivity result, in the form "if post-treatment changes in the violation stay below Mbar = X times the largest pre-treatment change, the 95% interval for the overall ATT excludes zero" (or the matching statement for a censored or zero breakdown); (4) the open assumptions: parallel trends, no anticipation, and the clustering level. The report must say that a passed pre-test does not validate identification. A significant ATT is FRAGILE if the pre-test fails or it is not robust, otherwise SUGGESTIVE if underpowered, otherwise MIXED if the estimators disagree, otherwise STRONG EVIDENCE. ${nullMarginRule} Return JSON.`,
    { label: `report${variantSuffix}`, phase: 'Report', schema: REPORT_SCHEMA },
  )

  phase('Report Review')
  const reviewReportFull = (d) =>
    parallel([
      () => agent(
        `${SHARED}\n\n${analysisContext}\n\nYou are the CORRECTNESS reviewer for this report draft (independent of the writer). Verify that EVERY quantitative claim matches the step results/artifacts (spot-check files in ${runDir} with Read), that nothing is overstated, that the diagonal-sigma and power caveats are present, that the verdict follows from its booleans as final_evidence_assessment maps them, that the conditionalStatements match the numbers, that TWFE diagnostics are not presented as a bias measure, that agreement is not presented as independent confirmation, that the robustness grid is reported in full with no grid row presented as the main estimate, and that a passed pre-test is not presented as validating identification. ${nullMarginRule}\n\nDraft:\n${d.markdown}\n\nRaise blocking/major issues for any unsupported claim or wrong verdict. Return JSON.`,
        { label: `report-review:correctness${variantSuffix}`, phase: 'Report Review', schema: REVIEW_SCHEMA },
      ),
      () => agent(
        `${SHARED}\n\nYou are the AUDIENCE-FIT reviewer for a ${audience.toUpperCase()} audience. Profile: ${AUDIENCE_PROFILE[audience]}\n\nJudge whether the report reads well for this audience: right tone and jargon level, well-structured, the headline is clear, and technical depth is appropriate (not too much, not too little).\n\nDraft:\n${d.markdown}\n\nRaise blocking/major issues where it misfits the audience or reads poorly. Return JSON.`,
        { label: `report-review:audience${variantSuffix}`, phase: 'Report Review', schema: REVIEW_SCHEMA },
      ),
    ])
  // Lite mode: one reviewer checks correctness and audience fit together.
  const reviewReportLite = (d) =>
    parallel([
      () => agent(
        `${SHARED}\n\n${analysisContext}\n\nYou are the single REVIEWER for this report draft (lite review mode; independent of the writer). Check (1) correctness: EVERY quantitative claim matches the step results/artifacts (spot-check files in ${runDir} with Read), nothing is overstated, the diagonal-sigma and power caveats are present, the verdict follows from its booleans as final_evidence_assessment maps them (${nullMarginRule}), the conditionalStatements match the numbers, and the report does not present TWFE diagnostics as a bias measure, estimator agreement as independent confirmation, a robustness-grid row as the main estimate (the grid must be reported in full), or a passed pre-test as validating identification; (2) audience fit for a ${audience.toUpperCase()} audience — profile: ${AUDIENCE_PROFILE[audience]} — right tone and jargon level, a clear headline, appropriate technical depth.\n\nDraft:\n${d.markdown}\n\nRaise blocking/major issues for any unsupported claim, wrong verdict, or serious misfit with the audience. Return JSON.`,
        { label: `report-review:combined${variantSuffix}`, phase: 'Report Review', schema: REVIEW_SCHEMA },
      ),
    ])
  const reviewReport = reviewMode === 'lite' ? reviewReportLite : reviewReportFull

  let reviews = await reviewReport(draft)
  let rRound = 0
  while (openIssues(reviews).length) {
    if (rRound >= maxReportReviewRounds) { log(`Report (${audience}): reached max ${maxReportReviewRounds} review round(s) with open issues — proceeding.`); break }
    if (budget.total && budget.remaining() < REPORT_BUDGET_FLOOR) { log(`Report (${audience}): token budget low — stopping report review.`); break }
    rRound++
    log(`Report (${audience}): revising to address ${openIssues(reviews).length} open issue(s) (round ${rRound}).`)
    draft = await agent(
      `${SHARED}\n\n${analysisContext}\n\nRevise the ${audience.toUpperCase()}-audience report to address the reviewers' open issues. Do NOT fabricate claims/numbers; concede anything unsupported as an honest limitation. Keep the verdict consistent with its booleans as final_evidence_assessment maps them, and return conditionalStatements again (updated if the verdict or numbers changed). ${nullMarginRule}\n\nCurrent draft:\n${draft.markdown}\n\nOpen issues:\n${issueBlock(reviews)}\n\nReturn JSON.`,
      { label: lbl(`report${variantSuffix}`, rRound), phase: 'Report Review', schema: REPORT_SCHEMA },
    )
    reviews = await reviewReport(draft)
  }
  reportVariants[audience] = { markdown: draft.markdown, verdict: draft.verdict, conditionalStatements: draft.conditionalStatements ?? [], reviewRounds: rRound }
  if (!report) report = reportVariants[audience]
}
}

// ---- 12. Replay (MCP path only) -----------------------------------------------------
// The R recipes on the fallback path already are the replay, so nothing is exported there.
let replay = null
if (execPath === 'mcp' && proceed) {
  phase('Replay')
  const exported = await agent(
    `${SHARED}\n\nExport the agent-free replay of this analysis. Call the did_export_replay MCP tool with dir = the ABSOLUTE path of "${runDir}/replay" (resolve the run directory to an absolute path first), include_data = ${replayIncludeData}, overwrite = false (use true only if that folder already holds a replay.json from an earlier export). ` +
    `The tool exports the successful R calls recorded by the did-mcp server session this agent talks to. Whether that session also holds the calls made by the earlier step agents is not guaranteed. ` +
    `If the export fails because nothing replayable was recorded, or the recorded steps lack the primary estimate, rerun the primary chain with the MCP tools and the resolved settings — did_load_panel on the dataset, did_estimate for the primary estimator (${steps.estimation?.primaryEstimator ?? 'cs'}) with cluster_var = "${clusterVar}" and the same options and seed, did_extract_event_study, did_power_analysis, did_honest_sensitivity — then export again (overwrite = true only over a folder holding this run's replay.json). ` +
    `Report the folder (dir) and the number of steps the export returned. Then find the primary estimate in the export: in its calls.json, the last did_estimate step with estimator "${steps.estimation?.primaryEstimator ?? 'cs'}" (or a did_compare_estimators step that includes it); read overall.att and overall.se from that step's file in expected/ (a compare step keeps them under envelopes.<estimator>.overall) and return them as primaryAtt and primarySe, copied at full precision (do not round). These files hold results, not data. Do not run the replay, and do not print or read any data rows. If it still fails, set exported=false and put the message in error; do not retry with other paths. Return JSON.`,
    { label: 'replay-export', phase: 'Replay', schema: REPLAY_SCHEMA },
  )
  // An export counts only with a folder and a positive step count, whatever the flag says.
  const replayDir = typeof exported.dir === 'string' && exported.dir.trim() ? exported.dir.trim() : null
  const replaySteps = Number.isInteger(exported.steps) && exported.steps > 0 ? exported.steps : null
  const isExported = exported.exported === true && !exported.error && replayDir !== null && replaySteps !== null
  const primaryName = steps.estimation?.primaryEstimator ?? null
  const reportedPrimary = (steps.estimation?.estimates ?? []).find((e) => e && e.ran && e.estimator === primaryName) ?? null
  const primary = {
    estimator: primaryName,
    replayedAtt: finiteOrNull(exported.primaryAtt),
    replayedSe: finiteOrNull(exported.primarySe),
    reportedAtt: finiteOrNull(reportedPrimary?.overallATT),
    reportedSe: finiteOrNull(reportedPrimary?.se),
  }
  const seComparable = primary.replayedSe !== null && primary.reportedSe !== null
  const matchesReport = isExported && primary.replayedAtt !== null && primary.reportedAtt !== null
    ? closeTo(primary.replayedAtt, primary.reportedAtt) && (!seComparable || closeTo(primary.replayedSe, primary.reportedSe))
    : null
  replay = {
    exported: isExported,
    dir: replayDir,
    steps: replaySteps,
    includeData: replayIncludeData,
    error: isExported ? null : (exported.error ?? 'the export returned no folder or step count'),
    primary: { ...primary, matchesReport },
  }
  log(replay.exported ? `Replay exported to ${replay.dir} (${replay.steps} steps; data ${replayIncludeData ? 'included' : 'not included'}).` : `Replay export failed: ${replay.error}`)
  if (matchesReport === false) {
    log(`Replay check: the exported ${primaryName} estimate (ATT ${primary.replayedAtt}, SE ${primary.replayedSe}) differs from the one the report uses (ATT ${primary.reportedAtt}, SE ${primary.reportedSe}), so the replay may not reproduce the reported analysis.`)
  } else if (isExported && matchesReport === null) {
    log('Replay check: the primary estimate could not be compared with the report (a value is missing).')
  }
} else {
  log(`Replay export skipped (${execPath === 'mcp' ? 'no analysis ran' : 'R-fallback path: the R recipes are the replay'}).`)
}

// ---- 13. Compile --------------------------------------------------------------------
phase('Compile')
const stepMd = (n, title, s) => (s ? [`${n}_${title}.md`, `# ${title}\n\n${s.markdown ?? s.summary ?? ''}`] : null)
const reviewSetup = reviewMode === 'lite'
  ? 'Review mode: lite. Each analysis step that ran was gated by one combined reviewer (statistical · economic · artifact-QA), and the report by one combined correctness + audience-fit reviewer'
  : 'Review mode: full. Each analysis step that ran was gated by three independent reviewers (statistical · economic · artifact-QA), and the report by correctness + audience-fit reviewers'
const reviewLog =
  `# Review log\n\n` +
  `${reviewSetup}, looping until no blocking/major issue remained or the round limit (steps ${maxStepReviewRounds}, report ${maxReportReviewRounds}) was reached. Steps executed: ${Object.keys(steps).filter((k) => !k.startsWith('_')).join(', ') || '(none)'}.\n\n` +
  Object.entries(steps)
    .filter(([k]) => !k.startsWith('_'))
    .map(([k, s]) => `## ${k}\n\n${s?.summary ?? ''}`)
    .join('\n\n') +
  `\n\n## Report review rounds\n\n` +
  Object.entries(reportVariants).map(([aud, v]) => `- ${aud}: ${v.reviewRounds} revision round(s) → ${v.verdict}`).join('\n')

const implementation = {
  runDir,
  executionPath: execPath,
  config,
  route,
  nullMargin,
  cluster: clusterInfo,
  replay,
  packageScan: pkgSummary ? { environmentChanges: pkgSummary.environmentChanges, upstreamChecked: false, checks: pkgChecks } : null,
  structure: steps.structure ?? null,
  diagnostics: steps.diagnostics ?? null,
  estimation: steps.estimation ?? null,
  power: steps.power ?? null,
  sensitivity: steps.sensitivity ?? null,
  artifactAudit: steps._audit ?? null,
  reports: Object.fromEntries(Object.entries(reportVariants).map(([aud, v]) => [aud, { verdict: v.verdict, conditionalStatements: v.conditionalStatements ?? [] }])),
}

const fileList = [
  pkgSummary && ['packages-report.md', pkgSummary.markdown],
  ['config.md', `# Configuration\n\n${config.mappingRationale}\n\n\`\`\`json\n${brief(config)}\n\`\`\``],
  stepMd('01', 'Structure', steps.structure),
  stepMd('02', 'Diagnostics', steps.diagnostics),
  stepMd('03', 'Estimation', steps.estimation),
  stepMd('04', 'Power', steps.power),
  stepMd('05', 'Sensitivity', steps.sensitivity),
  steps._audit && ['artifact-audit.md', steps._audit.markdown],
  ['implementation.json', JSON.stringify(implementation, null, 2)],
  ['review-log.md', reviewLog],
  ...Object.entries(reportVariants).map(([aud, v]) => [
    audienceList.length > 1 ? `report-${aud}.md` : 'report.md',
    `# DiD Analysis Report${audienceList.length > 1 ? ` (${aud})` : ''}\n\n_Evidence verdict: **${v.verdict}**_\n\n` +
      ((v.conditionalStatements ?? []).length ? `The verdict holds under these conditions:\n\n${v.conditionalStatements.map((c) => `- ${c}`).join('\n')}\n\n` : '') +
      `${v.markdown}`,
  ]),
].filter(Boolean)

// Headline ATT: prefer the primary estimator, but only if it ran with a finite ATT; else the first
// estimator that did (a named-but-failed primary must not null out a real result).
const estList = steps.estimation?.estimates ?? []
const hasAtt = (e) => e && e.ran && typeof e.overallATT === 'number'
const headlineATT = (estList.find((e) => e.estimator === steps.estimation?.primaryEstimator && hasAtt(e)) ?? estList.find(hasAtt))?.overallATT ?? null

// Batch the files so a handful of write-agents (not one per file) copy them in parallel.
const writeBatches = Array.from(
  { length: Math.ceil(fileList.length / FILES_PER_WRITER) },
  (_, i) => fileList.slice(i * FILES_PER_WRITER, (i + 1) * FILES_PER_WRITER),
)
const fileBlock = ([fname, body]) =>
  `FILE: ${runDir}/${fname}\n<<<FILE_CONTENT_START>>>\n${body}\n<<<FILE_CONTENT_END>>>`
log(`Writing ${fileList.length} files to ${runDir}/ with ${writeBatches.length} write-agent(s).`)
await parallel(
  writeBatches.map((batch, i) => () =>
    agent(
      `Use the Write tool to create each of the ${batch.length} file(s) below at exactly the path given after "FILE:". ` +
      `Create parent directories if needed. Write each file with EXACTLY the content between its <<<FILE_CONTENT_START>>> and <<<FILE_CONTENT_END>>> markers (do not edit, summarize, or reformat it; the markers themselves are not part of the file).\n\n` +
      `${batch.map(fileBlock).join('\n\n')}\n\n` +
      `Return the literal string "ok" when every file is written.`,
      { label: `write:batch-${i + 1}`, phase: 'Compile' },
    ),
  ),
)

return {
  runDir,
  executionPath: execPath,
  route,
  primaryEstimator: steps.estimation?.primaryEstimator ?? null,
  estimatorsAgree: steps.estimation?.agree ?? null,
  overallATT: headlineATT,
  twfeSeverity: steps.diagnostics?.severity ?? (route === 'CANONICAL' ? 'N/A (canonical)' : route === 'ADVANCED' ? 'N/A (advanced)' : null),
  powerQuality: steps.power?.powerQuality ?? null,
  breakdownM: steps.sensitivity?.breakdownM ?? null,
  breakdownCensored: steps.sensitivity?.breakdownCensored ?? null,
  nullMargin,
  clusterVar,
  clusterReason,
  replay,
  reviewMode,
  verdicts: Object.fromEntries(Object.entries(reportVariants).map(([aud, v]) => [aud, v.verdict])),
  audiences: audienceList,
  packageScan: pkgSummary ? { environmentChanges: pkgSummary.environmentChanges, upstreamChecked: false } : 'skipped',
  artifactAuditConsistent: steps._audit?.allConsistent ?? null,
  files: fileList.map(([f]) => `${runDir}/${f}`),
}
