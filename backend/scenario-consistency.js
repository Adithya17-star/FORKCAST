import { measureKey } from './decision-measures.js';
import { reconcileProjections } from './projection-evidence.js';
import { reconcileCashFlow } from './cash-flow.js';

export const scenarioValidationVersion = 2;

const normalize = (text = '') => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (text) => normalize(text).split(' ').filter(Boolean);
const phrases = (text, phrase) => ` ${text} `.includes(` ${phrase} `);
const generic = new Set(['alternative', 'approach', 'strategy', 'transition', 'continue', 'gradual', 'measured', 'revised', 'option', 'focused', 'change', 'hybrid', 'launch', 'development']);
const genericActivity = new Set([...generic, 'services', 'service', 'revenue', 'product', 'testing', 'work']);
const scopeFor = (strategy) => words([strategy.title, strategy.description, strategy.rationale, ...(strategy.activities ?? [])].join(' ')).join(' ');
const activityAliases = new Map([
  ['consulting', /\b(?:(?:software|technical) )?consulting(?: (?:services|revenue|work|engagements?|practice|contracts?|clients?))?\b/g],
]);

function canonicalActivities(text) {
  let result = normalize(text);
  for (const [activity, aliases] of activityAliases) result = result.replace(aliases, activity);
  return result;
}

function activitiesFor(strategy) {
  const scope = canonicalActivities(scopeFor(strategy));
  const mentioned = [...activityAliases.keys()].filter((activity) => phrases(scope, activity));
  const explicit = (strategy.activities ?? []).map(canonicalActivities).filter((activity) =>
    activity && !genericActivity.has(activity));
  return [...new Set([...explicit, ...mentioned])];
}
const scopeText = (text) => normalize(text).replace(/\b(?:optimistic|realistic|pessimistic|scenario)\b/g, '').replace(/ +/g, ' ').trim();
const substantial = (text) => new Set(words(text)).size >= 5 && !/^(?:the )?(?:reason|explanation|relationship) (?:is )?(?:unknown|unclear|not recorded)\b/i.test(text ?? '');

