'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import type { RequestStatus } from '@ee/contracts';
import { fmtDate, requestLabel, STATUS_LABEL } from '../lib/types';
import { LineIcon, type LineIconName } from '../LineIcon';
import { DEFAULT_OFFICE_VIEW, OfficeFilter, visibleOffices } from '../OfficeFilter';

type TaskKind =
  'SUBMIT_REQUEST' | 'ASSIGN' | 'QUOTE' | 'FIX_QUOTE' | 'APPROVE' | 'ACCEPT' | 'SEND' | 'RECORD_OUTCOME';
type Stage = 1 | 2 | 3 | 4;

interface Task {
  kind: TaskKind;
  requestId: string;
  folio: string;
  groupName: string;
  officeCode: string;
  dueDate: string | null;
  departureDate: string;
  quoteId: string | null;
  quoteLabel: string | null;
}

interface WorkRequest {
  id: string;
  folio: string;
  status: RequestStatus;
  stage: Stage;
  officeCode: string;
  city: string;
  countryCode: string;
  departureDate: string;
  groupName: string;
  clientName: string | null;
  program: string | null;
  participants: number;
  chaperones: number;
  scenarios: number;
  proposalQuoteId: string | null;
  price: { amount: string; currency: string } | null;
  role: 'REQUESTER' | 'ASSIGNEE' | 'COMMERCIAL' | 'SUPPORT';
}

type AlertKind = 'UNQUOTED' | 'REVIEW_PENDING' | 'SENT_NO_ANSWER' | 'PAYMENT_DUE';
interface Alert {
  kind: AlertKind;
  requestId: string;
  folio: string;
  groupName: string;
  quoteId: string | null;
  detail: string;
}
const ALERT_LABEL: Record<AlertKind, string> = {
  UNQUOTED: 'Solicitud sin cotizar',
  REVIEW_PENDING: 'Autorización pendiente',
  SENT_NO_ANSWER: 'Propuesta sin respuesta',
  PAYMENT_DUE: 'Pago por vencer',
};

interface Dashboard {
  alerts: Alert[];
  tasks: Task[];
  offices: { id: string; code: string; name: string; byStatus: Partial<Record<Column, number>> }[];
  requests: WorkRequest[];
}

const TASK_LABEL: Record<TaskKind, string> = {
  SUBMIT_REQUEST: 'Enviar a cotización',
  ASSIGN: 'Asignar cotizador',
  QUOTE: 'Cotizar',
  FIX_QUOTE: 'Corregir cotización devuelta',
  APPROVE: 'Revisar y autorizar cotización',
  ACCEPT: 'Por aceptar',
  SEND: 'Enviar propuesta al colegio',
  RECORD_OUTCOME: 'Registrar respuesta del colegio',
};

const TASK_ICON: Record<TaskKind, LineIconName> = {
  SUBMIT_REQUEST: 'send',
  ASSIGN: 'users',
  QUOTE: 'pencil',
  FIX_QUOTE: 'pencil',
  APPROVE: 'check',
  ACCEPT: 'check',
  SEND: 'send',
  RECORD_OUTCOME: 'award',
};

const TASK_HINT: Record<TaskKind, string> = {
  SUBMIT_REQUEST: 'Completa la solicitud y envíala a cotizar.',
  ASSIGN: 'Asigna un cotizador a esta solicitud.',
  QUOTE: 'Arma los escenarios y manda la cotización a autorizar.',
  FIX_QUOTE: 'La cotización regresó con comentarios; corrígela y reenvíala.',
  APPROVE: 'Revisa la cotización y autorízala o devuélvela.',
  ACCEPT: 'La cotización que solicitaste ya está aprobada; acéptala o pide revisión.',
  SEND: 'La propuesta está autorizada; envíala al colegio.',
  RECORD_OUTCOME: 'Registra si el colegio aceptó o rechazó la propuesta.',
};

