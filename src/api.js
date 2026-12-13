import { assessmentMarkdown, assessmentViewData, judgePlanViewData } from './decision-assessment.js';
import { researchMarkdown, safeReportMarkdown } from './research-report.js';

export async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
  return data;
}

export const encode = (value) => encodeURIComponent(value);

export const AGENT_META = [
  { key: 'strategist', name: 'Strategist', tag: 'STRATEGY DESIGN', mark: 'S', tone: 'green' },
  { key: 'analyst', name: 'Analyst', tag: 'OPTION ANALYSIS', mark: 'A', tone: 'blue' },
  { key: 'devilsAdvocate', name: "Devil's Advocate", tag: 'STRESS TEST', mark: 'D', tone: 'violet' },
  { key: 'simulator', name: 'Simulator', tag: 'SCENARIO LAB', mark: '↗', tone: 'blue' },
  { key: 'judge', name: 'Orchestrator', tag: 'FINAL SYNTHESIS', mark: '◎', tone: 'violet' },
];

export const PIPELINE = [
  ['strategist', 'Strategist builds options'], ['analyst', 'Analyst compares options'],
  ['devilsAdvocate', "Devil's Advocate stress-tests options"], ['revision', 'Strategist revises the recommendation'],
  ['simulator', 'Simulator explores three futures'], ['judge', 'Orchestrator synthesizes the report'],
];

export function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

export function executionStageStatus(stage, analysisStatus) {
  if (stage?.status === 'thinking' && ['failed', 'cancelled', 'interrupted'].includes(analysisStatus)) return analysisStatus;
  return stage?.status ?? 'waiting';
}

export function executionStageLabel(stage, analysisStatus) {
  if (stage?.status === 'completed' && stage.output?.scenarios?.some((scenario) =>
    scenario.evidenceStatus === 'unavailable' || scenario.strategyOutcomes?.some((row) => row.evidenceGaps?.length || row.evidenceStatus === 'unavailable'))) {
    return 'Completed with partial scenario evidence';
  }
  switch (executionStageStatus(stage, analysisStatus)) {
    case 'completed': return stage.completedAt ? formatDate(stage.completedAt) : 'Completed';
    case 'thinking': return 'Currently running';
    case 'failed': return 'Failed';
    case 'cancelled': return 'Cancelled';
    case 'interrupted': return 'Interrupted';
    default: return 'Awaiting previous stage';
  }
}

export function confidencePercent(record, score) {
  return record?.integrityVersion >= 3 ? Number((score * 100).toFixed(1)) : score;
}

export function strategyName(record, id) {
  if (!id && record?.assessment?.recommendation?.status === 'insufficient') return 'No strategy selected';
  const strategy = record?.report?.revisedStrategies?.find((item) => item.id === id) ??
    record?.report?.originalStrategies?.find((item) => item.id === id) ??
    record?.stages?.revision?.output?.strategies?.find((item) => item.id === id) ??
    record?.stages?.strategist?.output?.strategies?.find((item) => item.id === id);
  return strategy?.title ?? id ?? 'Unspecified';
}

export function scenarioEvidence(record, outcome) {
  return [
    ...(outcome?.evidenceGaps ?? []).map((field) => 'Evidence gap · ' + field),
    ...(outcome?.risks ?? []).map((text) => `Risk · ${text}`),
    ...(outcome?.sharedActivities ?? []).map((item) => `Shared activity with ${strategyName(record, item.strategyId)} · ${item.activity}. ${item.relationship}`),
    ...(outcome?.unchangedProjections ?? []).map((item) => `Unchanged ${item.metric.replaceAll('_', ' ')}${item.month ? ` at month ${item.month}` : ''} · ${item.explanation}`),
  ];
}

export function scenarioText(item) {
  if (!item?.outcome && item?.evidenceGaps) return item.evidenceGaps.includes('repeated-outcome')
    ? 'No distinct outcome established for this scenario.' : 'Outcome unavailable after validation.';
  return item?.evidenceStatus === 'unavailable' ? 'Evidence unavailable after validation.' : item?.outcome;
}

