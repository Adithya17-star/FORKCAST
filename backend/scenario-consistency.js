import { measureKey } from './decision-measures.js';
import { reconcileProjections } from './projection-evidence.js';
import { reconcileCashFlow } from './cash-flow.js';

const normalize = (text = '') => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (text) => normalize(text).split(' ').filter(Boolean);
const phrases = (text, phrase) => ` ${text} `.includes(` ${phrase} `);
const generic = new Set(['alternative', 'approach', 'strategy', 'transition', 'continue', 'gradual', 'measured', 'revised', 'option', 'focused', 'change', 'hybrid', 'launch', 'development']);
const activitiesFor = (strategy) => [
  ...(strategy.activities ?? []).map(normalize),
  ...words(strategy.title).filter((word) => word.length >= 7 && !generic.has(word)),
].filter(Boolean);
const scopeFor = (strategy) => words([strategy.title, strategy.description, strategy.rationale, ...(strategy.activities ?? [])].join(' ')).join(' ');
const scopeText = (text) => normalize(text).replace(/\b(?:optimistic|realistic|pessimistic|scenario)\b/g, '').replace(/ +/g, ' ').trim();
const substantial = (text) => new Set(words(text)).size >= 5 && !/^(?:the )?(?:reason|explanation|relationship) (?:is )?(?:unknown|unclear|not recorded)\b/i.test(text ?? '');

export function scenarioActivityCatalog(strategies) {
  return strategies.map((strategy) => ({ id: strategy.id, activities: [...new Set(activitiesFor(strategy))] }));
}