export function scenarioActivityCatalog(strategies) {
  return strategies.map((strategy) => ({ id: strategy.id, activities: activitiesFor(strategy) }));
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

export function scenarioConsistencyDiagnostics(scenario, strategies, previous, assessment, { historicalLanguage = false } = {}) {
  const issues = [];
  const add = (code, path, detail, strategyId) => issues.push({ code, path, message: `${path} ${detail}`, strategyId });
  const catalog = scenarioActivityCatalog(strategies);
  if (previous.some((row) => scopeText(row.outcome) === scopeText(scenario.outcome))) {
    add('repeated-outcome', 'output.outcome', 'must describe a consequence distinct from earlier scenarios.');
  }

  const current = scenarioComparisonInputs([scenario], assessment)[0].strategies;
  for (const [index, outcome] of scenario.strategyOutcomes.entries()) {
    const field = `output.strategyOutcomes[${index}]`;
    const own = strategies.find(({ id }) => id === outcome.strategyId);
    if (!own) continue;
    const ownScope = canonicalActivities(scopeFor(own));
    const linked = [];
    for (const link of outcome.sharedActivities ?? []) {
      const peer = catalog.find(({ id }) => id === link.strategyId && id !== own.id);
      const activity = canonicalActivities(link.activity);
      const foreign = strategies.find(({ id }) => id === link.strategyId);
      if (!peer || !activity || (!peer.activities.includes(activity) && activity !== canonicalActivities(foreign.title) && activity !== canonicalActivities(foreign.id)) ||
          !substantial(link.relationship) || !phrases(canonicalActivities(link.relationship), activity)) {
        if (!historicalLanguage) add('shared-activity', `${field}.sharedActivities`, 'must link a known activity to a concrete relationship with this strategy.', own.id);
      } else linked.push({ id: peer.id, activity, reference: normalize(link.activity) });
    }
    const outside = catalog.filter(({ id }) => id !== own.id).flatMap(({ id, activities }) => {
      const peer = strategies.find((item) => item.id === id);
      const references = [normalize(peer.title), normalize(peer.id).includes(' ') ? normalize(peer.id) : `strategy id ${normalize(peer.id)}`];
      return [
        ...activities.filter((activity) => !phrases(ownScope, activity)).map((activity) => ({ id, activity })),
        ...references.filter(Boolean).map((activity) => ({ id, activity, reference: true })),
      ];
    });
    const evidence = {
      outcome: [outcome.outcome], assumptions: outcome.assumptions, consequences: outcome.consequences, earlyWarnings: outcome.earlyWarnings,
      risks: outcome.risks ?? [], projections: (outcome.projections ?? []).map(({ basis }) => basis),
      cashFlows: (outcome.cashFlows ?? []).map(({ basis }) => basis),
    };
    if (!evidence.risks.length || evidence.risks.some((risk) => normalize(risk) !== 'unknown' && words(risk).length < 3)) {
      add('missing-detail', `${field}.risks`, 'must describe a strategy-specific risk or say it is unknown.', own.id);
    }
    for (const [name, values] of Object.entries(evidence)) {
      const conflict = outside.find(({ id, activity, reference }) => values.some((value) => {
        const text = canonicalActivities(value);
        return phrases(reference ? normalize(value) : text, activity) && !linked.some((link) =>
          reference ? link.id === id && link.reference === activity : link.activity === activity);
      }));
      if (conflict && !historicalLanguage) add('foreign-activity', `${field}.${name}`, `references an unrelated activity of ${conflict.id}. Use this strategy's evidence or record an explicit shared activity.`, own.id);
    }

    const prior = previous.flatMap((row) => row.strategies.filter(({ strategyId }) => strategyId === outcome.strategyId));
    if (prior.some((row) => scopeText(row.outcome) === scopeText(outcome.outcome))) {
      add('repeated-outcome', `${field}.outcome`, 'must explain a consequence distinct from earlier scenarios for this strategy.', own.id);
    }
    const missing = current[index].projections.filter((projection) => prior.some((row) =>
      row.projections.some((earlier) => measureKey(earlier) === measureKey(projection) && earlier.value === projection.value)) &&
      !supportsUnchanged(outcome, projection));
    if (missing.length) {
      add('unchanged-driver', `${field}.unchangedProjections`, `requires an explicit unchanged driver linked to an assumption for ${missing.map(({ metric, month }) => `${metric} at month ${month ?? 'unspecified'}`).join(', ')}.`, own.id);
    }
    const rank = outcome.outcome.match(/\b(highest|lowest)\s+(?:projected\s+)?(monthly revenue|cash reserves?)\b/i);
    if (rank) {
      const metric = /^cash/i.test(rank[2]) ? 'cash_reserve' : 'monthly_revenue';
      const comparable = current[index].projections.filter((projection) => projection.metric === metric);
      const justified = comparable.some((projection) => current.every((other) => {
        const match = other.projections.find((item) => measureKey(item) === measureKey(projection));
        return match && (rank[1].toLowerCase() === 'highest' ? projection.value >= match.value : projection.value <= match.value);
      }));
      if (!justified) add('unsupported-ranking', `${field}.outcome`, 'ranks a measurement without matching evidence for the same unit and period.', own.id);
    }
  }
  return issues;
}

export function scenarioConsistencyIssues(scenario, strategies, previous, assessment, options) {
  return scenarioConsistencyDiagnostics(scenario, strategies, previous, assessment, options).map(({ message }) => message);
}

const narrativeFields = ['outcome', 'assumptions', 'consequences', 'earlyWarnings', 'risks'];
const patchableFields = [...narrativeFields, 'sharedActivities', 'unchangedProjections'];
const fieldText = (row, field) => Array.isArray(row[field]) ? row[field] : [row[field]];

function strategyPatchSchema(item, strategyId, fields) {
  const properties = Object.fromEntries(fields.map((field) => [field, item[field]]));
  properties.strategyId = { ...item.strategyId, enum: [strategyId] };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export function scenarioFieldPatch(output, schema, issues) {
  if (issues.some((issue) => !issue.strategyId)) return null;
  const paths = issues.map(({ path }) => path?.match(/^output\.strategyOutcomes\[(\d+)\]\.(outcome|assumptions|consequences|risks|earlyWarnings|sharedActivities|unchangedProjections)$/));
  if (!paths.length || !paths[0] || paths.some((match) => !match || match[1] !== paths[0][1])) return null;
  const index = Number(paths[0][1]);
  const row = output?.strategyOutcomes?.[index];
  if (!row || issues.some((issue) => issue.strategyId !== row.strategyId)) return null;
  const fields = [...new Set(paths.map((match) => match[2]))];
  const item = schema.properties.strategyOutcomes.items.properties;
  if (!item.strategyId.enum.includes(row.strategyId) || fields.some((field) => !item[field])) return null;
  return {
    index, strategyId: row.strategyId, fields,
    schema: strategyPatchSchema(item, row.strategyId, fields),
  };
}

// Requires a structurally valid scenario and diagnostics from that exact response.
export function scenarioStrategyRepairs(output, schema, issues) {
  const item = schema.properties.strategyOutcomes.items.properties;
  const byId = new Map();
  for (const issue of issues) {
    const { path, strategyId, code } = issue;
    const match = /^output\.strategyOutcomes\[(\d+)\]\.(\w+)$/.exec(path ?? '');
    if (!match || !item.strategyId.enum.includes(strategyId) || output.strategyOutcomes[Number(match[1])]?.strategyId !== strategyId) return null;
    const field = match[2];
    const measurement = code === 'measurement' && field === 'projections';
    if (!measurement && (!patchableFields.includes(field) || !item[field])) return null;
    if (!byId.has(strategyId)) byId.set(strategyId, { fields: new Set(), issues: [], measurement: false });
    const plan = byId.get(strategyId);
    if (measurement) plan.measurement = true;
    else plan.fields.add(field);
    plan.issues.push(issue);
  }
  if (byId.size < 2 || byId.size > 6) return null;

  return output.strategyOutcomes.flatMap((row) => {
    const { strategyId } = row;
    const plan = byId.get(strategyId);
    if (!plan) return [];
    let retained = row;
    if (plan.measurement) {
      // Keep only original structured estimates that survive reconciliation. A
      // target restatement or conflicting value cannot seed the focused prompt.
      const { entries } = reconcileProjections(row.projections, narrativeFields.flatMap((field) => fieldText(row, field)), true);
      const projections = (row.projections ?? []).filter((_, index) => entries[index].evidence === 'supported');
      if (row.projections) retained = { ...row, projections };
      for (const field of narrativeFields) {
        if (reconcileProjections(projections, fieldText(row, field), true).findings.length) plan.fields.add(field);
      }
    }
    const fields = [...plan.fields];
    return [{ strategyId, retained, fields, issues: plan.issues, schema: strategyPatchSchema(item, strategyId, fields) }];
  });
}
