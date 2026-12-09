import React from 'react';

const emptyMeasurement = { metric: '', value: '', unit: '', month: '' };

export function serializeMeasures(measures) {
  const format = (row) => {
    const { month, ...fields } = row;
    return { ...fields, value: Number(row.value), ...(month === '' || month === undefined ? {} : { month: Number(month) }) };
  };
  if (!measures.facts.length && !measures.requirements.length) return undefined;
  return { facts: measures.facts.map(format), requirements: measures.requirements.map(format) };
}

function MeasureInput({ name, update, ...attributes }) {
  return <label>{name}<input className="text-input" {...attributes} onChange={(event) => update(event.target.value)} /></label>;
}

export default function DecisionMeasuresFields({ measures, onChange }) {
  const groups = [
    { key: 'facts', title: 'Supplied facts', button: 'Add fact', initial: emptyMeasurement },
    { key: 'requirements', title: 'Hard constraints and objectives', button: 'Add requirement', initial: { ...emptyMeasurement, label: '', kind: 'hard', operator: '>=', scope: 'strategy' } },
  ];
  return <details className="measure-fields" open={Boolean(measures.facts.length || measures.requirements.length) || undefined}>
    <summary>Structured measurements (optional)</summary>
    <p>Use the same metric, unit and month for values you want to compare. Leave month empty when the value has no time horizon.</p>
    {groups.map(({ key, title, button, initial }) => {
      const rows = measures[key];
      const setRows = (next) => onChange({ ...measures, [key]: next });
      return <section key={key}>
        <h4>{title}</h4>
        {rows.map((row, index) => {
          const set = (field) => (value) => setRows(rows.map((item, position) => position === index ? { ...item, [field]: value } : item));
          return <div key={row.id ?? index} className="measure-row">
            {key === 'requirements' && <MeasureInput name="Label" required maxLength={160} value={row.label} update={set('label')} />}
            <MeasureInput name="Metric" required maxLength={48} pattern="[a-z][a-z0-9_]*" placeholder="cash_reserve" value={row.metric} update={set('metric')} />
            <MeasureInput name="Unit" required maxLength={24} placeholder="INR" value={row.unit} update={set('unit')} />
            <MeasureInput name="Value" required type="number" min={-1e12} max={1e12} step="any" value={row.value} update={set('value')} />
            <MeasureInput name="Month" type="number" min={1} max={600} value={row.month ?? ''} update={set('month')} />
            {key === 'requirements' && <>
              <label>Kind<select className="text-input" value={row.kind} onChange={(event) => set('kind')(event.target.value)}><option value="hard">Hard constraint</option><option value="objective">Objective</option></select></label>
              <label>Operator<select className="text-input" value={row.operator} onChange={(event) => set('operator')(event.target.value)}>{['>=', '>', '<=', '<', '='].map((operator) => <option key={operator}>{operator}</option>)}</select></label>
              <label>Evaluate against<select className="text-input" value={row.scope ?? 'strategy'} onChange={(event) => set('scope')(event.target.value)}><option value="strategy">Strategy estimate</option><option value="baseline">Supplied facts</option></select></label>
            </>}
            <button className="text-button" type="button" onClick={() => setRows(rows.filter((_, position) => position !== index))}>Remove {key === 'facts' ? 'fact' : 'requirement'}</button>
          </div>;
        })}
        <button className="button button-outline" type="button" disabled={rows.length >= 12} onClick={() => setRows([
          ...rows, key === 'requirements' ? { ...initial, id: `r_${crypto.randomUUID().replaceAll('-', '')}` } : { ...initial },
        ])}>{button}</button>
      </section>;
    })}
  </details>;
}