export function analysisViewData(record) {
  const report = record?.report ?? {};
  const originalStrategies = report.originalStrategies ?? record?.stages?.strategist?.output?.strategies ?? [];
  const revisedStrategies = report.revisedStrategies ?? record?.stages?.revision?.output?.strategies ?? originalStrategies;
  const simulation = report.scenarioAnalysis ?? record?.stages?.simulator?.output ?? { scenarios: [] };
  const evaluations = record?.stages?.analyst?.output?.evaluations ?? [];
  const comparativeScores = report.comparativeScores ?? evaluations.map((item) => ({ strategyId: item.strategyId, score: item.score }));
  const judge = record?.report ?? record?.stages?.judge?.output;
  const assessment = assessmentViewData(record?.assessment, (id) => strategyName(record, id));
  const judgePlan = judgePlanViewData(judge, simulation);
  // Only the final Judge explains the recommendation. Strategy drafts remain in lineage.
  const recommendation = {
    heading: assessment?.readiness ?? 'Recommendation',
    title: strategyName(record, judge?.recommendedStrategyId),
    text: judge?.recommendation,
    rationaleHeading: record?.assessment?.recommendation?.status === 'insufficient' ? 'Why selection was deferred' : 'Why this fits',
    reasons: judge?.reasons ?? [],
    checks: judgePlan.requirementSummary,
  };
  return {
    originalStrategies, revisedStrategies, comparativeScores,
    assessment, recommendation, judgePlan,
    strategyTracking: report.strategyTracking ?? record?.strategyTracking ?? null,
    challengeResolutions: report.challengeResolutions ?? record?.stages?.revision?.output?.challengeResolutions ?? [],
    agentDisagreements: report.agentDisagreements ?? record?.stages?.judge?.output?.agentDisagreements ?? [],
    analystScoreReview: report.analystScoreReview ?? record?.stages?.judge?.output?.analystScoreReview ?? null,
    simulation,
    scenarios: simulation.scenarios ?? [],
    viableStrategyIds: simulation.viableStrategyIds ?? (simulation.strongestOption ? [simulation.strongestOption] : []),
    excludedStrategies: simulation.excludedStrategies ?? [],
  };
}

