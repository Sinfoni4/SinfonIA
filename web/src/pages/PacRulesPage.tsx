import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { italianDate } from '../api/land';
import {
  describePacError,
  PAC_QUESTION_TYPE_LABELS,
  PAC_RULE_SCOPE_LABELS,
  PAC_RULE_SCOPES,
  type PacQuestion,
  type PacQuestionType,
  type PacRuleScope,
} from '../api/pac';
import {
  defaultValue,
  factValueText,
  newLeaf,
  MONTHS,
  OP_LABELS,
  PAC_CERTAINTY_LABELS,
  PAC_OUTCOME_LABELS,
  PAC_RULE_STATE_LABELS,
  questionFacts,
  type ConditionLeaf,
  type ConditionNode,
  type ConditionOp,
  type FactCatalog,
  type FactDefinition,
  type Facts,
  type FactValue,
  type PacOutcome,
  type PacRuleCertainty,
  type RuleCase,
  type RuleDetail,
  type RuleDomain,
  type RuleException,
  type RuleSource,
  type RuleSummary,
  type RuleVersion,
  type Simulation,
} from '../api/pacRules';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 5B: the rules of the CAP in the platform console. One person writes a version, another
 * publishes it; before publishing it is tried on invented companies (the sample cases). The
 * companies see nothing of it yet.
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describePacError(error)}
    </p>
  );
}

/** Fase 7B-1: the same console keeps the rules of the CAP and those on waste. */
const DOMAINS: Record<RuleDomain, { base: string; query: string; title: string }> = {
  PAC: { base: '/piattaforma/regole-pac', query: '', title: 'Regole PAC' },
  WASTE: {
    base: '/piattaforma/regole-rifiuti',
    query: '?domain=WASTE',
    title: 'Regole sui rifiuti',
  },
  // Fase 7D-3b: the obligations of the cellar.
  WINE: {
    base: '/piattaforma/regole-vitivinicole',
    query: '?domain=WINE',
    title: 'Regole vitivinicole',
  },
};
const DomainContext = createContext<RuleDomain>('PAC');

function useDomain() {
  const domain = useContext(DomainContext);
  return { domain, ...DOMAINS[domain] };
}

function useFacts() {
  const { api } = useSession();
  const { domain, query } = useDomain();
  return useQuery({
    queryKey: ['pac-rules', 'facts', domain],
    queryFn: () => api<FactCatalog>(`/platform/pac-rules/facts${query}`),
    staleTime: Infinity,
  });
}

const CERTAINTIES = Object.keys(PAC_CERTAINTY_LABELS) as PacRuleCertainty[];
const OUTCOMES = Object.keys(PAC_OUTCOME_LABELS) as PacOutcome[];

function stateBadge(state: RuleVersion['state']) {
  const warn = state === 'DRAFT' || state === 'IN_REVIEW' || state === 'REJECTED';
  return <span className={`badge ${warn ? 'warn' : ''}`}>{PAC_RULE_STATE_LABELS[state]}</span>;
}

// --- the list -----------------------------------------------------------------------------------

export function PacRulesPage({ domain = 'PAC' }: { domain?: RuleDomain }) {
  return (
    <DomainContext.Provider value={domain}>
      <RulesList />
    </DomainContext.Provider>
  );
}

function RulesList() {
  const { api } = useSession();
  const navigate = useNavigate();
  const { domain, base, query, title: pageTitle } = useDomain();
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const rules = useQuery({
    queryKey: ['pac-rules', 'list', domain],
    queryFn: () => api<RuleSummary[]>(`/platform/pac-rules${query}`),
  });
  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`/platform/pac-rules${query}`, {
        method: 'POST',
        body: { code, title },
      }),
    onSuccess: (r) => navigate(`${base}/${r.id}`),
  });
  const rows = rules.data ?? [];
  return (
    <>
      <h1>{pageTitle}</h1>
      <p className="muted">
        Ogni regola ha fonte, validità, territorio, condizioni ed evidenze richieste. Una versione
        si scrive in bozza, si invia in revisione e la pubblica un’altra persona, dopo averla
        provata sui casi campione. Nessuna regola nasce dall’IA; se un dato manca l’esito è «da
        verificare», mai «non applicabile».
        {domain === 'WASTE'
          ? ' Le regole pubblicate fanno la verifica guidata delle sedi delle aziende: un suggerimento che una persona conferma, mai un’iscrizione automatica.'
          : domain === 'WINE'
            ? ' Le regole pubblicate con una data danno la scadenza dell’anno, «da verificare», alle aziende che tengono il registro di cantina. SinfonIA non invia nulla al SIAN.'
            : ''}
      </p>
      {rules.isError && <Problem error={rules.error} />}
      {rules.isSuccess && rows.length === 0 && <p className="muted">Nessuna regola ancora.</p>}
      <ul className="list cards">
        {rows.map((r) => (
          <li key={r.id} className="card">
            <p>
              <Link to={`${base}/${r.id}`}>
                <strong>{r.code}</strong> · {r.title}
              </Link>{' '}
              {stateBadge(r.latest.state)}
            </p>
            <p className="muted">
              Versione {r.latest.version}
              {r.published
                ? ` · pubblicata la versione ${r.published.version}`
                : ' · nessuna versione pubblicata'}
            </p>
          </li>
        ))}
      </ul>
      <form
        className="card form"
        aria-labelledby="pac-rule-new"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2 id="pac-rule-new">Nuova regola</h2>
        <label htmlFor="pac-rule-code">Codice</label>
        <input
          id="pac-rule-code"
          maxLength={40}
          placeholder="es. ECO4-PRATI"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <label htmlFor="pac-rule-title">Titolo</label>
        <input
          id="pac-rule-title"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button type="submit" disabled={!code.trim() || !title.trim() || create.isPending}>
          Crea la bozza
        </button>
        {create.isError && <Problem error={create.error} />}
      </form>
      <Cases rules={rows} />
    </>
  );
}

// --- one rule -----------------------------------------------------------------------------------

export function PacRulePage({ domain = 'PAC' }: { domain?: RuleDomain }) {
  return (
    <DomainContext.Provider value={domain}>
      <RuleDetailPage />
    </DomainContext.Provider>
  );
}