const STAGES: { stage: Stage; name: string; about: string; waiting: string }[] = [
  {
    stage: 1,
    name: 'Solicitada',
    about: 'En captura, por asignar o cotizándose.',
    waiting: 'En espera de la cotización.',
  },
  {
    stage: 2,
    name: 'Cotizada',
    about: 'Cotizaciones en revisión o devueltas para corregir.',
    waiting: 'En espera de autorización.',
  },
  {
    stage: 3,
    name: 'Aprobada',
    about: 'Autorizadas y listas para enviar al colegio.',
    waiting: 'Lista para enviarse al colegio.',
  },
  {
    stage: 4,
    name: 'Enviada',
    about: 'Propuestas con el colegio y viajes vendidos.',
    waiting: 'En espera de la respuesta del colegio.',
  },
];

type Filter = 'ALL' | 'MINE' | 'OWNER' | 'SUPPORT';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'ALL', label: 'Todas' },
  { key: 'OWNER', label: 'Mías' },
  { key: 'SUPPORT', label: 'Participando' },
  { key: 'MINE', label: 'Pendientes' },
];
/** The last tab swaps the request list for the office table. */
type Tab = Filter | 'OFFICES';

const money = (p: WorkRequest['price']) =>
  p &&
  `${new Intl.NumberFormat('es-MX', { style: 'currency', currency: p.currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 }).format(Number(p.amount))} ${p.currency} por alumno`;

const needs = (n: number) => (n === 1 ? '1 requiere tu acción' : `${n} requieren tu acción`);

/** Office table columns; the API splits En cotización into Por aprobar and Aprobada. */
type Column = RequestStatus | 'APPROVAL' | 'APPROVED';
// Pipeline order of the EE process; closed states go last.
const STATUSES: Column[] = [
  'DRAFT',
  'SUBMITTED',
  'QUOTING',
  'APPROVAL',
  'APPROVED',
  'SENT',
  'WON',
  'LOST',
  'CANCELLED',
];
const COLUMN_LABEL: Record<Column, string> = {
  ...STATUS_LABEL,
  APPROVAL: 'Por aprobar',
  APPROVED: 'Aprobada',
};
/** Each count opens the same requests in Solicitudes. */
const COLUMN_QUERY: Partial<Record<Column, string>> = {
  QUOTING: 'status=QUOTING&stage=QUOTING',
  APPROVAL: 'stage=APPROVAL',
  APPROVED: 'stage=APPROVED',
};
/** By default offices only show up while they have requests in Borrador, Por asignar or En cotización (incl. its steps). */
const ACTIVE: Column[] = ['DRAFT', 'SUBMITTED', 'QUOTING', 'APPROVAL', 'APPROVED'];

/** Won ÷ (won + lost): only proposals the client already answered count. */
const conversion = (s: Partial<Record<RequestStatus, number>>) => {
  const won = s.WON ?? 0;
  const answered = won + (s.LOST ?? 0);
  return answered ? `${Math.round((won / answered) * 100)}%` : '—';
};

// Estilo A (Will, 2026-12-07): the title names the page, the date sits under it.
const today = () => {
  const d = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  return d.charAt(0).toUpperCase() + d.slice(1);
};

// "Por aceptar" opens the client proposal: requesters who don't see costs can open that one.
const taskHref = (t: Task) =>
  t.kind === 'ACCEPT'
    ? `/cotizaciones/${t.quoteId}/propuesta`
    : t.quoteId
      ? `/cotizaciones/${t.quoteId}`
      : `/solicitudes/${t.requestId}`;

