import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, AGENT_META, PIPELINE, analysisViewData, confidencePercent, executionStageLabel, executionStageStatus, formatDate, strategyName, scenarioEvidence, scenarioText, downloadReport, encode } from './api.js';
import DecisionAssessment, { AssessmentList, StrategyAssessment } from './DecisionAssessment.jsx';
import DecisionMeasuresFields, { serializeMeasures } from './DecisionMeasuresFields.jsx';
import { measurementCurrencyWarnings } from '../backend/measurement-guidance.js';
import { researchLinks } from './research-report.js';
import DecisionIntelligence from './DecisionIntelligence.jsx';
import { explorationRunKey } from './exploration-storage.js';
import { visibleAgentItems } from './decision-assessment.js';
import './styles.css';

const EXAMPLES = [
  'Should I leave my stable role to join an early-stage startup?',
  'How should we prioritize our next two quarters of product work?',
  'Should I rent longer or buy a home in my current city?',
];

function App() {
  const [page, setPage] = useState('command');
  const [settings, setSettings] = useState(null);
  const [connection, setConnection] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyQuery, setHistoryQuery] = useState('');
  const [record, setRecord] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [editingRecord, setEditingRecord] = useState(null);
  const [tab, setTab] = useState('live');
  const [feed, setFeed] = useState([]);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [analysisReconnectKey, setAnalysisReconnectKey] = useState(0);

  const refreshHistory = useCallback(async (query = '') => {
    try { const result = await api(`/decisions?q=${encode(query)}`); setHistory(result.decisions); }
    catch (error) { setNotice(error.message); }
  }, [historyQuery]);

  const refreshConnection = useCallback(async () => {
    try { setConnection(await api('/ollama/status')); }
    catch (error) { setConnection({ connected: false, error: error.message, models: [] }); }
  }, []);

  const refreshSettings = useCallback(async () => {
    try { setSettings(await api('/settings')); }
    catch (error) { setNotice(error.message); }
  }, []);

  useEffect(() => { void refreshSettings(); void refreshConnection(); void refreshHistory(''); }, [refreshConnection, refreshHistory, refreshSettings]);
  useEffect(() => {
    const timer = setTimeout(() => void refreshHistory(historyQuery), 200);
    return () => clearTimeout(timer);
  }, [historyQuery, refreshHistory]);

  const openDecision = useCallback(async (id, { live = false } = {}) => {
    setFeed([]);
    setLoading(true);
    try {
      const result = await api(`/decisions/${encode(id)}`);
      setRecord(result); setActiveId(id); setPage('analysis');
      setTab(live ? 'live' : result.report ? 'report' : 'live');
      if (live && result.status === 'running') return;
    } catch (error) { setNotice(error.message); }
    finally { setLoading(false); }
  }, []);

  const editDecision = useCallback(async (id) => {
    setLoading(true);
    setNotice('');

    try {
      const result = await api(`/decisions/${encode(id)}`);

      if (result.status === 'running') {
        setNotice('This decision is currently running. Wait for it to finish before editing.');
        return;
      }

      setEditingRecord(result);
      setPage('edit');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeId || page !== 'analysis') return undefined;
    let source;
    let disposed = false;
    void api(`/decisions/${encode(activeId)}`).then((latest) => {
      if (!disposed) setRecord(latest);
      if (latest.status !== 'running') return;
      source = new EventSource(`/api/decisions/${encode(activeId)}/events`);
      source.onmessage = (message) => {
        const event = JSON.parse(message.data);
        setFeed((current) => [...current.slice(-49), event]);
        setRecord((current) => {
          if (!current || current.id !== activeId) return current;
          const next = structuredClone(current);
          if (event.type === 'stage') {
            next.currentStage = event.status === 'thinking' ? event.stage : next.currentStage;
            next.stages ??= {};
            next.stages[event.stage] = { status: event.status, output: event.output ?? next.stages[event.stage]?.output ?? null, error: event.error ?? null, ...(event.status === 'thinking' ? { startedAt: event.at } : { completedAt: event.at }) };
            if (event.assessment) next.assessment = event.assessment;
            if (event.status === 'completed') next.currentStage = null;
          }
          if (event.type === 'completed') { next.status = 'completed'; next.report = event.report; next.currentStage = null; next.completedAt = event.at; }
          if (event.type === 'failed' || event.type === 'cancelled') {
            next.status = event.type;
            next.error = event.error;
            next.currentStage = null;
            const stage = next.stages?.[event.stage];
            if (stage?.status === 'thinking') next.stages[event.stage] = { ...stage, status: event.type, error: event.error };
          }
          return next;
        });
        if (['completed', 'failed', 'cancelled'].includes(event.type)) {
          source.close();
          void api(`/decisions/${encode(activeId)}`).then(setRecord).catch(() => {});
          void refreshHistory('');
          void refreshConnection();
          if (event.type === 'completed') setTab('report');
        }
      };
      source.onerror = () => {
        if (source?.readyState === EventSource.CLOSED) return;
        void api(`/decisions/${encode(activeId)}`).then((latest) => {
          setRecord(latest);
          if (latest.status !== 'running') { source?.close(); void refreshHistory(''); }
        }).catch(() => {});
      };
    }).catch((error) => { if (!disposed) setNotice(error.message); });
    return () => { disposed = true; source?.close(); };
  }, [activeId, page, analysisReconnectKey, refreshConnection, refreshHistory]);

  async function startAnalysis(input) {
    setLoading(true); setNotice(''); setFeed([]);
    try {
      const result = await api('/decisions', { method: 'POST', body: JSON.stringify(input) });
      setActiveId(result.id); setRecord({ ...input, id: result.id, status: 'running', currentStage: 'strategist', stages: {}, report: null });
      setPage('analysis'); setTab('live');
      void refreshHistory('');
    } catch (error) { setNotice(error.message); }
    finally { setLoading(false); }
  }

  async function rerunAnalysis(input) {
    if (!editingRecord) return;

    setLoading(true);
    setNotice('');
    setFeed([]);

    try {
      const result = await api(`/decisions/${encode(editingRecord.id)}/rerun`, {
        method: 'POST',
        body: JSON.stringify(input),
      });

      const updated = await api(`/decisions/${encode(result.id)}`);

      setRecord(updated);
      setActiveId(updated.id);
      setEditingRecord(null);
      setPage('analysis');
      setTab('live');

      void refreshHistory('');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function retryFailedAnalysis() {
    if (!activeId) return;
    setLoading(true);
    setNotice('');
    setFeed([]);
    try {
      const result = await api(`/decisions/${encode(activeId)}/retry`, { method: 'POST' });
      setRecord(await api(`/decisions/${encode(result.id)}`));
      setPage('analysis');
      setTab('live');
      setAnalysisReconnectKey((key) => key + 1);
      void refreshHistory('');
    } catch (error) {
      setNotice(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function cancelAnalysis() {
    try { await api(`/decisions/${encode(activeId)}/cancel`, { method: 'POST' }); }
    catch (error) { setNotice(error.message); }
  }

  async function deleteDecision(item) {
    if (!window.confirm(`Delete “${item.title}” and its saved analysis? This cannot be undone.`)) return;
    try { await api(`/decisions/${encode(item.id)}`, { method: 'DELETE' }); setHistory((items) => items.filter((row) => row.id !== item.id)); if (activeId === item.id) { setRecord(null); setActiveId(null); setPage('command'); } }
    catch (error) { setNotice(error.message); }
  }

  const navItems = [
    ['command', 'Overview', '⌂'], ['new', 'New decision', '+'], ['analysis', 'Live workspace', '◈'], ['history', 'Decision history', '◷'], ['settings', 'Settings', '⚙'],
  ];

  return <div className="app-shell">
    <aside className="sidebar">
      <button className="brand" onClick={() => setPage('command')} aria-label="FORKCAST overview"><span className="brand-mark"><i></i><i></i><i></i></span><span><b>FORKCAST</b><small>DECISION INTELLIGENCE</small></span></button>
      <div className="nav-label">WORKSPACE</div>
      <nav>{navItems.map(([key, label, glyph]) => <button key={key} className={`nav-item ${page === key ? 'selected' : ''}`} onClick={() => { if (key === 'analysis' && !activeId) setPage('new'); else setPage(key); }}><span className="nav-icon">{glyph}</span>{label}{key === 'history' && history.length > 0 && <span className="nav-count">{history.length}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="local-chip"><span className={`status-dot ${connection?.connected ? 'online' : 'offline'}`}></span><span><b>{connection?.connected ? 'Ollama connected' : 'Ollama offline'}</b><small>{connection?.connected ? connection.model : 'Local inference unavailable'}</small></span></div><div className="sidebar-foot">LOCAL BY DESIGN <span>·</span> v1.0</div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb"><span>FORKCAST</span><b>/</b><strong>{page === 'command' ? 'OVERVIEW' : page === 'new' ? 'NEW DECISION' : page === 'edit' ? 'EDIT DECISION' : page === 'analysis' ? 'ANALYSIS WORKSPACE' : page === 'history' ? 'HISTORY' : 'SETTINGS'}</strong></div><div className="top-actions"><span className="local-only"><i></i> LOCAL INFERENCE</span><button className="button button-primary button-small" onClick={() => setPage('new')}><span>＋</span> New decision</button></div></header>
      {notice && <div className="notice"><span role="alert">{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss message">×</button></div>}
      <div className="page-content" key={`${page}-${page === 'analysis' ? activeId : ''}`}>
        {page === 'command' && <Dashboard connection={connection} history={history} onNew={() => setPage('new')} onOpen={openDecision} onSettings={() => setPage('settings')} />}
        {page === 'new' && <DecisionWorkspace onSubmit={startAnalysis} loading={loading} connection={connection} onSettings={() => setPage('settings')} />}
        {page === 'edit' && editingRecord && (
          <DecisionWorkspace
            initialRecord={editingRecord}
            editing
            onSubmit={rerunAnalysis}
            loading={loading}
            connection={connection}
            onSettings={() => setPage('settings')}
            onCancel={() => setPage('analysis')}
          />
        )}
        {page === 'analysis' && record && <AnalysisWorkspace record={record} tab={tab} setTab={setTab} feed={feed} onCancel={cancelAnalysis} onRetry={retryFailedAnalysis} retrying={loading} onExport={() => downloadReport(record)} onNew={() => setPage('new')} onEdit={() => editDecision(record.id)} onOpenMap={() => setTab('map')} />}
        {page === 'analysis' && !record && <div className="empty-state"><div className="empty-glyph">◈</div><h2>No active analysis</h2><p>Start a decision to see the agents work through it.</p><button className="button button-primary" onClick={() => setPage('new')}>Start a decision</button></div>}
        {page === 'history' && <HistoryPage history={history} query={historyQuery} onQuery={setHistoryQuery} onOpen={openDecision} onEdit={editDecision} onDelete={deleteDecision} />}
        {page === 'settings' && settings && <SettingsPage settings={settings} onSave={async (value) => { const saved = await api('/settings', { method: 'PUT', body: JSON.stringify(value) }); setSettings(saved); await refreshConnection(); return saved; }} onTest={() => api('/ollama/test', { method: 'POST' })} onRefreshModels={() => api('/ollama/models')} />}
        {page === 'settings' && !settings && <div className="loading-block" role="status">Loading settings…</div>}
      </div>
    </main>
  </div>;
}

function PageHeading({ eyebrow, title, subtitle, action }) {
  return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function Dashboard({ connection, history, onNew, onOpen, onSettings }) {
  const completed = history.filter((item) => item.status === 'completed').length;
  const running = history.find((item) => item.status === 'running');
  return <>
    <div className="hero-panel"><div className="hero-orbit orbit-a"></div><div className="hero-orbit orbit-b"></div><div className="hero-copy"><div className="eyebrow"><span className="live-pulse"></span> LOCAL DECISION ENGINE</div><h1>Think it through.<br /><em>Before you choose.</em></h1><p>Five specialist agents examine one decision from different angles, then build a clear path forward.</p><button className="button button-primary" onClick={onNew}>Explore a decision <span>↗</span></button></div><div className="hero-system"><div className="system-ring"><div className="ring-core"><span>F</span></div>{AGENT_META.map((agent, index) => <div className={`orbit-node node-${index}`} key={agent.key}>{agent.mark}</div>)}</div><div className="system-caption"><span className="green-tick"></span> SIX ANALYSIS STAGES <span className="caption-divider">/</span> FIVE SPECIALISTS</div></div><div className="hero-index">01 <span>—</span> 05</div></div>
    <div className="metrics-row"><Metric label="DECISIONS ANALYZED" value={completed.toString().padStart(2, '0')} note="Saved to local history" /><Metric label="AGENTS IN PLAY" value="05" note="Specialized perspectives" accent="cyan" /><Metric label="INFERENCE ENGINE" value={connection?.connected ? 'READY' : 'OFFLINE'} note={connection?.connected ? connection.model : 'Connect Ollama to run analysis'} accent={connection?.connected ? 'green' : 'amber'} onClick={connection?.connected ? undefined : onSettings} /></div>
    <div className="section-head"><div><div className="eyebrow">DECISION PIPELINE</div><h2>Different lenses. One considered path.</h2></div><span className="section-side-note">Sequential analysis · Local inference</span></div>
    <ol className="homepage-pipeline" aria-label="Six analysis stages">{PIPELINE.map(([key, label]) => {
      const agent = AGENT_META.find((item) => item.key === (key === 'revision' ? 'strategist' : key));
      return <li key={key}><span className={`agent-avatar ${agent.tone}`} aria-hidden="true">{agent.mark}</span><b>{label}</b></li>;
    })}</ol>
    <div className="section-head recent-head"><div><div className="eyebrow">YOUR WORKSPACE</div><h2>Recent decisions</h2></div><button className="text-button" disabled={!history.length} onClick={() => history[0] && onOpen(history[0].id)}>View latest <span>→</span></button></div>
    {running && <button className="running-banner" onClick={() => onOpen(running.id, { live: true })}><span className="running-spinner"></span><span><b>Analysis in progress</b><small>{running.title} · {running.currentStage ?? 'Preparing'}</small></span><span className="banner-action">Open workspace ↗</span></button>}
    {history.length ? <div className="recent-grid">{history.slice(0, 3).map((item) => <DecisionCard key={item.id} item={item} onClick={() => onOpen(item.id, { live: item.status === 'running' })} />)}</div> : <div className="empty-card"><div className="empty-rings">✳</div><div><b>Start with the decision in front of you.</b><p>Your analysis and agent outputs stay on this device.</p></div><button className="button button-outline" onClick={onNew}>Start first analysis</button></div>}
    <div className="privacy-note"><span>⌑</span><div><b>Private by architecture</b><p>Decision history is stored in local files. Inference runs through your own Ollama instance.</p></div><div className="privacy-status"><i></i> DEVICE ONLY</div></div>
  </>;
}

function Metric({ label, value, note, accent = 'green', onClick }) {
  const className = `metric-card ${accent}`;
  const contents = <><span className="metric-label">{label}</span><strong>{value}</strong><small>{note}</small></>;
  return onClick ? <button type="button" className={className} onClick={onClick}>{contents}</button> : <div className={className}>{contents}</div>;
}

function DecisionCard({ item, onClick }) {
  return <button className="decision-card" onClick={onClick}><div className="decision-card-top"><span className={`pill-status ${item.status}`}>{item.status === 'running' && <i></i>}{item.status === 'completed' && item.partialEvidence ? 'partial evidence' : item.status}</span><span>{formatDate(item.createdAt)}</span></div><h3>{item.title}</h3><p>{item.executiveSummary || item.error || item.question}</p><div className="decision-card-foot"><span>{item.status === 'completed' ? 'OPEN REPORT' : item.status === 'running' ? 'VIEW LIVE ANALYSIS' : 'VIEW ANALYSIS'}</span><b>↗</b></div></button>;
}

function initialDecisionForm(record) {
  return {
    title: record?.title ?? '', question: record?.question ?? '', context: record?.context ?? '', objectives: record?.objectives ?? '',
    constraints: (record?.constraints ?? []).join('\n'), alternatives: (record?.alternatives ?? []).join('\n'),
    measures: { facts: record?.measures?.facts ?? [], requirements: record?.measures?.requirements ?? [] },
  };
}

function DecisionWorkspace({
  onSubmit,
  loading,
  connection,
  onSettings,
  initialRecord,
  editing = false,
  onCancel,
}) {
  const [form, setForm] = useState(() => initialDecisionForm(initialRecord));

  useEffect(() => {
    setForm(initialDecisionForm(initialRecord));
  }, [initialRecord]);

  const set = (key, value) =>
    setForm((current) => ({ ...current, [key]: value }));
  function submit(event) {
    event.preventDefault();
    onSubmit({
      title: form.title.trim(), question: form.question.trim(), context: form.context.trim(), objectives: form.objectives.trim(),
      constraints: form.constraints.split('\n').map((x) => x.trim()).filter(Boolean), alternatives: form.alternatives.split('\n').map((x) => x.trim()).filter(Boolean),
      measures: serializeMeasures(form.measures),
    });
  }
  return <>
    <PageHeading
      eyebrow={editing ? 'EDIT DECISION / RERUN' : 'NEW ANALYSIS / 01'}
      title={editing ? 'Refine the decision.' : 'Frame the decision.'}
      subtitle={
        editing
          ? 'Update the saved inputs and rerun the analysis. Your previous run will be preserved.'
          : 'Give the agents enough context to challenge your assumptions and compare real options.'
      }
    />
    {!connection?.connected && <div className="inline-warning"><span>⌁</span><div><b>Ollama is not connected</b><p>You can set up your decision now. Analysis needs Ollama running with a model installed.</p></div><button onClick={onSettings}>Setup details</button></div>}
    <form className="workspace-layout" onSubmit={submit}>
      <div className="form-main">
        <label className="field-label" htmlFor="decision-title">DECISION TITLE <span>Required</span></label><input id="decision-title" className="text-input title-input" required maxLength="120" placeholder="A clear name for this decision" value={form.title} onChange={(e) => set('title', e.target.value)} />
        <label className="field-label question-label" htmlFor="question">WHAT ARE YOU DECIDING? <span>Required</span></label><textarea id="question" className="text-area question-area" required maxLength="5000" placeholder="Describe the choice you need to make. What makes this decision difficult right now?" value={form.question} onChange={(e) => set('question', e.target.value)} /><div className="field-hint"><span>Be specific. Tradeoffs and timing help the agents reason well.</span><span>{form.question.length}/5,000</span></div>
        <label className="field-label" htmlFor="context">CONTEXT <span>Optional</span></label><textarea id="context" className="text-area" maxLength="8000" placeholder="Relevant background, people involved, timing, or what you have already considered…" value={form.context} onChange={(e) => set('context', e.target.value)} />
        <label className="field-label" htmlFor="objectives">WHAT DOES A GOOD OUTCOME LOOK LIKE? <span>Optional</span></label><textarea id="objectives" className="text-area short-area" maxLength="4000" placeholder="Your priorities, success criteria, or non-negotiables…" value={form.objectives} onChange={(e) => set('objectives', e.target.value)} />
        <div className="two-fields"><div><label className="field-label" htmlFor="constraints">CONSTRAINTS <span>One per line</span></label><textarea id="constraints" className="text-area short-area" placeholder={'Budget cap\nTime limit\nLocation'} value={form.constraints} onChange={(e) => set('constraints', e.target.value)} /></div><div><label className="field-label" htmlFor="alternatives">OPTIONS YOU HAVE IN MIND <span>One per line</span></label><textarea id="alternatives" className="text-area short-area" placeholder={'Stay where I am\nMake a change gradually'} value={form.alternatives} onChange={(e) => set('alternatives', e.target.value)} /></div></div>
        <DecisionMeasuresFields measures={form.measures} onChange={(measures) => set('measures', measures)}
          currencyWarnings={measurementCurrencyWarnings({ ...form,
            constraints: form.constraints.split('\n'), measures: serializeMeasures(form.measures),
          })} />
        <div className="form-submit">
          <div>
            <span className="secure-mark">⌑</span>
            Analysis runs on your local Ollama model.
          </div>

          <div className="analysis-actions">
            {editing && (
              <button
                type="button"
                className="button button-outline"
                onClick={onCancel}
                disabled={loading}
              >
                Cancel
              </button>
            )}

            <button
              className="button button-primary button-large"
              disabled={loading}
            >
              {loading ? (
                <>
                  <span className="button-spinner"></span>
                  {editing ? 'Preparing rerun…' : 'Starting…'}
                </>
              ) : (
                <>
                  {editing ? 'Save & rerun analysis' : 'Start analysis'}
                  <span>↗</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
      <aside className="form-aside"><div className="aside-card"><div className="eyebrow">THE WORKFLOW</div><h3>Six stages of<br />consideration.</h3><div className="workflow-list">{PIPELINE.map(([key, label], index) => <div className="workflow-item" key={key}><span>{String(index + 1).padStart(2, '0')}</span><b>{label}</b></div>)}</div></div><div className="aside-card prompt-card"><div className="eyebrow">NEED A STARTING POINT?</div><h3>Try an example.</h3>{EXAMPLES.map((example, index) => <button type="button" className="example-prompt" key={example} onClick={() => { set('title', ['Career move', 'Product priorities', 'Rent or buy'][index]); set('question', example); }}><span>↳</span>{example}</button>)}</div><div className="aside-foot">When configured, SearXNG searches using the decision title and question. The report labels external research and supplied facts.</div></aside>
    </form>
  </>;
}

function AnalysisWorkspace({ record, tab, setTab, feed, onCancel, onRetry, retrying, onExport, onNew, onEdit, onOpenMap }) {
  const stageProgress = PIPELINE.filter(([key]) => record.stages?.[key]?.status === 'completed').length;
  const busy = record.status === 'running';
  const hasIntelligence = record.status === 'completed' && Boolean(record.report);
  const partial = Boolean(record.assessment?.scenarioGaps?.length);
  const tabs = [['live', 'Agent workspace'], ['map', 'Decision fork map'], ['report', 'Final report'],
    ...(hasIntelligence ? [['intelligence', 'Decision intelligence']] : [])];
  return <>
    <div className="analysis-heading">
      <div>
        <div className="eyebrow">ANALYSIS / {hasIntelligence && partial ? 'COMPLETED WITH PARTIAL EVIDENCE' : record.status.toUpperCase()}</div>
        <h1>{record.title}</h1>
        <p>{record.question}</p>
      </div>

      <div className="analysis-actions">
        {record.report && (
          <button className="button button-outline button-small" onClick={onExport}>
            ↓ Export .md
          </button>
        )}

        {!busy && (
          <button className="button button-outline button-small" onClick={onEdit}>
            ✎ Edit
          </button>
        )}

        {['failed', 'cancelled', 'interrupted'].includes(record.status) && (
          <button className="button button-primary button-small" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Resuming…' : record.status === 'failed' ? '↻ Retry failed stage' : '↻ Resume analysis'}
          </button>
        )}

        {busy && (
          <button className="button button-danger button-small" onClick={onCancel}>
            Cancel analysis
          </button>
        )}

        <button className="button button-primary button-small" onClick={onNew}>
          ＋ New
        </button>
      </div>
    </div>
    <div className="run-progress"><div><span className="progress-kicker">{busy ? 'IN PROGRESS' : record.status === 'completed' ? (partial ? 'PARTIAL SCENARIO EVIDENCE' : 'ANALYSIS COMPLETE') : `${record.status.toUpperCase()} ANALYSIS`}</span><b>{busy ? PIPELINE.find(([, label]) => label && record.currentStage && label.toLowerCase().includes(record.currentStage.toLowerCase()))?.[1] ?? (record.currentStage ? PIPELINE.find(([key]) => key === record.currentStage)?.[1] : 'Preparing the agent workspace') : record.status === 'completed' ? (partial ? record.assessment?.recommendation?.status === 'insufficient' ? 'No strategy selected · Evidence rating withheld' : 'Conditional recommendation · Evidence rating withheld' : 'A recommendation is ready to review') : record.error || 'Partial analysis saved.'}</b></div><div className="progress-right"><span>{stageProgress} / 6 stages</span><div className="progress-track"><i style={{ width: `${(stageProgress / 6) * 100}%` }}></i></div></div></div>
    <nav className="tab-bar" aria-label="Analysis views">{tabs.map(([key, label]) => <button key={key} aria-pressed={tab === key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}{key === 'report' && record.report && <span className="tab-ready">{partial ? 'PARTIAL' : 'READY'}</span>}</button>)}</nav>
    {tab === 'live' && <LiveView record={record} feed={feed} />}
    {tab === 'map' && <ForkMap record={record} />}
    {tab === 'report' && <ReportView record={record} onExport={onExport} onMap={onOpenMap} onExplore={hasIntelligence ? () => setTab('intelligence') : null} />}
    {tab === 'intelligence' && hasIntelligence && <DecisionIntelligence key={explorationRunKey(record)} record={record} onReport={() => setTab('report')} onEvidence={() => setTab('live')} />}
  </>;
}

function LiveView({ record, feed }) {
  const { assessment } = analysisViewData(record);
  const agentStageKeys = { strategist: ['strategist', 'revision'], analyst: ['analyst'], devilsAdvocate: ['devilsAdvocate'], simulator: ['simulator'], judge: ['judge'] };
  return <div className="live-layout"><div className="agent-panels">{AGENT_META.map((agent) => {
    const keys = agentStageKeys[agent.key];
    const stages = keys.map((key) => [key, record.stages?.[key]]).filter(([, stage]) => stage);
    const active = stages.find(([, stage]) => stage.status === 'thinking');
    const latest = [...stages].reverse().find(([, stage]) => stage.output || stage.error);
    const status = active?.[1].status ?? (stages.some(([, stage]) => stage.status === 'failed') ? 'failed' : stages.some(([, stage]) => stage.status === 'cancelled') ? 'cancelled' : stages.length && stages.every(([, stage]) => stage.status === 'completed') ? 'completed' : 'waiting');
    return <div className={`agent-panel ${status}`} key={agent.key}><div className="agent-panel-head"><div className={`agent-avatar ${agent.tone}`}>{agent.mark}</div><div><span>{agent.tag}</span><b>{agent.name}</b></div><span className={`agent-status ${status}`}>{status === 'thinking' && <i></i>}{status}</span></div>{stages.map(([key, stage]) => <div className="stage-chip" key={key}><span>{key === 'revision' ? 'REVISION PASS' : key.toUpperCase()}</span><b className={stage.status}>{stage.status}</b></div>)}{latest?.[1].error && <p className="agent-error">{latest[1].error}</p>}{latest?.[1].output && <AgentOutput record={record} agentKey={agent.key} stages={stages} assessment={assessment} />}{!stages.length && <div className="agent-wait">Output appears here when this agent runs.</div>}</div>;
  })}</div><div className="execution-log"><div className="log-head"><div><span className="eyebrow">EXECUTION LOG</span><b>Agent sequence</b></div><span>{record.status === 'running' ? <><i className="live-pulse"></i> LIVE</> : record.status.toUpperCase()}</span></div><div className="log-list">{PIPELINE.map(([key, label], index) => {
    const stage = record.stages?.[key];
    const status = executionStageStatus(stage, record.status);
    return <div className={`log-row ${status}`} key={key}><span className="log-index">{String(index + 1).padStart(2, '0')}</span><div className="log-detail"><b>{label}</b><small>{executionStageLabel(stage, record.status)}</small></div><span className="log-state">{status === 'completed' ? '✓' : status === 'thinking' ? <i className="tiny-spinner"></i> : status === 'failed' ? '!' : '·'}</span></div>;
  })}</div>{record.error && <div className="error-callout"><b>Analysis stopped</b><p>{record.error}</p><small>Completed stages and their outputs remain in local history.</small></div>}</div><DecisionAssessment view={assessment} /></div>;
}

function AgentOutput({ record, agentKey, stages, assessment }) {
  const current = stages.filter(([, stage]) => stage?.output).at(-1)?.[1].output;
  if (agentKey === 'strategist') {
    const recommended = current.strategies.find((item) => item.id === current.recommendedStrategyId);
    const isRevision = Boolean(current.responseToCriticism);
    const mitigation = assessment?.strategies.flatMap((item) => item.challenges);
    return <div className="agent-output">
      <small>Unverified historical agent evidence</small>
      <p>{current.responseToCriticism || recommended?.description || current.strategies[0]?.description}</p>
      <div className="output-label">{isRevision ? 'REVISED RECOMMENDATION' : 'RECOMMENDED START'}</div>
      <b>{strategyName({ ...record, stages: { ...record.stages, revision: { output: current }, strategist: { output: current } } }, current.recommendedStrategyId)}</b>
      <div className="mini-options">{current.strategies.map((item) => <span key={item.id}><small>{item.id}</small>{item.title}</span>)}</div>
      {isRevision && <details><summary>Challenge decisions ({current.challengeResolutions?.length ?? 0})</summary>{(current.challengeResolutions ?? []).map((resolution) => <div key={resolution.challengeId}><p><b>{resolution.disposition.toUpperCase()} · {resolution.challengeId}</b> — {resolution.rationale}</p>{mitigation && <AssessmentList items={mitigation.filter((item) => item.challengeId === resolution.challengeId)} />}</div>)}</details>}
    </div>;
  }
  if (agentKey === 'analyst') {
    const unknowns = visibleAgentItems(current.keyUnknowns);
    const comparisons = visibleAgentItems(current.comparisons);
    const hasFlags = record.assessment?.findings.some((item) => item.stage === 'analyst');
    const ranked = [...current.evaluations].sort((a, b) => b.score - a.score || a.strategyId.localeCompare(b.strategyId));
    return <div className="agent-output"><div className="evaluation-list">{ranked.map((item, index) => <div key={item.strategyId}><span>{index + 1}. {strategyName(record, item.strategyId)}</span><b>{item.score}<small>/100</small></b></div>)}</div><div className="output-label">ANALYST COMPARISONS{hasFlags ? ' · SEE INTEGRITY FINDINGS' : ''}</div>{comparisons.length ? comparisons.map((item) => <p key={item}>{item}</p>) : <p>No comparison narrative recorded.</p>}<details open={unknowns.length > 0}><summary>Key unknowns ({unknowns.length})</summary>{unknowns.length ? <ul>{unknowns.map((item) => <li key={item}>{item}</li>)}</ul> : <p>No readable unknowns recorded.</p>}</details></div>;
  }
  if (agentKey === 'devilsAdvocate') return <div className="agent-output"><p>{current.alternativeInterpretation}</p>{current.challenges.map((item) => <details key={item.challengeId ?? `${item.strategyId}-${item.failureCondition}`}><summary>{item.challengeId && <small>{item.challengeId} · </small>}{strategyName(record, item.strategyId)} · {item.failureCondition}</summary><p>{item.weakness}</p><p><b>Mitigation:</b> {item.mitigation}</p></details>)}</div>;
  if (agentKey === 'simulator') return <div className="agent-output scenario-mini-list">{current.scenarios.map((scenario) => <div key={scenario.type}><span className={`scenario-dot ${scenario.type}`}></span><b>{scenario.type}</b><p>{scenarioText(scenario)}</p>{scenario.strategyOutcomes?.map((item) => <div key={item.strategyId}><p><b>{strategyName(record, item.strategyId)}:</b> {scenarioText(item)}</p><AssessmentList items={scenarioEvidence(record, item)} /></div>)}</div>)}{current.excludedStrategies?.map((item) => <p key={item.strategyId}><b>Excluded · {strategyName(record, item.strategyId)}:</b> {item.reason}</p>)}</div>;
  const review = current.analystScoreReview;
  const { recommendation, judgePlan } = analysisViewData(record);
  const readiness = assessment?.readiness;
  return <div className="agent-output"><div className="judge-call"><span>{readiness ?? "Recommended path"}</span><b>{strategyName(record, current.recommendedStrategyId)}</b>{!readiness && <small>{current.confidence.level} confidence · {confidencePercent(record, current.confidence.score)}/100</small>}</div><p>{current.executiveSummary}</p><p>{recommendation.text}</p>{review && <details><summary>Analyst score review</summary><p>Top score: {review.topScoringStrategyIds?.join(', ')} · selected score: {review.selectedScore}/100</p>{review.ranking?.map((item) => <p key={item.strategyId}>Rank {item.rank}: {strategyName(record, item.strategyId)} · {item.score}/100</p>)}{review.overrideReason && <p>{review.overrideReason}</p>}</details>}{(current.agentDisagreements ?? []).map((item) => <details key={item.stage}><summary>Disagreement with {item.stage}</summary><p>{item.resolution}</p></details>)}{current.requirementTargets && <p>{recommendation.checks}</p>}{current.requirementTargets && <details><summary>Action plan and requirement checks</summary><JudgePlan plan={judgePlan} /></details>}{record.stages?.judge?.notes?.map((note, index) => <small className="agent-note" key={index}>{note}</small>)}</div>;
}

function ForkMap({ record }) {
  const analysis = analysisViewData(record);
  const strategies = analysis.revisedStrategies;
  const challenges = record.stages?.devilsAdvocate?.output?.challenges ?? [];
  const scenarios = analysis.scenarios;
  const excluded = new Map(analysis.excludedStrategies.map((item) => [item.strategyId, item.reason]));
  const scores = new Map(analysis.comparativeScores.map((item) => [item.strategyId, item]));
  const recommended = record.report?.recommendedStrategyId;
  const { assessment } = analysis;
  const conditional = record.assessment?.recommendation?.status === "conditional";
  return <div className="fork-map-wrap"><div className="fork-map-intro"><div><div className="eyebrow">DECISION TREE / ANALYSIS-DERIVED</div><h2>Where the options lead.</h2><p>{analysis.recommendation.text ?? 'Strategies, challenges, and futures shown here come from this analysis.'}</p></div><span className="map-legend"><i className="legend-path"></i> {assessment?.readiness ?? "Recommended path"}</span></div>{assessment?.noFullyCompliant && <p className="integrity-alert">{assessment.noFullyCompliant}</p>}{assessment && <AssessmentList items={[...assessment.blockers, ...assessment.unmeasured, ...assessment.baselineChecks, ...assessment.findings.filter((item) => item.decisionWide)]} />}<div className="fork-tree"><div className="fork-origin"><span className="tree-node-tag">THE DECISION</span><b>{record.question}</b></div><div className="fork-branches">{strategies.map((strategy) => {
    const branchChallenges = challenges.filter((item) => item.strategyId === strategy.id);
    const branchScore = scores.get(strategy.id);
    const strategyAssessment = assessment?.strategies.find((item) => item.id === strategy.id);
    const isRecommended = recommended === strategy.id;
    const resolutions = analysis.challengeResolutions.filter((item) => branchChallenges.some((challenge) => challenge.challengeId === item.challengeId));
    const linkedScenarios = scenarios.map((scenario) => ({ scenario, outcome: scenario.strategyOutcomes?.find((item) => item.strategyId === strategy.id) }));
    return <div className={`fork-branch ${isRecommended ? (conditional ? 'conditional' : 'recommended') : ''}`} key={strategy.id}><div className="branch-wire"></div><div className="branch-option"><div className="branch-title"><span className={`option-marker ${isRecommended && !conditional ? 'selected' : ''}`}>{isRecommended && !conditional ? '✓' : '↗'}</span><div><span className="tree-node-tag">{isRecommended ? (conditional ? 'CONDITIONAL' : 'RECOMMENDED') : 'OPTION'} · {strategy.id}</span><b>{strategy.title}</b></div>{isRecommended && <span className="recommend-badge">JUDGE PICK</span>}</div><p><small>Unverified historical agent evidence</small><br />{strategy.description}</p>{branchScore && <div className="map-score">ANALYST SCORE <b>{branchScore.score}/100</b> · RANK {branchScore.rank ?? '—'}</div>}{strategyAssessment && <StrategyAssessment strategy={strategyAssessment} compact />}{isRecommended && analysis.judgePlan.targets.length > 0 && <div className="branch-challenges"><span>ACTION TARGETS</span><AssessmentList items={analysis.judgePlan.targets} /></div>}<div className="branch-challenges"><span>CHALLENGE DECISIONS</span>{branchChallenges.length ? branchChallenges.map((challenge) => { const resolution = resolutions.find((item) => item.challengeId === challenge.challengeId); return <div key={challenge.challengeId ?? challenge.failureCondition}><b>{resolution?.disposition?.toUpperCase() ?? 'REVIEW'}</b> {challenge.weakness}{resolution && <small>{resolution.rationale}</small>}</div>; }) : <div className="muted">No challenge linked to this path.</div>}</div>{excluded.has(strategy.id) && <div className="scenario-scope">Excluded from simulation: {excluded.get(strategy.id)}</div>}{scenarios.length > 0 && <div className="branch-scenarios">{linkedScenarios.map(({ scenario, outcome }) => <div className={`scenario-card ${scenario.type}`} key={scenario.type}><span>{scenario.type}</span><p>{scenarioText(outcome) ?? (analysis.simulation.strongestOption === strategy.id ? scenarioText(scenario) : 'No strategy-linked outcome was recorded.')}</p><AssessmentList items={scenarioEvidence(record, outcome)} /></div>)}</div>}</div></div>;
  })}{!strategies.length && <div className="map-empty">Strategy options will appear after the first agent completes.</div>}</div></div><div className="map-footnote"><span>ⓘ</span> Scenario descriptions are model-generated possibilities, not forecasts or verified external facts.</div></div>;
}

function JudgePlan({ plan }) {
  const otherTargets = plan.targets.filter((row) => !plan.actions.some((item) => item.target?.id === row.id));
  return <>
    <div className="action-plan">{plan.actions.map((item, index) => <div key={index}>
      <span>{String(index + 1).padStart(2, '0')}</span>
      <div><small>{item.scheduleLabel}</small><b>{item.action}</b>
        {item.target && <AssessmentList items={[item.target]} />}
      </div><i></i>
    </div>)}</div>
    {otherTargets.length > 0 && <><h4>Other requirement checks</h4><AssessmentList items={otherTargets} /></>}
    {plan.earlyWarnings.length > 0 && <><h4>Model early warnings for the realistic scenario</h4><AssessmentList items={plan.earlyWarnings} /></>}
  </>;
}

function ReportView({ record, onExport, onMap, onExplore }) {
  const report = record.report;
  if (!report) return <div className="report-empty"><div className="report-empty-mark">◌</div><h2>The report is taking shape.</h2><p>{record.status === 'running' ? 'The Orchestrator writes the final synthesis after all previous stages are complete.' : record.error || 'A complete report is not available for this run.'}</p><button className="button button-outline" onClick={() => onMap()}>Review the analysis map</button></div>;
  const analysis = analysisViewData(record);
  const { assessment } = analysis;
  const { recommendation } = analysis;
  const facts = record.stages?.revision?.output?.knownFacts ?? record.stages?.strategist?.output?.knownFacts ?? [];
  return <div className="report-layout"><article className="report-main">
    <div className="report-kicker"><span className="report-stamp">F</span><span>FORKCAST DECISION BRIEF<br /><b>{formatDate(record.completedAt || record.updatedAt)}</b></span><span className="report-id">#{record.id.slice(0, 8).toUpperCase()}</span></div>
    <div className="report-title-block"><div className="eyebrow">{record.assessment?.scenarioGaps?.length ? 'PARTIAL SCENARIO EVIDENCE · FORKCAST SUMMARY' : 'EXECUTIVE SUMMARY'}</div><h2>{report.executiveSummary}</h2><p className="report-question">“{record.question}”</p></div>
    {onExplore && <div className="report-explore"><button className="button button-outline button-small" onClick={onExplore}>Explore this decision</button></div>}
    <div className="recommendation-block"><div className="recommendation-top"><span className="rec-icon">↗</span><span>{recommendation.heading}</span>{!assessment && <span className="confidence-pill">{report.confidence.level} confidence · {confidencePercent(record, report.confidence.score)}/100</span>}</div><h3>{recommendation.title}</h3>
      <p>{recommendation.text}</p>
      <div className="rec-rationale"><span>{recommendation.rationaleHeading}</span>
        {recommendation.reasons.map((reason, index) => <p key={index}>{reason}</p>)}
        {recommendation.checks && <p><strong>{recommendation.checks}</strong></p>}
        {report.confidence.level === 'unavailable' && <p>Judge evidence rating withheld. {report.confidence.rationale}</p>}
      </div>
    </div>
    <DecisionAssessment view={assessment} />
    <ReportSection title="Strategy lineage and comparative scores" number="01"><p className="historical-label">Unverified historical agent evidence · Check financial claims against the recorded requirements.</p><div className="comparison-list">{analysis.originalStrategies.map((original) => {
      const revised = analysis.revisedStrategies.find((item) => item.id === original.id);
      const score = analysis.comparativeScores.find((item) => item.strategyId === original.id);
      return <div className="comparison-row" key={original.id}><div className="comparison-head"><b>{original.id} · {original.title}</b><span>{score ? `Analyst rank ${score.rank ?? '—'} · ${score.score}/100` : 'No Analyst score'}</span></div><p><small>ORIGINAL · UNVERIFIED</small> {original.description}</p>{original.rationale && <p>Agent rationale · {original.rationale}</p>}{revised && <p><small>REVISED · UNVERIFIED · {revised.id}</small> {revised.description}</p>}{revised?.rationale && <p>Revised rationale · {revised.rationale}</p>}</div>;
    })}</div></ReportSection>
    <ReportSection title="Analyst score review" number="02"><div className="analyst-review"><p>Top-scoring strategies: {analysis.analystScoreReview?.topScoringStrategyIds?.join(', ') || 'Not recorded.'}</p>{report.recommendedStrategyId ? <><p>Judge selection: {analysis.analystScoreReview?.selectedStrategyId ?? report.recommendedStrategyId} · {analysis.analystScoreReview?.selectedScore ?? '—'}/100</p><p>{analysis.analystScoreReview?.overrideReason || 'No override of the Analyst top score.'}</p></> : <p>No strategy selected.</p>}</div></ReportSection>
    <ReportSection title="Agent disagreements" number="03">{analysis.agentDisagreements.length ? <div className="resolution-list">{analysis.agentDisagreements.map((item) => <div key={item.stage}><b>{item.stage} favored {item.preferredStrategyIds.map((id) => strategyName(record, id)).join(', ')}</b><p>{item.resolution}</p></div>)}</div> : <p className="muted">No recommendation disagreements were recorded.</p>}</ReportSection>
    <ReportSection title="Devil’s Advocate decisions" number="04">{analysis.challengeResolutions.length ? <div className="resolution-list">{analysis.challengeResolutions.map((item) => <div key={item.challengeId}><b className={`resolution-status${assessment ? '' : ' ' + item.disposition}`}>{item.disposition.toUpperCase()} · {item.challengeId} · {strategyName(record, item.strategyId)}</b><p>{item.challenge} <span>Failure condition:</span> {item.failureCondition}</p><p><span>Decision rationale:</span> {item.rationale}</p></div>)}</div> : <p className="muted">No challenge resolutions recorded for this legacy run.</p>}</ReportSection>
    <ReportSection title="Alternatives considered by the Judge" number="05"><div className="alternatives-list">{report.alternatives.map((item) => <div key={item.strategyId}><span>{strategyName(record, item.strategyId)}</span><p>{item.whyNot}</p></div>)}</div></ReportSection>
    <ReportSection title="Risk register" number="06">{!report.riskAnalysis.length && <p>No validated Judge risk entries available.</p>}<div className="risk-list">{report.riskAnalysis.map((item, index) => <div className="risk-row" key={index}><span className={`severity ${item.severity.toLowerCase()}`}>{item.severity}</span><div><b>{item.risk}</b><p><span>MITIGATION</span> {item.mitigation}</p></div></div>)}</div></ReportSection>
    <ReportSection title="Scenarios by strategy" number="07"><div className="scenario-grid">{analysis.scenarios.map((scenario) => <div className={`report-scenario ${scenario.type}`} key={scenario.type}><div className="scenario-heading"><span className={`scenario-dot ${scenario.type}`}></span>{scenario.type}</div>{scenario.evidenceStatus === 'unavailable' && <p>Scenario overview unavailable after validation.</p>}{scenario.strategyOutcomes?.length ? scenario.strategyOutcomes.map((outcome) => <div className="scenario-outcome" key={outcome.strategyId}><b>{strategyName(record, outcome.strategyId)}</b><p>{scenarioText(outcome)}</p>{outcome.evidenceStatus !== 'unavailable' && <><small>ASSUMPTIONS</small><p>{outcome.assumptions.join(' · ')}</p><small>EARLY WARNINGS</small><p>{outcome.earlyWarnings.join(' · ')}</p><AssessmentList items={scenarioEvidence(record, outcome)} /></>}</div>) : <><b>{scenario.outcome}</b><small>ASSUMPTIONS</small><p>{scenario.assumptions.join(' · ')}</p><small>EARLY WARNINGS</small><p>{scenario.earlyWarnings.join(' · ')}</p></>}</div>)}</div><div className="excluded-list"><b>Excluded strategies</b>{analysis.excludedStrategies.length ? analysis.excludedStrategies.map((item) => <p key={item.strategyId}>{strategyName(record, item.strategyId)}: {item.reason}</p>) : <p className="muted">No revised strategy was excluded.</p>}</div></ReportSection>
    <ReportSection title="Assumptions & uncertainties" number="08"><div className="uncertainty-grid"><div><span className="subsection-label">SUPPLIED CONTEXT</span><p>{record.context || 'No additional context supplied.'}</p>{record.objectives && <p><b>Objective:</b> {record.objectives}</p>}{record.constraints?.length > 0 && <ul>{record.constraints.map((item, index) => <li key={index}><b>Constraint:</b> {item}</li>)}</ul>}</div><div><span className="subsection-label">MODEL-EXTRACTED FACTS</span>{facts.length ? <ul>{facts.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="muted">No fact list was extracted.</p>}<small>Review model-extracted claims against the supplied measurements.</small></div><div><span className="subsection-label">ASSUMPTIONS</span><ul>{report.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul></div><div><span className="subsection-label">STILL UNCERTAIN</span><ul>{report.uncertainties.map((item, index) => <li key={index}>{item}</li>)}</ul></div></div></ReportSection>
    <ReportSection title="Recommended next actions" number="09"><JudgePlan plan={analysis.judgePlan} /></ReportSection>
    <ReportSection title="External research" number="10"><p>{report.research?.note || 'No research metadata was recorded for this report.'}</p>{report.research?.sources?.length ? <div className="resolution-list">{researchLinks(report.research).map((source, index) => <div key={source.url || index}><b>{source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.domain || `Source ${index + 1}`}</a> : source.title || source.domain || `Source ${index + 1}`}</b><p>{source.domain} · {source.contentStatus === 'retrieved' ? 'PAGE RETRIEVED' : 'SEARCH RESULT ONLY'}</p><p>{source.snippet || 'No search snippet was supplied.'}</p></div>)}</div> : <p className="muted">No usable external sources were available. This report relies on local-model analysis and the information supplied with the decision.</p>}</ReportSection>
    <div className="report-disclaimer">LOCAL OLLAMA ANALYSIS · SEARXNG RESEARCH WHEN AVAILABLE<br />External sources are unverified research leads. Scenarios are model-generated possibilities, not forecasts.</div>
  </article><aside className="report-aside"><div className="confidence-card"><div className="eyebrow">{assessment ? "JUDGE EVIDENCE RATING" : "JUDGE CONFIDENCE"}</div>{report.confidence.level === 'unavailable' ? <strong>Withheld</strong> : <><strong>{confidencePercent(record, report.confidence.score)}<small>/100</small></strong>{!assessment && <div className="confidence-track"><i style={{ width: `${confidencePercent(record, report.confidence.score)}%` }}></i></div>}<span className={`confidence-level ${report.confidence.level}`}>{report.confidence.level} {assessment ? "subjective evidence rating" : "confidence"}</span></>}<p>{report.confidence.rationale}</p></div><div className="aside-card report-tools"><div className="eyebrow">REPORT TOOLS</div><button className="tool-button" onClick={onExport}><span>↓</span><div><b>Export as Markdown</b><small>Portable .md file</small></div><i>↗</i></button><button className="tool-button" onClick={() => window.print()}><span>▤</span><div><b>Print / Save PDF</b><small>Use your browser print dialog</small></div><i>↗</i></button><button className="tool-button" onClick={onMap}><span>⑂</span><div><b>Explore fork map</b><small>Compare paths visually</small></div><i>↗</i></button></div>{report.confidence.level !== 'unavailable' && <div className="confidence-note"><b>How to read confidence</b><p>{report.confidence.rationale}</p><span>The Judge rates the available evidence subjectively. Readiness comes from the recorded integrity checks.</span></div>}</aside></div>;
}

function ReportSection({ title, number, children }) { return <section className="report-section"><div className="report-section-head"><span>{number}</span><h3>{title}</h3></div>{children}</section>; }

function HistoryPage({ history, query, onQuery, onOpen, onEdit, onDelete }) {
  const [filter, setFilter] = useState('all');
  const shown = history.filter((item) => filter === 'all' || item.status === filter);
  return <><PageHeading eyebrow="LOCAL ARCHIVE" title="Decision history." subtitle="Every run, its outputs, and the final report saved on this device." /><div className="history-toolbar"><div className="search-box"><span>⌕</span><input aria-label="Search decisions" placeholder="Search by title or decision…" value={query} onChange={(e) => onQuery(e.target.value)} /><kbd>⌘ K</kbd></div><div className="filter-pills">{['all', 'completed', 'running', 'failed'].map((item) => <button key={item} className={filter === item ? 'active' : ''} onClick={() => setFilter(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</div></div><div className="history-count">{shown.length} {shown.length === 1 ? 'DECISION' : 'DECISIONS'} {query && `MATCHING “${query.toUpperCase()}”`}</div>{shown.length ? <div className="history-list">{shown.map((item) => <div className="history-row" key={item.id}><button className="history-main" onClick={() => onOpen(item.id, { live: item.status === 'running' })}><div className="history-mark">{item.status === 'completed' ? '✓' : item.status === 'running' ? '◌' : '!'}</div><div className="history-content"><div><span className={`pill-status ${item.status}`}>{item.status === 'completed' && item.partialEvidence ? 'partial evidence' : item.status}</span><time>{formatDate(item.createdAt)}</time></div><b>{item.title}</b><p>{item.executiveSummary || item.error || item.question}</p></div><span className="history-open">↗</span></button>{item.status !== 'running' && (
  <button
    className="edit-button"
    onClick={() => onEdit(item.id)}
    aria-label={`Edit ${item.title}`}
  >
    Edit
  </button>
)}

<button
  className="delete-button"
  onClick={() => onDelete(item)}
  aria-label={`Delete ${item.title}`}
>
  ×
</button></div>)}</div> : <div className="empty-state history-empty"><div className="empty-glyph">⌕</div><h2>No matching decisions</h2><p>Try another search, or start a new analysis.</p></div>}</>;
}

function SettingsPage({ settings, onSave, onTest, onRefreshModels }) {
  const [form, setForm] = useState(settings);
  const [models, setModels] = useState([]);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => setForm(settings), [settings]);
  async function testConnection() { setTesting(true); setResult(null); setError(''); try { const value = await onTest(); setResult(value); } catch (e) { setError(e.message); } finally { setTesting(false); } }
  async function saveSettings(event) { event.preventDefault(); setSaving(true); setError(''); setResult(null); try { await onSave({ ollamaBaseUrl: form.ollamaBaseUrl, model: form.model, style: form.style, timeoutMs: Number(form.timeoutMs) }); setResult({ ok: true, message: 'Settings saved. Connection status refreshed.' }); } catch (e) { setError(e.message); } finally { setSaving(false); } }
  async function loadModels() { setError(''); try { const data = await onRefreshModels(); setModels(data.models ?? []); if (!data.connected) setError(data.error || 'Could not reach Ollama.'); } catch (e) { setError(e.message); } }
  return <><PageHeading eyebrow="SYSTEM CONFIGURATION" title="Your local engine." subtitle="FORKCAST runs inference through Ollama on your device. No hosted AI account is required." /><form className="settings-grid" onSubmit={saveSettings}><section className="settings-card"><div className="settings-card-head"><div className="setting-icon">⌁</div><div><h2>Ollama connection</h2><p>Set the local API endpoint and model used for all five specialists.</p></div><span className="setting-local">LOCAL</span></div><label className="field-label" htmlFor="ollama-url">OLLAMA BASE URL</label><input id="ollama-url" className="text-input" required value={form.ollamaBaseUrl} onChange={(e) => setForm({ ...form, ollamaBaseUrl: e.target.value })} placeholder="http://127.0.0.1:11434" /><div className="field-hint">Default Ollama address is http://127.0.0.1:11434</div><div className="model-label-row"><label className="field-label" htmlFor="model-name">MODEL NAME</label><button type="button" className="text-button small" onClick={loadModels}>↻ Discover models</button></div><div className="model-input-row"><input id="model-name" className="text-input" required maxLength="120" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="qwen3:4b" /><span className="model-badge">OLLAMA</span></div>{models.length > 0 && <div className="model-picker"><span>AVAILABLE MODELS</span>{models.map((model) => <button type="button" key={model.name} onClick={() => setForm({ ...form, model: model.name })} className={form.model === model.name ? 'selected' : ''}>{model.name}<small>{Math.round((model.size ?? 0) / (1024 ** 3) * 10) / 10} GB</small></button>)}</div>}<label className="field-label" htmlFor="ollama-timeout">OLLAMA REQUEST TIMEOUT (SECONDS)</label><input id="ollama-timeout" className="text-input" type="number" min="10" max="600" step="10" required value={Math.round(Number(form.timeoutMs ?? 300000) / 1000)} onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) * 1000 })} /><div className="field-hint">10–600 seconds per model response. If a request times out, check that Ollama is responsive and the selected model is available. Adjust the timeout if needed, then use Retry failed stage to preserve completed stages.</div><div className="settings-actions"><button type="button" className="button button-outline" disabled={testing} onClick={testConnection}>{testing ? <><span className="button-spinner dark"></span> Testing model…</> : 'Test connection'}</button><button className="button button-primary" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></div>{result && <div className={`settings-result ${result.ok ? 'success' : 'failure'}`}><b>{result.ok ? '✓ Connected' : 'Connection issue'}</b><span>{result.message || result.error || `Ollama is ready with ${result.model}.`}</span></div>}{error && <div className="settings-result failure"><b>Unable to complete</b><span>{error}</span></div>}</section><section className="settings-card"><div className="settings-card-head"><div className="setting-icon">◈</div><div><h2>Agent configuration</h2><p>Set the depth of reasoning applied across agent prompts.</p></div></div><label className="field-label" htmlFor="reasoning-style">REASONING DETAIL</label><select id="reasoning-style" className="text-input select-input" value={form.style} onChange={(e) => setForm({ ...form, style: e.target.value })}><option value="concise">Concise — faster, focused outputs</option><option value="balanced">Balanced — recommended</option><option value="thorough">Thorough — more detailed analysis</option></select><div className="agent-config-list">{AGENT_META.map((agent, index) => <div key={agent.key}><span className={`agent-avatar small ${agent.tone}`}>{agent.mark}</span><span><b>{agent.name}</b><small>{['Generates strategy options', 'Maps evidence and risk', 'Challenges assumptions', 'Tests scenario outcomes', 'Synthesizes recommendation'][index]}</small></span><i>ACTIVE</i></div>)}</div></section><section className="settings-info"><div className="eyebrow">APPLICATION DATA</div><h2>Stored on this device.</h2><p>Decision history, reports, and preferences live in a local JSON file in the FORKCAST data folder. The browser only receives settings required to configure the local Ollama connection and no server secrets.</p><div className="info-row"><span>API</span><b>Express · REST</b></div><div className="info-row"><span>INFERENCE</span><b>Ollama · local</b></div><div className="info-row"><span>DEFAULT MODEL</span><b>qwen3:4b</b></div></section><div className="settings-footer"><span>FORKCAST v1.0 · Local-first decision intelligence</span><button type="button" className="button button-primary" onClick={saveSettings} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></div></form></>;
}

createRoot(document.getElementById('root')).render(<App />);