function RuleDetailPage() {
  const { id = '' } = useParams();
  const { base } = useDomain();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string | null>(null);
  const rule = useQuery({
    queryKey: ['pac-rules', 'rule', id],
    queryFn: () => api<RuleDetail>(`/platform/pac-rules/${id}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['pac-rules'] });
  const copy = useMutation({
    mutationFn: (fromVersionId: string) =>
      api<{ id: string }>(`/platform/pac-rules/${id}/versions`, {
        method: 'POST',
        body: { fromVersionId },
      }),
    onSuccess: async (v) => {
      setSelected(v.id);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (versionId: string) =>
      api<{ ruleDeleted: boolean }>(`/platform/pac-rule-versions/${versionId}`, {
        method: 'DELETE',
      }),
    onSuccess: async (r) => {
      setSelected(null);
      await refresh();
      if (r.ruleDeleted) void navigate(base);
    },
  });
  if (rule.isError) return <Problem error={rule.error} />;
  if (!rule.data) return <p className="muted">Caricamento…</p>;
  const r = rule.data;
  const version = r.versions.find((v) => v.id === selected) ?? r.versions[0];
  const open = r.versions.some((v) => v.state === 'DRAFT' || v.state === 'IN_REVIEW');
  return (
    <>
      <p>
        <Link to={base}>← Tutte le regole</Link>
      </p>
      <h1>
        {r.code} · {version.title}
      </h1>
      <section aria-labelledby="pac-rule-versions">
        <h2 id="pac-rule-versions">Versioni</h2>
        <ul className="list">
          {r.versions.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                className={v.id === version.id ? '' : 'link'}
                aria-pressed={v.id === version.id}
                onClick={() => setSelected(v.id)}
              >
                Versione {v.version}
              </button>{' '}
              {stateBadge(v.state)}{' '}
              <span className="muted">
                scritta da {v.createdBy ?? 'persona non più presente'}
                {v.copiedFrom ? `, copiata dalla versione ${v.copiedFrom}` : ''}
                {v.publishedBy ? ` · pubblicata da ${v.publishedBy}` : ''}
              </span>
            </li>
          ))}
        </ul>
        {!open && (
          <button type="button" disabled={copy.isPending} onClick={() => copy.mutate(version.id)}>
            Nuova versione dalla versione {version.version}
          </button>
        )}
        {copy.isError && <Problem error={copy.error} />}
      </section>
      {version.editable ? (
        <VersionEditor key={version.id} version={version} onSaved={refresh} />
      ) : (
        <VersionView version={version} />
      )}
      {version.editable && (
        <p>
          <button
            type="button"
            className="link"
            disabled={remove.isPending}
            onClick={() => remove.mutate(version.id)}
          >
            Elimina la bozza
          </button>
          {remove.isError && <Problem error={remove.error} />}
        </p>
      )}
      <StateChange key={`s-${version.id}`} version={version} onDone={refresh} />
      <SimulationView key={`m-${version.id}`} version={version} />
      <section aria-labelledby="pac-rule-history">
        <h2 id="pac-rule-history">Storico</h2>
        <ul className="list">
          {r.events.map((e) => (
            <li key={e.id}>
              {italianDate(e.createdAt.slice(0, 10))}: versione {e.version},{' '}
              {e.fromState
                ? `${PAC_RULE_STATE_LABELS[e.fromState]} → ${PAC_RULE_STATE_LABELS[e.toState]}`
                : `creata, ${PAC_RULE_STATE_LABELS[e.toState]}`}
              {e.reason ? ` («${e.reason}»)` : ''} · {e.changedBy ?? 'persona non più presente'}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function regionNames(catalog: FactCatalog | undefined, ids: string[]): string {
  return ids.map((id) => catalog?.regions.find((r) => r.value === id)?.label ?? id).join(', ');
}

function yearsOf(v: { fromYear: number | null; toYear: number | null }): string {
  if (v.fromYear && v.toYear) return `${v.fromYear}–${v.toYear}`;
  if (v.fromYear) return `dal ${v.fromYear}`;
  if (v.toYear) return `fino al ${v.toYear}`;
  return 'tutte';
}

function VersionView({ version: v }: { version: RuleVersion }) {
  const facts = useFacts();
  const { domain } = useDomain();
  const pac = domain === 'PAC';
  return (
    <section className="card" aria-labelledby="pac-rule-content">
      <h2 id="pac-rule-content">
        Versione {v.version} {stateBadge(v.state)}
      </h2>
      {v.summary && <p>{v.summary}</p>}
      <dl>
        <dt>Ambito</dt>
        <dd>
          {v.scopeLabel ?? PAC_RULE_SCOPE_LABELS.APPLICATION}
          {v.reference ? ` · ${v.reference}` : ''}
        </dd>
        <dt>Fonti</dt>
        <dd>
          <ul className="list">
            {v.sources.map((s, i) => (
              <li key={i}>
                {s.reference}
                {s.url && (
                  <>
                    {s.reference ? ' · ' : ''}
                    <a href={s.url} target="_blank" rel="noreferrer">
                      {s.url}
                    </a>
                  </>
                )}
                {s.publishedOn ? ` · pubblicata il ${italianDate(s.publishedOn)}` : ''}
              </li>
            ))}
          </ul>
        </dd>
        <dt>In vigore</dt>
        <dd>
          {v.validFrom ? `dal ${italianDate(v.validFrom)}` : 'da sempre'}
          {v.validTo ? ` al ${italianDate(v.validTo)}` : ''}
        </dd>
        {pac && (
          <>
            <dt>Campagne</dt>
            <dd>{yearsOf(v)}</dd>
          </>
        )}
        <dt>Territorio</dt>
        <dd>{v.territory.length ? regionNames(facts.data, v.territory) : 'tutta Italia'}</dd>
        {pac && (
          <>
            <dt>Interventi</dt>
            <dd>{v.interventionCodes.length ? v.interventionCodes.join(', ') : 'qualsiasi'}</dd>
          </>
        )}
        <dt>Condizioni</dt>
        <dd>{v.conditionsText ?? 'nessuna: vale sempre'}</dd>
        <dt>Eccezioni</dt>
        <dd>
          {v.exceptions.length === 0
            ? 'nessuna'
            : v.exceptions.map((e) => `${e.label}: ${e.text}`).join(' · ')}
        </dd>
        <dt>Domande all’azienda</dt>
        <dd>
          {(v.questions ?? []).length === 0 ? (
            'nessuna'
          ) : (
            <ul className="list">
              {(v.questions ?? []).map((q) => (
                <li key={q.id}>
                  {q.id}: {q.text} ({PAC_QUESTION_TYPE_LABELS[q.type].toLowerCase()}
                  {q.unit ? `, ${q.unit}` : ''}
                  {q.type === 'choice' ? `: ${q.options.join(' / ')}` : ''})
                  {q.showIf
                    ? ` – solo se ${q.showIf.question} è «${showIfText(q.showIf.equals)}»`
                    : ''}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Evidenze richieste</dt>
        <dd>
          {v.evidence.length
            ? v.evidence
                .map((e) => ((v.criticalEvidence ?? []).includes(e) ? `${e} (critica)` : e))
                .join(' · ')
            : 'nessuna'}
        </dd>
        <dt>Scadenza</dt>
        <dd>{v.deadline ? v.deadline.text : 'nessuna'}</dd>
        {pac && (
          <>
            <dt>Verifica periodica</dt>
            <dd>
              {v.reviewEveryMonths
                ? `ogni ${v.reviewEveryMonths} ${v.reviewEveryMonths === 1 ? 'mese' : 'mesi'}, mentre la regola si applica`
                : 'nessuna'}
            </dd>
          </>
        )}
        <dt>Certezza</dt>
        <dd>
          {PAC_CERTAINTY_LABELS[v.certainty]}
          {v.reviewedOn ? ` · ultimo riesame ${italianDate(v.reviewedOn)}` : ''}
        </dd>
      </dl>
    </section>
  );
}

type Draft = {
  title: string;
  summary: string;
  sources: RuleSource[];
  validFrom: string;
  validTo: string;
  fromYear: string;
  toYear: string;
  territory: string[];
  interventionCodes: string;
  conditions: ConditionNode | null;
  exceptions: RuleException[];
  evidence: string;
  criticalEvidence: string[];
  scope: PacRuleScope;
  reference: string;
  questions: QuestionDraft[];
  deadlineLabel: string;
  deadlineDay: string;
  deadlineMonth: string;
  deadlineShift: string;
  reviewEvery: string;
  certainty: PacRuleCertainty;
  reviewedOn: string;
};

function draftOf(v: RuleVersion): Draft {
  return {
    title: v.title,
    summary: v.summary ?? '',
    sources: v.sources,
    validFrom: v.validFrom ?? '',
    validTo: v.validTo ?? '',
    fromYear: v.fromYear ? String(v.fromYear) : '',
    toYear: v.toYear ? String(v.toYear) : '',
    territory: v.territory,
    interventionCodes: v.interventionCodes.join(', '),
    conditions: v.conditions,
    exceptions: v.exceptions.map(({ label, when }) => ({ label, when })),
    evidence: v.evidence.join('\n'),
    criticalEvidence: v.criticalEvidence ?? [],
    scope: v.scope ?? 'APPLICATION',
    reference: v.reference ?? '',
    questions: (v.questions ?? []).map(questionDraftOf),
    deadlineLabel: v.deadline ? v.deadline.label : '',
    deadlineDay: v.deadline ? String(v.deadline.day) : '',
    deadlineMonth: v.deadline ? String(v.deadline.month) : '',
    deadlineShift: v.deadline ? String(v.deadline.yearShift) : '0',
    reviewEvery: v.reviewEveryMonths ? String(v.reviewEveryMonths) : '',
    certainty: v.certainty,
    reviewedOn: v.reviewedOn ?? '',
  };
}

const yearOrNull = (v: string) => (v.trim() ? Number(v.trim()) : null);

// --- Fase 5D-1: the questions of a version ---------------------------------------------------------

type QuestionDraft = {
  id: string;
  text: string;
  type: PacQuestionType;
  unit: string;
  /** choice: one answer per line. */
  options: string;
  /** «solo se»: the question it depends on ('' = always) and the answer, as text. */
  showIfQuestion: string;
  showIfValue: string;
};

function showIfText(v: boolean | number | string): string {
  return typeof v === 'boolean' ? (v ? 'sì' : 'no') : String(v);
}

function questionDraftOf(q: PacQuestion): QuestionDraft {
  return {
    id: q.id,
    text: q.text,
    type: q.type,
    unit: q.unit ?? '',
    options: q.options.join('\n'),
    showIfQuestion: q.showIf?.question ?? '',
    showIfValue: q.showIf ? String(q.showIf.equals) : '',
  };
}

function optionsOf(q: QuestionDraft): string[] {
  return [
    ...new Set(
      q.options
        .split('\n')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  ];
}

/** The questions as the server wants them (it checks them again). */
function questionsOf(drafts: QuestionDraft[]): PacQuestion[] {
  return drafts.map((q) => {
    const parent = drafts.find((p) => p.id === q.showIfQuestion);
    let showIf: PacQuestion['showIf'] = null;
    if (parent && q.showIfValue !== '') {
      const equals =
        parent.type === 'boolean'
          ? q.showIfValue === 'true'
          : parent.type === 'number'
            ? Number(q.showIfValue.replace(',', '.'))
            : q.showIfValue;
      showIf = { question: parent.id, equals };
    }
    return {
      id: q.id,
      text: q.text.trim(),
      type: q.type,
      unit: q.type === 'number' && q.unit.trim() ? q.unit.trim() : null,
      options: q.type === 'choice' ? optionsOf(q) : [],
      showIf,
    };
  });
}

/** The first free code, q1…q10. */
function freeQuestionId(drafts: QuestionDraft[]): string | null {
  for (let n = 1; n <= 10; n++) if (!drafts.some((q) => q.id === `q${n}`)) return `q${n}`;
  return null;
}

function VersionEditor({ version, onSaved }: { version: RuleVersion; onSaved: () => unknown }) {
  const { api } = useSession();
  const facts = useFacts();
  const { domain } = useDomain();
  const pac = domain === 'PAC';
  const [d, setD] = useState<Draft>(() => draftOf(version));
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setD((x) => ({ ...x, [key]: value }));
  };
  const evidenceLines = [
    ...new Set(
      d.evidence
        .split('\n')
        .map((e) => e.trim())
        .filter(Boolean),
    ),
  ];
  const save = useMutation({
    mutationFn: () =>
      api(`/platform/pac-rule-versions/${version.id}`, {
        method: 'PATCH',
        body: {
          title: d.title,
          summary: d.summary.trim() || null,
          sources: d.sources
            .filter((s) => s.url?.trim() || s.reference?.trim())
            .map((s) => ({
              url: s.url?.trim() || null,
              reference: s.reference?.trim() || null,
              publishedOn: s.publishedOn || null,
            })),
          validFrom: d.validFrom || null,
          validTo: d.validTo || null,
          fromYear: yearOrNull(d.fromYear),
          toYear: yearOrNull(d.toYear),
          territory: d.territory,
          interventionCodes: d.interventionCodes
            .split(/[,\s]+/)
            .map((c) => c.trim())
            .filter(Boolean),
          conditions: d.conditions,
          exceptions: d.exceptions,
          evidence: evidenceLines,
          criticalEvidence: d.criticalEvidence.filter((e) => evidenceLines.includes(e)),
          scope: d.scope,
          reference: d.reference.trim() || null,
          questions: questionsOf(d.questions),
          reviewEveryMonths: d.reviewEvery ? Number(d.reviewEvery) : null,
          deadline: d.deadlineLabel.trim()
            ? {
                label: d.deadlineLabel.trim(),
                day: Number(d.deadlineDay),
                month: Number(d.deadlineMonth),
                yearShift: pac ? Number(d.deadlineShift) : 0,
              }
            : null,
          certainty: d.certainty,
          reviewedOn: d.reviewedOn || null,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await onSaved();
    },
  });
  // The answers to the questions can be used in the conditions and the exceptions.
  const ready = questionsOf(d.questions).filter(
    (q) => q.text && (q.type !== 'choice' || q.options.length >= 2),
  );
  const catalog = facts.data
    ? { ...facts.data, facts: [...facts.data.facts, ...questionFacts(ready)] }
    : undefined;
  const setQuestion = (i: number, patch: Partial<QuestionDraft>) =>
    set(
      'questions',
      d.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)),
    );
  return (
    <form
      className="card form"
      aria-labelledby="pac-rule-edit"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 id="pac-rule-edit">Bozza della versione {version.version}</h2>
      <label htmlFor="pr-title">Titolo</label>
      <input
        id="pr-title"
        maxLength={200}
        value={d.title}
        onChange={(e) => set('title', e.target.value)}
      />
      <label htmlFor="pr-scope">Ambito</label>
      <select
        id="pr-scope"
        value={d.scope}
        onChange={(e) => set('scope', e.target.value as PacRuleScope)}
      >
        {(
          facts.data?.scopes ??
          PAC_RULE_SCOPES.map((value) => ({
            value,
            label: PAC_RULE_SCOPE_LABELS[value],
          }))
        ).map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      <label htmlFor="pr-reference">Riferimento breve (facoltativo, es. «BCAA 7»)</label>
      <input
        id="pr-reference"
        maxLength={40}
        value={d.reference}
        onChange={(e) => set('reference', e.target.value)}
      />
      <label htmlFor="pr-summary">Testo sintetico</label>
      <textarea
        id="pr-summary"
        rows={3}
        maxLength={4000}
        value={d.summary}
        onChange={(e) => set('summary', e.target.value)}
      />
      <fieldset>
        <legend>Fonti ufficiali (almeno una prima della revisione)</legend>
        {d.sources.map((s, i) => (
          <div key={i} className="row">
            <input
              aria-label={`Estremi della fonte ${i + 1}`}
              placeholder="Estremi dell’atto"
              maxLength={300}
              value={s.reference ?? ''}
              onChange={(e) =>
                set(
                  'sources',
                  d.sources.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)),
                )
              }
            />
            <input
              aria-label={`Link della fonte ${i + 1}`}
              placeholder="https://"
              maxLength={500}
              value={s.url ?? ''}
              onChange={(e) =>
                set(
                  'sources',
                  d.sources.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)),
                )
              }
            />
            <input
              type="date"
              aria-label={`Data di pubblicazione della fonte ${i + 1}`}
              value={s.publishedOn ?? ''}
              onChange={(e) =>
                set(
                  'sources',
                  d.sources.map((x, j) => (j === i ? { ...x, publishedOn: e.target.value } : x)),
                )
              }
            />
            <button
              type="button"
              className="link"
              onClick={() =>
                set(
                  'sources',
                  d.sources.filter((_, j) => j !== i),
                )
              }
            >
              Togli la fonte {i + 1}
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() =>
            set('sources', [...d.sources, { url: null, reference: null, publishedOn: null }])
          }
        >
          Aggiungi una fonte
        </button>
      </fieldset>
      <label htmlFor="pr-from">In vigore dal (facoltativo)</label>
      <input
        id="pr-from"
        type="date"
        value={d.validFrom}
        onChange={(e) => set('validFrom', e.target.value)}
      />
      <label htmlFor="pr-to">In vigore fino al (facoltativo)</label>
      <input
        id="pr-to"
        type="date"
        value={d.validTo}
        onChange={(e) => set('validTo', e.target.value)}
      />
      {pac && (
        <>
          <label htmlFor="pr-fy">Dalla campagna (facoltativo)</label>
          <input
            id="pr-fy"
            inputMode="numeric"
            maxLength={4}
            value={d.fromYear}
            onChange={(e) => set('fromYear', e.target.value)}
          />
          <label htmlFor="pr-ty">Alla campagna (facoltativo)</label>
          <input
            id="pr-ty"
            inputMode="numeric"
            maxLength={4}
            value={d.toYear}
            onChange={(e) => set('toYear', e.target.value)}
          />
        </>
      )}
      <fieldset>
        <legend>Territorio (nessuna regione scelta: tutta Italia)</legend>
        {catalog?.regions.map((r) => (
          <label key={r.value} className="check">
            <input
              type="checkbox"
              checked={d.territory.includes(r.value)}
              onChange={() =>
                set(
                  'territory',
                  d.territory.includes(r.value)
                    ? d.territory.filter((t) => t !== r.value)
                    : [...d.territory, r.value],
                )
              }
            />
            {r.label}
          </label>
        ))}
      </fieldset>
      {pac && (
        <>
          <label htmlFor="pr-codes">
            Interventi del catalogo (codici separati da virgola; vuoto: qualsiasi)
          </label>
          <input
            id="pr-codes"
            value={d.interventionCodes}
            onChange={(e) => set('interventionCodes', e.target.value.toUpperCase())}
          />
        </>
      )}
      <fieldset>
        <legend>Domande all’azienda (facoltative, al massimo 10)</legend>
        <p className="muted">
          Le risposte sono una dichiarazione dell’azienda: le condizioni le leggono come «Risposta
          a…». Una domanda senza risposta lascia la regola «da verificare». Una domanda «solo se» va
          usata insieme a quella da cui dipende.
        </p>
        {d.questions.map((q, i) => {
          const field = `pr-q-${q.id}`;
          const before = d.questions.slice(0, i);
          const parent = before.find((p) => p.id === q.showIfQuestion);
          return (
            <div key={q.id} className="card">
              <label htmlFor={`${field}-text`}>Domanda {q.id}</label>
              <input
                id={`${field}-text`}
                maxLength={300}
                value={q.text}
                onChange={(e) => setQuestion(i, { text: e.target.value })}
              />
              <label htmlFor={`${field}-type`}>Tipo di risposta</label>
              <select
                id={`${field}-type`}
                value={q.type}
                onChange={(e) => setQuestion(i, { type: e.target.value as PacQuestionType })}
              >
                {(Object.keys(PAC_QUESTION_TYPE_LABELS) as PacQuestionType[]).map((t) => (
                  <option key={t} value={t}>
                    {PAC_QUESTION_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              {q.type === 'number' && (
                <>
                  <label htmlFor={`${field}-unit`}>Unità (facoltativa)</label>
                  <input
                    id={`${field}-unit`}
                    maxLength={20}
                    value={q.unit}
                    onChange={(e) => setQuestion(i, { unit: e.target.value })}
                  />
                </>
              )}
              {q.type === 'choice' && (
                <>
                  <label htmlFor={`${field}-options`}>Risposte possibili (una per riga)</label>
                  <textarea
                    id={`${field}-options`}
                    rows={3}
                    value={q.options}
                    onChange={(e) => setQuestion(i, { options: e.target.value })}
                  />
                </>
              )}
              {before.length > 0 && (
                <>
                  <label htmlFor={`${field}-if`}>Solo se</label>
                  <select
                    id={`${field}-if`}
                    value={q.showIfQuestion}
                    onChange={(e) =>
                      setQuestion(i, { showIfQuestion: e.target.value, showIfValue: '' })
                    }
                  >
                    <option value="">Sempre</option>
                    {before.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id}: {p.text || 'senza testo'}
                      </option>
                    ))}
                  </select>
                  {parent && (
                    <>
                      <label htmlFor={`${field}-ifv`}>ha la risposta</label>
                      {parent.type === 'number' ? (
                        <input
                          id={`${field}-ifv`}
                          inputMode="decimal"
                          value={q.showIfValue}
                          onChange={(e) => setQuestion(i, { showIfValue: e.target.value })}
                        />
                      ) : (
                        <select
                          id={`${field}-ifv`}
                          value={q.showIfValue}
                          onChange={(e) => setQuestion(i, { showIfValue: e.target.value })}
                        >
                          <option value="">Scegli…</option>
                          {parent.type === 'boolean' ? (
                            <>
                              <option value="true">Sì</option>
                              <option value="false">No</option>
                            </>
                          ) : (
                            optionsOf(parent).map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))
                          )}
                        </select>
                      )}
                    </>
                  )}
                </>
              )}
              <button
                type="button"
                className="link"
                onClick={() =>
                  set(
                    'questions',
                    d.questions
                      .filter((_, j) => j !== i)
                      .map((x) =>
                        x.showIfQuestion === q.id
                          ? { ...x, showIfQuestion: '', showIfValue: '' }
                          : x,
                      ),
                  )
                }
              >
                Togli la domanda {q.id}
              </button>
            </div>
          );
        })}
        {freeQuestionId(d.questions) && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              set('questions', [
                ...d.questions,
                {
                  id: freeQuestionId(d.questions) ?? 'q1',
                  text: '',
                  type: 'boolean',
                  unit: '',
                  options: '',
                  showIfQuestion: '',
                  showIfValue: '',
                },
              ])
            }
          >
            Aggiungi una domanda
          </button>
        )}
      </fieldset>
      {catalog && (
        <>
          <fieldset>
            <legend>Condizioni</legend>
            <ConditionEditor
              catalog={catalog}
              value={d.conditions}
              onChange={(c) => set('conditions', c)}
              name="Condizioni"
            />
          </fieldset>
          <fieldset>
            <legend>Eccezioni (se una è vera, la regola non si applica)</legend>
            {d.exceptions.map((x, i) => (
              <div key={i} className="card">
                <label htmlFor={`pr-ex-${i}`}>Nome dell’eccezione {i + 1}</label>
                <input
                  id={`pr-ex-${i}`}
                  maxLength={300}
                  value={x.label}
                  onChange={(e) =>
                    set(
                      'exceptions',
                      d.exceptions.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)),
                    )
                  }
                />
                <ConditionEditor
                  catalog={catalog}
                  value={x.when}
                  required
                  name={`Eccezione ${i + 1}`}
                  onChange={(c) =>
                    set(
                      'exceptions',
                      d.exceptions.map((y, j) => (j === i && c ? { ...y, when: c } : y)),
                    )
                  }
                />
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    set(
                      'exceptions',
                      d.exceptions.filter((_, j) => j !== i),
                    )
                  }
                >
                  Togli l’eccezione {i + 1}
                </button>
              </div>
            ))}
            <button
              type="button"
              className="secondary"
              onClick={() =>
                set('exceptions', [
                  ...d.exceptions,
                  { label: '', when: { all: [newLeaf(catalog.facts[0], catalog.ops)] } },
                ])
              }
            >
              Aggiungi un’eccezione
            </button>
          </fieldset>
        </>
      )}
      <label htmlFor="pr-evidence">Evidenze richieste (una per riga)</label>
      <textarea
        id="pr-evidence"
        rows={3}
        value={d.evidence}
        onChange={(e) => set('evidence', e.target.value)}
      />
      {pac && evidenceLines.length > 0 && (
        <fieldset>
          <legend>
            Evidenze critiche (senza un documento verificato la campagna non è «pronta»)
          </legend>
          {evidenceLines.map((e) => (
            <label key={e} className="check">
              <input
                type="checkbox"
                checked={d.criticalEvidence.includes(e)}
                onChange={() =>
                  set(
                    'criticalEvidence',
                    d.criticalEvidence.includes(e)
                      ? d.criticalEvidence.filter((x) => x !== e)
                      : [...d.criticalEvidence, e],
                  )
                }
              />
              {e}
            </label>
          ))}
        </fieldset>
      )}
      <fieldset>
        <legend>Scadenza (facoltativa)</legend>
        <p className="muted">
          {pac
            ? 'Un giorno dell’anno, non una data fissa: vale per ogni campagna della regola. Una proroga è una nuova versione.'
            : 'Un giorno di ogni anno (per esempio il MUD): entra nelle scadenze delle aziende a cui la regola si applica, quando confermano la verifica. Una proroga è una nuova versione.'}
        </p>
        <label htmlFor="pr-deadline-label">Nome della scadenza</label>
        <input
          id="pr-deadline-label"
          maxLength={200}
          placeholder="es. Presentazione della domanda unica"
          value={d.deadlineLabel}
          onChange={(e) => set('deadlineLabel', e.target.value)}
        />
        {d.deadlineLabel.trim() && (
          <>
            <label htmlFor="pr-deadline-day">Giorno</label>
            <input
              id="pr-deadline-day"
              inputMode="numeric"
              maxLength={2}
              value={d.deadlineDay}
              onChange={(e) => set('deadlineDay', e.target.value)}
            />
            <label htmlFor="pr-deadline-month">Mese</label>
            <select
              id="pr-deadline-month"
              value={d.deadlineMonth}
              onChange={(e) => set('deadlineMonth', e.target.value)}
            >
              <option value="">Scegli…</option>
              {MONTHS.map((m, i) => (
                <option key={m} value={String(i + 1)}>
                  {m}
                </option>
              ))}
            </select>
            {pac && (
              <>
                <label htmlFor="pr-deadline-shift">Anno</label>
                <select
                  id="pr-deadline-shift"
                  value={d.deadlineShift}
                  onChange={(e) => set('deadlineShift', e.target.value)}
                >
                  <option value="-1">l’anno prima della campagna</option>
                  <option value="0">l’anno della campagna</option>
                  <option value="1">l’anno dopo la campagna</option>
                </select>
              </>
            )}
          </>
        )}
      </fieldset>
      {pac && (
        <>
          <label htmlFor="pr-review">Verifica periodica dell’azienda (facoltativa)</label>
          <select
            id="pr-review"
            value={d.reviewEvery}
            onChange={(e) => set('reviewEvery', e.target.value)}
          >
            <option value="">Nessuna</option>
            {Array.from({ length: 12 }, (_, n) => n + 1).map((m) => (
              <option key={m} value={String(m)}>
                ogni {m} {m === 1 ? 'mese' : 'mesi'}
              </option>
            ))}
          </select>
          <p className="muted">
            Mentre la regola si applica, l’azienda registra una verifica con questa frequenza: è una
            scadenza interna, non di legge.
          </p>
        </>
      )}
      <label htmlFor="pr-certainty">Certezza</label>
      <select
        id="pr-certainty"
        value={d.certainty}
        onChange={(e) => set('certainty', e.target.value as PacRuleCertainty)}
      >
        {CERTAINTIES.map((c) => (
          <option key={c} value={c}>
            {PAC_CERTAINTY_LABELS[c]}
          </option>
        ))}
      </select>
      <label htmlFor="pr-reviewed">Data dell’ultimo riesame (facoltativa)</label>
      <input
        id="pr-reviewed"
        type="date"
        value={d.reviewedOn}
        onChange={(e) => set('reviewedOn', e.target.value)}
      />
      <button type="submit" disabled={!d.title.trim() || save.isPending}>
        Salva la bozza
      </button>
      {saved && <p role="status">Bozza salvata.</p>}
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}

// --- the condition editor -----------------------------------------------------------------------

type GroupKind = 'all' | 'any' | 'none';
type Group = { kind: GroupKind; children: ConditionNode[] };

function asGroup(node: ConditionNode): Group {
  if ('all' in node) return { kind: 'all', children: node.all };
  if ('any' in node) return { kind: 'any', children: node.any };
  if ('not' in node) {
    const inner = node.not;
    return { kind: 'none', children: 'any' in inner ? inner.any : [inner] };
  }
  return { kind: 'all', children: [node] };
}

function fromGroup(g: Group): ConditionNode {
  if (g.kind === 'all') return { all: g.children };
  if (g.kind === 'any') return { any: g.children };
  return { not: { any: g.children } };
}

const isLeaf = (n: ConditionNode): n is ConditionLeaf => 'fact' in n;

const GROUP_LABELS: Record<GroupKind, string> = {
  all: 'Tutte queste',
  any: 'Almeno una di queste',
  none: 'Nessuna di queste',
};

/** Fase 7A-1: also the requirements of a call for grants (CallsPages.tsx). */
export function ConditionEditor({
  catalog,
  value,
  onChange,
  name,
  required = false,
  emptyText = 'Nessuna condizione: la regola vale sempre.',
}: {
  catalog: FactCatalog;
  value: ConditionNode | null;
  onChange: (v: ConditionNode | null) => void;
  name: string;
  required?: boolean;
  emptyText?: string;
}) {
  if (!value) {
    return (
      <p>
        <span className="muted">{emptyText} </span>
        <button
          type="button"
          className="secondary"
          onClick={() => onChange({ all: [newLeaf(catalog.facts[0], catalog.ops)] })}
        >
          Aggiungi una condizione
        </button>
      </p>
    );
  }
  return (
    <GroupEditor
      catalog={catalog}
      group={asGroup(value)}
      path={name}
      onChange={(g) => onChange(g.children.length === 0 && !required ? null : fromGroup(g))}
    />
  );
}

function GroupEditor({
  catalog,
  group,
  path,
  onChange,
  onRemove,
}: {
  catalog: FactCatalog;
  group: Group;
  path: string;
  onChange: (g: Group) => void;
  onRemove?: () => void;
}) {
  const setChild = (i: number, node: ConditionNode | null) =>
    onChange({
      ...group,
      children: node
        ? group.children.map((c, j) => (j === i ? node : c))
        : group.children.filter((_, j) => j !== i),
    });
  return (
    <div className="card" role="group" aria-label={path}>
      <select
        aria-label={`Tipo di gruppo: ${path}`}
        value={group.kind}
        onChange={(e) => onChange({ ...group, kind: e.target.value as GroupKind })}
      >
        {(Object.keys(GROUP_LABELS) as GroupKind[]).map((k) => (
          <option key={k} value={k}>
            {GROUP_LABELS[k]}
          </option>
        ))}
      </select>
      <ul className="list">
        {group.children.map((child, i) => (
          <li key={i}>
            {isLeaf(child) ? (
              <LeafEditor
                catalog={catalog}
                leaf={child}
                path={`${path}, condizione ${i + 1}`}
                onChange={(l) => setChild(i, l)}
                onRemove={() => setChild(i, null)}
              />
            ) : (
              <GroupEditor
                catalog={catalog}
                group={asGroup(child)}
                path={`${path}, gruppo ${i + 1}`}
                onChange={(g) => setChild(i, g.children.length ? fromGroup(g) : null)}
                onRemove={() => setChild(i, null)}
              />
            )}
          </li>
        ))}
      </ul>
      <span className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() =>
            onChange({
              ...group,
              children: [...group.children, newLeaf(catalog.facts[0], catalog.ops)],
            })
          }
        >
          + condizione
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            onChange({
              ...group,
              children: [...group.children, { any: [newLeaf(catalog.facts[0], catalog.ops)] }],
            })
          }
        >
          + gruppo
        </button>
        {onRemove && (
          <button type="button" className="link" onClick={onRemove}>
            Togli il gruppo
          </button>
        )}
      </span>
    </div>
  );
}

function groupsOf(facts: FactDefinition[]): Array<[string, FactDefinition[]]> {
  const out = new Map<string, FactDefinition[]>();
  for (const f of facts) out.set(f.group, [...(out.get(f.group) ?? []), f]);
  return [...out.entries()];
}

function ValueInput({
  fact,
  op,
  value,
  onChange,
  label,
}: {
  fact: FactDefinition;
  op: ConditionOp;
  value: FactValue | undefined;
  onChange: (v: FactValue) => void;
  label: string;
}) {
  if (op === 'known') return null;
  if (op === 'in' || op === 'hasAny') {
    const chosen = Array.isArray(value) ? value : [];
    if (!fact.options) {
      return (
        <input
          aria-label={label}
          placeholder="codici separati da virgola"
          value={chosen.join(', ')}
          onChange={(e) =>
            onChange(
              e.target.value
                .toUpperCase()
                .split(/[,\s]+/)
                .filter(Boolean),
            )
          }
        />
      );
    }
    return (
      <span role="group" aria-label={label}>
        {fact.options.map((o) => (
          <label key={o.value} className="check">
            <input
              type="checkbox"
              checked={chosen.includes(o.value)}
              onChange={() =>
                onChange(
                  chosen.includes(o.value)
                    ? chosen.filter((c) => c !== o.value)
                    : [...chosen, o.value],
                )
              }
            />
            {o.label}
          </label>
        ))}
      </span>
    );
  }
  if (fact.type === 'number') {
    return (
      <input
        aria-label={label}
        inputMode="decimal"
        value={typeof value === 'number' ? String(value).replace('.', ',') : ''}
        onChange={(e) => {
          const n = Number(e.target.value.replace(',', '.'));
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    );
  }
  if (fact.type === 'boolean') {
    return (
      <select
        aria-label={label}
        value={value === false ? 'no' : 'yes'}
        onChange={(e) => onChange(e.target.value === 'yes')}
      >
        <option value="yes">sì</option>
        <option value="no">no</option>
      </select>
    );
  }
  if (!fact.options) {
    return (
      <input
        aria-label={label}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
      />
    );
  }
  return (
    <select
      aria-label={label}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value)}
    >
      {fact.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function LeafEditor({
  catalog,
  leaf,
  path,
  onChange,
  onRemove,
}: {
  catalog: FactCatalog;
  leaf: ConditionLeaf;
  path: string;
  onChange: (l: ConditionLeaf) => void;
  onRemove: () => void;
}) {
  const fact = catalog.facts.find((f) => f.id === leaf.fact) ?? catalog.facts[0];
  const ops = catalog.ops[fact.type];
  return (
    <span className="row">
      <select
        aria-label={`Dato: ${path}`}
        value={fact.id}
        onChange={(e) => {
          const next = catalog.facts.find((f) => f.id === e.target.value);
          if (next) onChange(newLeaf(next, catalog.ops));
        }}
      >
        {groupsOf(catalog.facts).map(([group, facts]) => (
          <optgroup key={group} label={group}>
            {facts.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
                {f.unit ? ` (${f.unit})` : ''}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <select
        aria-label={`Confronto: ${path}`}
        value={leaf.op}
        onChange={(e) => {
          const op = e.target.value as ConditionOp;
          onChange({ fact: fact.id, op, value: defaultValue(fact, op) });
        }}
      >
        {ops.map((o) => (
          <option key={o} value={o}>
            {OP_LABELS[o]}
          </option>
        ))}
      </select>
      <ValueInput
        fact={fact}
        op={leaf.op}
        value={leaf.value}
        label={`Valore: ${path}`}
        onChange={(value) => onChange({ ...leaf, value })}
      />
      <button type="button" className="link" onClick={onRemove}>
        Togli
      </button>
    </span>
  );
}

// --- states and simulation ----------------------------------------------------------------------

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function StateChange({ version, onDone }: { version: RuleVersion; onDone: () => unknown }) {
  const { api } = useSession();
  const [to, setTo] = useState<RuleVersion['state'] | null>(null);
  const [reason, setReason] = useState('');
  const step = version.next.find((n) => n.state === to);
  const change = useMutation({
    mutationFn: () =>
      api(`/platform/pac-rule-versions/${version.id}/state`, {
        method: 'POST',
        body: { to, reason: reason.trim() || null },
      }),
    onSuccess: async () => {
      setTo(null);
      setReason('');
      await onDone();
    },
  });
  if (version.next.length === 0) return null;
  return (
    <section className="card" aria-labelledby="pac-rule-state">
      <h2 id="pac-rule-state">Stato della versione {version.version}</h2>
      <span className="actions">
        {version.next.map((n) => (
          <button
            key={n.state}
            type="button"
            className={to === n.state ? '' : 'secondary'}
            disabled={!n.allowed}
            onClick={() => setTo(n.state)}
          >
            {n.state === 'PUBLISHED' ? 'Pubblica' : n.label}
          </button>
        ))}
      </span>
      {version.next.some((n) => !n.allowed) && (
        <p className="muted">
          Hai scritto tu questa versione: pubblicarla o respingerla spetta a un’altra persona.
        </p>
      )}
      {step && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate();
          }}
        >
          <label htmlFor="pr-reason">
            {step.reason ? 'Motivo (obbligatorio)' : 'Motivo (facoltativo)'}
          </label>
          <textarea
            id="pr-reason"
            rows={2}
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {step.state === 'PUBLISHED' && (
            <p className="muted">
              I casi campione sono provati di nuovo alla pubblicazione: se un caso si aspetta un
              altro esito, serve il motivo.
            </p>
          )}
          <button type="submit" disabled={(step.reason && !reason.trim()) || change.isPending}>
            Passa a «{step.label}»
          </button>
          {change.isError && <Problem error={change.error} />}
        </form>
      )}
    </section>
  );
}

function SimulationView({ version }: { version: RuleVersion }) {
  const { api } = useSession();
  const [onDate, setOnDate] = useState(todayIso);
  const sim = useQuery({
    queryKey: ['pac-rules', 'simulation', version.id, version.updatedAt, onDate],
    queryFn: () =>
      api<Simulation>(
        `/platform/pac-rule-versions/${version.id}/simulation?onDate=${encodeURIComponent(onDate)}`,
      ),
  });
  return (
    <section aria-labelledby="pac-rule-sim">
      <h2 id="pac-rule-sim">Prova sui casi campione</h2>
      <label htmlFor="pr-sim-date">Data della prova</label>
      <input
        id="pr-sim-date"
        type="date"
        value={onDate}
        onChange={(e) => setOnDate(e.target.value || todayIso())}
      />
      {sim.isError && <Problem error={sim.error} />}
      {sim.data && sim.data.cases.length === 0 && (
        <p className="muted">Nessun caso campione: aggiungili nella pagina delle regole.</p>
      )}
      {sim.data && sim.data.cases.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Caso</th>
              <th>Esito</th>
              <th>
                {sim.data.published
                  ? `Versione pubblicata (${sim.data.published.version})`
                  : 'Versione pubblicata'}
              </th>
              <th>Atteso</th>
              {version.deadline && <th>Scadenza</th>}
            </tr>
          </thead>
          <tbody>
            {sim.data.cases.map((c) => (
              <tr key={c.id}>
                <td data-label="Caso">
                  <details>
                    <summary>{c.name}</summary>
                    <ul className="list">
                      {c.reasons.map((r, i) => (
                        <li key={i}>
                          {r.value === true ? '✓' : r.value === false ? '✗' : '?'} {r.text}
                        </li>
                      ))}
                    </ul>
                    {c.missing.length > 0 && (
                      <p className="muted">Mancano: {c.missing.join(', ')}</p>
                    )}
                  </details>
                </td>
                <td data-label="Esito">
                  {PAC_OUTCOME_LABELS[c.outcome]}
                  {c.changed && <span className="badge warn">cambia</span>}
                </td>
                <td data-label="Versione pubblicata">
                  {c.publishedOutcome ? PAC_OUTCOME_LABELS[c.publishedOutcome] : '—'}
                </td>
                <td data-label="Atteso">
                  {c.expected ? PAC_OUTCOME_LABELS[c.expected] : '—'}
                  {c.mismatch && <span className="badge warn">diverso</span>}
                </td>
                {version.deadline && (
                  <td data-label="Scadenza">{c.dueDate ? italianDate(c.dueDate) : '—'}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// --- sample cases -------------------------------------------------------------------------------

type CaseForm = {
  name: string;
  description: string;
  facts: Facts;
  expected: Record<string, PacOutcome>;
};
const EMPTY_CASE: CaseForm = { name: '', description: '', facts: {}, expected: {} };

function FactInput({
  fact,
  value,
  onChange,
}: {
  fact: FactDefinition;
  value: FactValue | undefined;
  onChange: (v: FactValue | undefined) => void;
}) {
  const id = `case-${fact.id}`;
  const label = `${fact.label}${fact.unit ? ` (${fact.unit})` : ''}`;
  if (fact.type === 'list') {
    if (!fact.options) {
      return (
        <>
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            placeholder="vuoto: non indicato"
            value={Array.isArray(value) ? value.join(', ') : ''}
            onChange={(e) => {
              const codes = e.target.value
                .toUpperCase()
                .split(/[,\s]+/)
                .filter(Boolean);
              onChange(codes.length ? codes : undefined);
            }}
          />
        </>
      );
    }
    const chosen = Array.isArray(value) ? value : null;
    return (
      <fieldset>
        <legend>{label}</legend>
        <label className="check">
          <input
            type="checkbox"
            checked={chosen !== null}
            onChange={() => onChange(chosen === null ? [] : undefined)}
          />
          Indicato
        </label>
        {chosen !== null &&
          fact.options.map((o) => (
            <label key={o.value} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(o.value)}
                onChange={() =>
                  onChange(
                    chosen.includes(o.value)
                      ? chosen.filter((c) => c !== o.value)
                      : [...chosen, o.value],
                  )
                }
              />
              {o.label}
            </label>
          ))}
      </fieldset>
    );
  }
  if (fact.type === 'number') {
    return (
      <>
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          inputMode="decimal"
          placeholder="vuoto: non indicato"
          value={typeof value === 'number' ? String(value).replace('.', ',') : ''}
          onChange={(e) => {
            const raw = e.target.value.trim().replace(',', '.');
            if (!raw) return onChange(undefined);
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(n);
          }}
        />
      </>
    );
  }
  const options =
    fact.type === 'boolean'
      ? [
          { value: 'true', label: 'sì' },
          { value: 'false', label: 'no' },
        ]
      : (fact.options ?? []);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value === undefined || value === null ? '' : String(value)}
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return onChange(undefined);
          onChange(fact.type === 'boolean' ? v === 'true' : v);
        }}
      >
        <option value="">non indicato</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </>
  );
}

function Cases({ rules }: { rules: RuleSummary[] }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const facts = useFacts();
  const [form, setForm] = useState<CaseForm>(EMPTY_CASE);
  const [editing, setEditing] = useState<string | null>(null);
  const { domain, query } = useDomain();
  const cases = useQuery({
    queryKey: ['pac-rules', 'cases', domain],
    queryFn: () => api<RuleCase[]>(`/platform/pac-rule-cases${query}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['pac-rules'] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `/platform/pac-rule-cases/${editing}` : `/platform/pac-rule-cases${query}`, {
        method: editing ? 'PATCH' : 'POST',
        body: {
          name: form.name,
          description: form.description.trim() || null,
          facts: form.facts,
          expected: form.expected,
        },
      }),
    onSuccess: async () => {
      setForm(EMPTY_CASE);
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`/platform/pac-rule-cases/${id}/archive`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const catalog = facts.data;
  const setFact = (id: string, v: FactValue | undefined) =>
    setForm((f) => {
      const next = { ...f.facts };
      if (v === undefined) delete next[id];
      else next[id] = v;
      return { ...f, facts: next };
    });
  return (
    <section aria-labelledby="pac-cases">
      <h2 id="pac-cases">Casi campione</h2>
      <p className="muted">
        Aziende inventate su cui provare le regole prima di pubblicarle: mai i dati di un’azienda
        vera. Un dato lasciato vuoto è «non indicato».
      </p>
      {cases.isError && <Problem error={cases.error} />}
      <ul className="list cards">
        {(cases.data ?? []).map((c) => (
          <li key={c.id} className="card">
            <p>
              <strong>{c.name}</strong>
            </p>
            {c.description && <p>{c.description}</p>}
            <p className="muted">
              {Object.entries(c.facts)
                .map(([id, v]) => {
                  const def = catalog?.facts.find((f) => f.id === id);
                  return `${def?.label ?? id}: ${factValueText(def, v)}`;
                })
                .join(' · ') || 'nessun dato'}
            </p>
            <span className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setEditing(c.id);
                  setForm({
                    name: c.name,
                    description: c.description ?? '',
                    facts: c.facts,
                    expected: c.expected,
                  });
                }}
              >
                Modifica {c.name}
              </button>
              <button
                type="button"
                className="link"
                disabled={archive.isPending}
                onClick={() => archive.mutate(c.id)}
              >
                Archivia {c.name}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {archive.isError && <Problem error={archive.error} />}
      <form
        className="card form"
        aria-labelledby="pac-case-form"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h3 id="pac-case-form">{editing ? 'Modifica il caso' : 'Nuovo caso'}</h3>
        <label htmlFor="case-name">Nome del caso</label>
        <input
          id="case-name"
          maxLength={200}
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        />
        <label htmlFor="case-description">Descrizione (facoltativa)</label>
        <input
          id="case-description"
          maxLength={2000}
          value={form.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
        />
        {catalog &&
          groupsOf(catalog.facts).map(([group, list]) => (
            <fieldset key={group}>
              <legend>{group}</legend>
              {list.map((f) => (
                <FactInput
                  key={f.id}
                  fact={f}
                  value={form.facts[f.id]}
                  onChange={(v) => setFact(f.id, v)}
                />
              ))}
            </fieldset>
          ))}
        {rules.length > 0 && (
          <fieldset>
            <legend>Esito atteso per regola (facoltativo)</legend>
            {rules.map((r) => (
              <span key={r.id}>
                <label htmlFor={`case-exp-${r.code}`}>{r.code}</label>
                <select
                  id={`case-exp-${r.code}`}
                  value={form.expected[r.code] ?? ''}
                  onChange={(e) =>
                    setForm((f) => {
                      const expected = { ...f.expected };
                      if (e.target.value) expected[r.code] = e.target.value as PacOutcome;
                      else delete expected[r.code];
                      return { ...f, expected };
                    })
                  }
                >
                  <option value="">nessuno</option>
                  {OUTCOMES.map((o) => (
                    <option key={o} value={o}>
                      {PAC_OUTCOME_LABELS[o]}
                    </option>
                  ))}
                </select>
              </span>
            ))}
          </fieldset>
        )}
        <span className="actions">
          <button type="submit" disabled={!form.name.trim() || save.isPending}>
            {editing ? 'Salva il caso' : 'Aggiungi il caso'}
          </button>
          {editing && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setEditing(null);
                setForm(EMPTY_CASE);
              }}
            >
              Annulla
            </button>
          )}
        </span>
        {save.isError && <Problem error={save.error} />}
      </form>
    </section>
  );
}