function WorkCard({ r, tasks }: { r: WorkRequest; tasks: Task[] }) {
  const stage = STAGES[r.stage - 1]!;
  return (
    <article className="card wcard" aria-label={`${r.folio} ${r.groupName}`}>
      <div className="eyebrow">
        {r.folio}
        {'\u2003'}
        {r.officeCode}
        {'\u2003'}
        {r.city}, {r.countryCode}
        {'\u2003'}
        {fmtDate(r.departureDate)}
      </div>
      <h3>{r.clientName ? `${r.clientName} — ${r.groupName}` : r.groupName}</h3>
      <div className="muted">
        {[r.program, `${r.participants} alum. + ${r.chaperones} chap.`, money(r.price)]
          .filter(Boolean)
          .join('\u2003')}
      </div>
      <div className="stagebar">
        <span>
          Etapa actual: 0{r.stage}. {stage.name}
        </span>
        <span className="badge">{requestLabel(r.status, r.stage)}</span>
      </div>
      <div className="foot">
        <span className="muted">{r.scenarios === 1 ? '1 escenario' : `${r.scenarios} escenarios`}</span>
        <span className="row">
          {r.proposalQuoteId && (
            <a
              className="button secondary"
              href={`/cotizaciones/${r.proposalQuoteId}/propuesta`}
              target="_blank"
              rel="noopener"
            >
              Ver propuesta ↗
            </a>
          )}
          {tasks.map((t) => (
            <Link key={`${t.kind}-${t.quoteId ?? ''}`} className="button" href={taskHref(t)}>
              {TASK_LABEL[t.kind]}
              {t.quoteLabel ? ` (${t.quoteLabel})` : ''}
            </Link>
          ))}
          {!tasks.length && (
            <Link className="button secondary" href={`/solicitudes/${r.id}`}>
              {r.status === 'WON' ? 'Ver cierre y plan de pagos' : 'Ver solicitud'}
            </Link>
          )}
        </span>
      </div>
    </article>
  );
}