export function completeDisagreement(text) {
  const trimmed = text?.trim() ?? '';
  if (!substantial(trimmed) || !/[.!?][”'"]?$/.test(trimmed)) return false;
  return !/\b(?:without|because|and|or|but|due to|based on|to|with|after|if|such as|which|while|for|of)[.!?][”'"]?$/i.test(trimmed);
}

export function scenarioComparisonInputs(scenarios, assessment) {
  return scenarios.map((scenario) => ({
    type: scenario.type, outcome: scenario.outcome,
    strategies: scenario.strategyOutcomes.map((outcome) => {
      const narrative = [outcome.outcome, ...outcome.assumptions, ...outcome.consequences, ...outcome.earlyWarnings, ...(outcome.risks ?? [])];
      const { entries } = reconcileProjections(outcome.projections, narrative, assessment?.version >= 7);
      reconcileCashFlow({
        facts: assessment?.facts ?? [], requirements: assessment?.requirements ?? [], horizon: assessment?.horizon,
        entries, rows: outcome.cashFlows,
      }, () => {});
      return {
        strategyId: outcome.strategyId, outcome: outcome.outcome,
        projections: entries.filter((entry) => entry.evidence === 'supported')
          .map(({ metric, unit, month, value }) => ({ metric, unit, month, value })),
      };
    }),
  }));
}

function supportsUnchanged(outcome, projection) {
  return (outcome.unchangedProjections ?? []).some((detail) => {
    if (measureKey(detail) !== measureKey(projection) || !substantial(detail.explanation)) return false;
    const terms = words(outcome.assumptions[detail.assumptionIndex]).filter((word) => word.length >= 4 && !generic.has(word));
    const explanation = normalize(detail.explanation);
    return terms.some((term) => phrases(explanation, term)) && !/^(?:unknown|uncertain)\b/.test(normalize(outcome.assumptions[detail.assumptionIndex]));
  });
}

export function scenarioConsistencyIssues(scenario, strategies, previous, assessment) {
  const issues = [];
  const catalog = scenarioActivityCatalog(strategies);
  if (previous.some((row) => scopeText(row.outcome) === scopeText(scenario.outcome))) {
    issues.push('output.outcome must describe a consequence distinct from earlier scenarios.');
  }

  const current = scenarioComparisonInputs([scenario], assessment)[0].strategies;
  for (const [index, outcome] of scenario.strategyOutcomes.entries()) {
    const field = `output.strategyOutcomes[${index}]`;
    const own = strategies.find(({ id }) => id === outcome.strategyId);
    if (!own) continue;
    const ownScope = scopeFor(own);
    const linked = [];
    for (const link of outcome.sharedActivities ?? []) {
      const peer = catalog.find(({ id }) => id === link.strategyId && id !== own.id);
      const activity = normalize(link.activity);
      const foreign = strategies.find(({ id }) => id === link.strategyId);
      if (!peer || !activity || (!peer.activities.includes(activity) && activity !== normalize(foreign.title) && activity !== normalize(foreign.id)) ||
          !substantial(link.relationship) || !phrases(normalize(link.relationship), activity)) {
        issues.push(`${field}.sharedActivities must link a known activity to a concrete relationship with this strategy.`);
      } else linked.push({ id: peer.id, activity });
    }
    const outside = catalog.filter(({ id }) => id !== own.id).flatMap(({ id, activities }) => {
      const peer = strategies.find((item) => item.id === id);
      return [...activities, normalize(peer.title), normalize(peer.id)]
        .filter((activity) => activity && !phrases(ownScope, activity))
        .filter((activity) => !catalog.some((item) => item.id !== id && item.activities.includes(activity)))
        .map((activity) => ({ id, activity }));
    });
    const evidence = {
      outcome: [outcome.outcome], assumptions: outcome.assumptions, consequences: outcome.consequences, earlyWarnings: outcome.earlyWarnings,
      risks: outcome.risks ?? [], projections: (outcome.projections ?? []).map(({ basis }) => basis),
      cashFlows: (outcome.cashFlows ?? []).map(({ basis }) => basis),
    };
    if (!evidence.risks.length || evidence.risks.some((risk) => normalize(risk) !== 'unknown' && words(risk).length < 3)) {
      issues.push(`${field}.risks must describe a strategy-specific risk or say it is unknown.`);
    }
    for (const [name, values] of Object.entries(evidence)) {
      const conflict = outside.find(({ id, activity }) => values.some((value) => {
        const text = normalize(value);
        return phrases(text, activity) && !linked.some((link) => link.id === id && phrases(link.activity, activity) && phrases(text, link.activity));
      }));
      if (conflict) issues.push(`${field}.${name} references an unrelated activity of ${conflict.id}. Use this strategy's evidence or record an explicit shared activity.`);
    }

    const prior = previous.flatMap((row) => row.strategies.filter(({ strategyId }) => strategyId === outcome.strategyId));
    if (prior.some((row) => scopeText(row.outcome) === scopeText(outcome.outcome))) {
      issues.push(`${field}.outcome must explain a consequence distinct from earlier scenarios for this strategy.`);
    }
    const missing = current[index].projections.filter((projection) => prior.some((row) =>
      row.projections.some((earlier) => measureKey(earlier) === measureKey(projection) && earlier.value === projection.value)) &&
      !supportsUnchanged(outcome, projection));
    if (missing.length) {
      issues.push(`${field}.unchangedProjections requires an explicit unchanged driver linked to an assumption for ${missing.map(({ metric, month }) => `${metric} at month ${month ?? 'unspecified'}`).join(', ')}.`);
    }
    const rank = outcome.outcome.match(/\b(highest|lowest)\s+(?:projected\s+)?(monthly revenue|cash reserves?)\b/i);
    if (rank) {
      const metric = /^cash/i.test(rank[2]) ? 'cash_reserve' : 'monthly_revenue';
      const comparable = current[index].projections.filter((projection) => projection.metric === metric);
      const justified = comparable.some((projection) => current.every((other) => {
        const match = other.projections.find((item) => measureKey(item) === measureKey(projection));
        return match && (rank[1].toLowerCase() === 'highest' ? projection.value >= match.value : projection.value <= match.value);
      }));
      if (!justified) issues.push(`${field}.outcome ranks a measurement without matching evidence for the same unit and period.`);
    }
  }
  return [...new Set(issues)];
}

export function scenarioFieldPatch(output, schema, issues) {
  if (issues.some((issue) => /(?: is required|must contain at least|must be an? (?:array|string|object)|must not be empty)/.test(issue))) return null;
  const paths = issues.map((issue) => issue.match(/^output\.strategyOutcomes\[(\d+)\]\.(outcome|assumptions|consequences|risks|earlyWarnings|sharedActivities|unchangedProjections)\b/));
  if (!paths.length || !paths[0] || paths.some((match) => !match || match[1] !== paths[0][1])) return null;
  const index = Number(paths[0][1]);
  const row = output?.strategyOutcomes?.[index];
  if (!row || typeof row.strategyId !== 'string') return null;
  const fields = [...new Set(paths.map((match) => match[2]))];
  const item = schema.properties.strategyOutcomes.items.properties;
  const properties = Object.fromEntries(fields.map((field) => [field, item[field]]));
  properties.strategyId = { ...item.strategyId, enum: [row.strategyId] };
  return {
    index, strategyId: row.strategyId, fields,
    schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  };
}