export function reportMarkdown(record) {
  const report = record.report;
  if (!report) return '';
  const analysis = analysisViewData(record);
  const facts = record.stages?.revision?.output?.knownFacts ?? record.stages?.strategist?.output?.knownFacts ?? [];
  const { recommendation } = analysis;
  const confidenceLabel = analysis.assessment ? 'Subjective Judge evidence rating' : 'Confidence';
  const rating = report.confidence.level === 'unavailable' ? 'withheld'
    : `${report.confidence.level} (${confidencePercent(record, report.confidence.score)}/100)`;
  const bullets = (items) => items?.length ? items.map((item) => `- ${item}`).join('\n') : '- None supplied.';
  const strategyRows = (items) => items.map((item) => `- **${item.id}: ${item.title}** — ${item.description}${item.rationale ? ' — Agent rationale: ' + item.rationale : ''}`).join('\n') || '- None recorded.';
  const scoreRows = analysis.comparativeScores.map((item) => `- **Rank ${item.rank ?? '—'} · ${strategyName(record, item.strategyId)} (${item.strategyId}):** ${item.score}/100`).join('\n') || '- No comparative scores recorded.';
  const scenarioSections = analysis.scenarios.map((scenario) => {
    const outcomes = scenario.strategyOutcomes?.length
      ? scenario.strategyOutcomes.map((outcome) => outcome.evidenceStatus === 'unavailable'
        ? `- **${strategyName(record, outcome.strategyId)} (${outcome.strategyId}):** Evidence unavailable after validation.`
        : [
        `- **${strategyName(record, outcome.strategyId)} (${outcome.strategyId}):** ${scenarioText(outcome)}`,
        `  - Assumptions: ${outcome.assumptions.join('; ')}`,
        `  - Consequences: ${outcome.consequences.join('; ')}`,
        `  - Early warnings: ${outcome.earlyWarnings.join('; ')}`,
        ...scenarioEvidence(record, outcome).map((line) => `  - ${line}`),
      ].join('\n')).join('\n')
      : `- ${scenario.outcome}\n- Assumptions: ${scenario.assumptions.join('; ')}\n- Consequences: ${scenario.consequences.join('; ')}\n- Early warnings: ${scenario.earlyWarnings.join('; ')}`;
    const overview = scenario.evidenceStatus === 'unavailable' ? 'Scenario overview unavailable after validation.\n\n' : '';
    return `### ${scenario.type[0].toUpperCase()}${scenario.type.slice(1)}\n\n${overview}${outcomes}`;
  }).join('\n\n');
  const override = analysis.analystScoreReview?.overrideReason;
  const overrideLine = override ? `\n\nOverride reason: ${override}` : '';
  const plan = analysis.judgePlan;
  const actions = plan.actions.map((item) => `- **${item.scheduleLabel}:** ${item.action}${item.target ? `\n  - ${item.target.text}` : ''}`);
  const unlinkedTargets = plan.targets.filter((row) => !plan.actions.some((item) => item.target?.id === row.id));
  const targets = unlinkedTargets.length ? `\n\n### Other requirement checks\n\n${bullets(unlinkedTargets.map((row) => row.text))}` : '';
  const earlyWarnings = plan.earlyWarnings.length ? `\n\n### Model early warnings for the realistic scenario\n\n${bullets(plan.earlyWarnings)}` : '';
  return safeReportMarkdown(`# ${record.title}\n\n**Decision:** ${record.question}\n\n## User-provided context\n\n${record.context || 'No additional context supplied.'}\n\n**Objectives:** ${record.objectives || 'Not specified.'}\n\n**Constraints:**\n${bullets(record.constraints)}\n\n**Options already considered:**\n${bullets(record.alternatives)}\n\n## ${record.assessment?.scenarioGaps?.length ? 'Partial scenario evidence · ForkCast summary' : 'Executive summary'}\n\n${report.executiveSummary}\n\n## ${recommendation.heading}\n\n**${recommendation.title}** — ${recommendation.text}\n\n## ${recommendation.rationaleHeading}\n\n${bullets(recommendation.reasons)}\n\n${recommendation.checks ? recommendation.checks + '\n\n' : ''}\n\n${assessmentMarkdown(analysis.assessment) || "Decision integrity checks were unrecorded for this run.\n\n"}## ${confidenceLabel}: ${rating}\n\n${report.confidence.rationale}\n\n## Original strategies · Unverified historical agent evidence\n\n${strategyRows(analysis.originalStrategies)}\n\n## Revised strategies · Unverified historical agent evidence\n\n${strategyRows(analysis.revisedStrategies)}\n\n## Comparative Analyst scores\n\n${scoreRows}\n\n## Analyst score review\n\nTop-scoring IDs: ${analysis.analystScoreReview?.topScoringStrategyIds?.join(', ') || 'Not recorded.'}${overrideLine}\n\n## Agent disagreements\n\n${analysis.agentDisagreements.map((item) => `- **${item.stage} preferred ${item.preferredStrategyIds.join(', ')}:** ${item.resolution}`).join('\n') || '- No disagreements recorded.'}\n\n## Devil’s Advocate challenge decisions\n\n${analysis.challengeResolutions.map((item) => `- **${item.disposition.toUpperCase()} · ${item.challengeId} · ${strategyName(record, item.strategyId)}:** ${item.challenge} — ${item.rationale}`).join('\n') || '- No challenge decisions recorded.'}\n\n## Alternatives considered by the Judge\n\n${report.alternatives.map((item) => `- **${strategyName(record, item.strategyId)}:** ${item.whyNot}`).join('\n') || '- None listed.'}\n\n## Risks\n\n${report.riskAnalysis.map((item) => `- **${item.severity}: ${item.risk}** ${item.mitigation}`).join('\n') || '- No validated Judge risk entries available.'}\n\n## Possible futures by strategy\n\n${scenarioSections || '- No scenarios recorded.'}\n\n**Excluded from simulation:**\n${analysis.excludedStrategies.map((item) => `- **${strategyName(record, item.strategyId)}:** ${item.reason}`).join('\n') || '- No revised strategy was excluded.'}\n\n## Facts, assumptions, and uncertainties\n\n**Model-extracted claims:**\n${bullets(facts)}\n\n**Assumptions:**\n${bullets(report.assumptions)}\n\n**Uncertainties:**\n${bullets(report.uncertainties)}\n\n## Action plan\n\n${actions.join('\n')}${targets}${earlyWarnings}\n\n${researchMarkdown(report.research)}\n\n---\nGenerated by FORKCAST using local Ollama inference. Scenarios are model-generated possibilities.\n`);
}

export function downloadReport(record) {
  const blob = new Blob([reportMarkdown(record)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${record.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'forkcast-report'}.md`;
  anchor.click();
  URL.revokeObjectURL(url);
}