/** Filas (opción A, Will 2026-12-09): one row per request with its stage, the next step in words and one link. */
function WorkTable({ rows, tasksOf }: { rows: WorkRequest[]; tasksOf: (id: string) => Task[] }) {
  return (
    <div className="card table-wrap work-table">
      <table>
        <colgroup>
          <col className="c-grp" />
          <col className="c-dest" />
          <col className="c-st" />
          <col />
          <col className="c-go" />
        </colgroup>
        <thead>
          <tr>
            <th>Grupo</th>
            <th>Destino</th>
            <th>Etapa</th>
            <th>Qué sigue</th>
            <th>
              <span className="sr-only">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tasks = tasksOf(r.id);
            const stage = STAGES[r.stage - 1]!;
            const won = r.status === 'WON';
            const group = r.clientName ? `${r.clientName}, ${r.groupName}` : r.groupName;
            const next = tasks.length ? TASK_HINT[tasks[0]!.kind] : won ? 'Viaje vendido.' : stage.waiting;
            return (
              <tr key={r.id} aria-label={`${r.folio} ${r.groupName}`}>
                <td>
                  <strong className="cut" title={group}>
                    {group}
                  </strong>
                  <div className="sub">
                    <span>{r.folio}</span>
                    <span>
                      {r.participants} alum. + {r.chaperones} chap.
                    </span>
                    {r.price && <span>{money(r.price)}</span>}
                  </div>
                </td>
                <td>
                  {r.city}, {r.countryCode}
                  <div className="sub">Sale {fmtDate(r.departureDate)}</div>
                </td>
                <td>
                  <span className={`badge step-${won ? 5 : r.stage}`}>{won ? 'Vendida' : stage.name}</span>
                </td>
                <td className={tasks.length ? 'need' : 'muted'}>
                  <span className="cut" title={next}>
                    {next}
                  </span>
                </td>
                <td className="go">
                  {tasks.map((t) => {
                    const text = `${TASK_LABEL[t.kind]}${t.quoteLabel ? ` (${t.quoteLabel})` : ''}`;
                    return (
                      <Link
                        key={`${t.kind}-${t.quoteId ?? ''}`}
                        className="act main"
                        href={taskHref(t)}
                        aria-label={text}
                        title={text}
                      >
                        <LineIcon name={TASK_ICON[t.kind]} />
                      </Link>
                    );
                  })}
                  {r.proposalQuoteId && (
                    <a
                      className="act"
                      href={`/cotizaciones/${r.proposalQuoteId}/propuesta`}
                      target="_blank"
                      rel="noopener"
                      aria-label="Ver propuesta"
                      title="Ver propuesta"
                    >
                      <LineIcon name="eye" />
                    </a>
                  )}
                  <Link
                    className="act"
                    href={`/solicitudes/${r.id}`}
                    aria-label={won ? 'Ver cierre y plan de pagos' : 'Ver solicitud'}
                    title={won ? 'Ver cierre y plan de pagos' : 'Ver solicitud'}
                  >
                    <LineIcon name="folder" />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type View = 'ROWS' | 'COMPACT' | 'KANBAN';

/** "Inicio" opens it as a list, "Mi Dashboard" as the Kanban board. */
export function WorkPage({ initialView }: { initialView: View }) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [filter, setFilter] = useState<Tab>('ALL');
  const [view, setView] = useState<View>(initialView);
  const [query, setQuery] = useState('');
  const [officeView, setOfficeView] = useState(DEFAULT_OFFICE_VIEW);

  const tasksOf = (id: string) => data?.tasks.filter((t) => t.requestId === id) ?? [];
  const PASSES: Record<Filter, (r: WorkRequest) => boolean> = {
    ALL: () => true,
    MINE: (r) => tasksOf(r.id).length > 0,
    OWNER: (r) => r.role !== 'SUPPORT',
    SUPPORT: (r) => r.role === 'SUPPORT',
  };
  const activeOffices = visibleOffices(data?.offices ?? [], officeView, (o) =>
    ACTIVE.some((s) => o.byStatus[s]),
  );
  const q = query.trim().toLowerCase();
  const shown = (data?.requests ?? [])
    .filter(filter === 'OFFICES' ? () => false : PASSES[filter])
    .filter(
      (r) =>
        !q ||
        [
          r.folio,
          r.clientName,
          r.groupName,
          r.city,
          r.countryCode,
          ...tasksOf(r.id).map((t) => TASK_LABEL[t.kind]),
        ]
          .join(' ')
          .toLowerCase()
          .includes(q),
    );

  useEffect(() => {
    api<Dashboard>('/dashboard').then(setData, (e) => setError(errorText(e)));
  }, []);

  return (
    <>
      <div className="row greeting" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>{initialView === 'KANBAN' ? 'Mi dashboard' : 'Inicio'}</h1>
          {data && (
            <p>
              {today()}.{' '}
              {data.tasks.length === 0 ? (
                'No tienes pendientes por ahora.'
              ) : (
                <>
                  Tienes{' '}
                  <strong>
                    {data.tasks.length === 1 ? '1 pendiente' : `${data.tasks.length} pendientes`}
                  </strong>{' '}
                  en tus solicitudes.
                </>
              )}
            </p>
          )}
        </div>
        <Link className="button" href="/solicitudes/nueva">
          <LineIcon name="plus" size={14} />
          Nueva solicitud
        </Link>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && data.alerts.length > 0 && (
        <section className="card" aria-labelledby="alertas" style={{ marginBottom: 16 }}>
          <h2 id="alertas" style={{ marginTop: 0 }}>
            Atrasados ({data.alerts.length})
          </h2>
          <ul>
            {data.alerts.map((a, i) => (
              <li key={`${a.kind}-${a.requestId}-${i}`}>
                <strong>{ALERT_LABEL[a.kind]}</strong>
                {'\u2003'}
                <Link href={a.quoteId ? `/cotizaciones/${a.quoteId}` : `/solicitudes/${a.requestId}`}>
                  {a.folio} {a.groupName}
                </Link>{' '}
                <span className="muted">
                  {'\u2003'}
                  {a.detail}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && (
        <>
          <section className="card stages" aria-label="Etapas">
            {STAGES.map((s) => {
              const inStage = data.requests.filter((r) => r.stage === s.stage);
              const due = inStage.filter((r) => tasksOf(r.id).length).length;
              return (
                <div key={s.stage} className="stage" title={s.about}>
                  <h2>{s.name}</h2>
                  <div className="count">{inStage.length}</div>
                  <div className={due ? 'due' : 'clear'}>{due ? needs(due) : 'Al día en esta etapa'}</div>
                </div>
              );
            })}
          </section>
          <section aria-labelledby="pendientes" style={{ marginBottom: 16 }}>
            <h2 id="pendientes" hidden>
              Mis solicitudes
            </h2>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="tabs" role="group" aria-label="Filtro" style={{ margin: 0 }}>
                {FILTERS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    aria-pressed={filter === f.key}
                    onClick={() => setFilter(f.key)}
                  >
                    {f.label} ({data.requests.filter(PASSES[f.key]).length})
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={filter === 'OFFICES'}
                  onClick={() => setFilter('OFFICES')}
                >
                  Por oficina
                </button>
              </div>
              {filter !== 'OFFICES' && (
                <div className="seg" role="group" aria-label="Vista">
                  {(
                    [
                      ['ROWS', 'Filas'],
                      ['COMPACT', 'Tarjetas comprimidas'],
                      ['KANBAN', 'Tablero por etapa'],
                    ] as const
                  ).map(([key, label]) => (
                    <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {filter === 'OFFICES' ? (
              officeTable()
            ) : (
              <>
                <input
                  type="search"
                  aria-label="Buscar"
                  placeholder="Buscar folio, colegio, destino o tarea…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  style={{ width: '100%', margin: '12px 0' }}
                />
                {shown.length === 0 ? (
                  <p className="muted">
                    {data.requests.length
                      ? 'Nada coincide con el filtro.'
                      : 'No tienes solicitudes abiertas.'}
                  </p>
                ) : view === 'KANBAN' ? (
                  <div className="kanban">
                    {STAGES.map((s) => {
                      const col = shown.filter((r) => r.stage === s.stage);
                      return (
                        <section key={s.stage} aria-label={`Etapa ${s.name}`}>
                          <h3>
                            0{s.stage}. {s.name} <span className="muted">({col.length})</span>
                          </h3>
                          <div className="wcards compact">
                            {col.map((r) => (
                              <WorkCard key={r.id} r={r} tasks={tasksOf(r.id)} />
                            ))}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                ) : view === 'ROWS' ? (
                  <WorkTable rows={shown} tasksOf={tasksOf} />
                ) : (
                  <div className="wcards compact">
                    {shown.map((r) => (
                      <WorkCard key={r.id} r={r} tasks={tasksOf(r.id)} />
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </>
  );

  /** Called, not rendered as a component, so the picker keeps focus across renders. */
  function officeTable() {
    if (!data) return null;
    return (
      <section className="card" aria-labelledby="oficinas" style={{ marginTop: 12 }}>
        <OfficeFilter
          id="oficinas"
          title="Solicitudes por oficina"
          offices={data.offices}
          value={officeView}
          onChange={setOfficeView}
        />
        <div className="table-wrap">
          <table className="office-table">
            <thead>
              <tr>
                <th>Oficina</th>
                {STATUSES.map((s) => (
                  <th key={s} className="num">
                    {COLUMN_LABEL[s]}
                  </th>
                ))}
                <th className="num">Conversión</th>
              </tr>
            </thead>
            <tbody>
              {activeOffices.length === 0 && (
                <tr>
                  <td colSpan={STATUSES.length + 2} className="muted">
                    Ninguna oficina tiene solicitudes en Borrador, Por asignar o En cotización.
                  </td>
                </tr>
              )}
              {activeOffices.map((o) => (
                <tr key={o.id}>
                  <th scope="row">
                    <span className="ofc-code">{o.code}</span> {o.name}
                  </th>
                  {STATUSES.map((s) => (
                    <td key={s} className={o.byStatus[s] ? 'num' : 'num zero'}>
                      {o.byStatus[s] ? (
                        <Link
                          className="count"
                          href={`/solicitudes?${COLUMN_QUERY[s] ?? `status=${s}`}&officeId=${o.id}`}
                        >
                          {o.byStatus[s]}
                        </Link>
                      ) : (
                        0
                      )}
                    </td>
                  ))}
                  <td className="num">{conversion(o.byStatus)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }
}
