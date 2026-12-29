'use client';

import { LineIcon, type LineIconName } from '../LineIcon';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { thousands } from '../lib/format';
import {
  fmtDate,
  requestLabel,
  STATUS_LABEL,
  type Stage as StageNo,
  type TravelRequestDto,
} from '../lib/types';
import { can, canSeeQuotes, useMe } from '../lib/useMe';
import { archiveRequest, purgeRequest, unarchiveRequest } from './archive';

/** "Mi trabajo" stage from the API: 1 Solicitada, 2 Por aprobar, 3 Aprobada, 4 Enviada. */
type Row = TravelRequestDto & { scenarios: number; stage: StageNo };

interface Page {
  items: Row[];
  total: number;
  page: number;
  limit: number;
  /** Requests per stage tab with the same search and filters. */
  stageCounts: Record<string, number>;
}

/** V2 tabs; the API filters by `stage`. */
const TABS = [
  ['', 'Todas'],
  ['QUOTING', 'En cotización'],
  ['APPROVAL', 'Por aprobar'],
  ['APPROVED', 'Aprobadas'],
  ['SENT', 'Enviadas / negociación'],
  ['WON', 'Vendidas'],
] as const;
/** Pseudo-tab: archived requests only, where they can be unarchived or purged. */
const ARCHIVED = 'ARCHIVED';

const VIEWS = [
  ['ROWS', 'Filas'],
  ['CARDS', 'Tarjetas'],
  ['KANBAN', 'Kanban'],
] as const;
type View = (typeof VIEWS)[number][0];

/** Process steps (Kanban columns); lost and cancelled requests go to the last one. */
const STEPS = ['Solicitada', 'Por aprobar', 'Aprobada', 'Enviada / negociación', 'Vendida', 'Cerrada'];
const stepOf = (r: Row) =>
  r.status === 'WON'
    ? 5
    : r.status === 'SENT'
      ? 4
      : r.status === 'LOST' || r.status === 'CANCELLED'
        ? 6
        : r.stage;
const stepName = (r: Row) => {
  const n = stepOf(r);
  return n === 6 ? STATUS_LABEL[r.status] : `0${n}. ${STEPS[n - 1]}`;
};
/** One colour per stage (Will, 2026-12-09): gris, ámbar, verde aprobada, azul, verde fuerte vendida, rojo cerrada. */
const stepClass = (r: Row) => `badge step-${stepOf(r)}`;

const LIMIT = 50;

/** Shared by Solicitudes and Cotizaciones (V2 "Administrador de Solicitudes y Propuestas"). */
function Inbox({ basePath, title, subtitle }: InboxProps) {
  const params = useSearchParams();
  const router = useRouter();
  const me = useMe();
  const [data, setData] = useState<Page | null>(null);
  const [offices, setOffices] = useState<{ id: string; code: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(params.get('q') ?? '');
  const assignedToMe = params.get('assignedToMe') === 'true';
  const view: View = VIEWS.some(([k]) => k === params.get('vista')) ? (params.get('vista') as View) : 'ROWS';
  const advanced = !!(params.get('status') || params.get('officeId') || assignedToMe);
  const [showFilters, setShowFilters] = useState(advanced);
  const [tick, setTick] = useState(0);
  const archivedTab = params.get('archived') === 'true';

  useEffect(() => {
    setError(null);
    const query = new URLSearchParams(params);
    query.delete('vista');
    query.set('limit', String(LIMIT));
    // Fast tab or search changes: only the latest answer may land.
    let current = true;
    api<Page>(`/requests?${query.toString()}`).then(
      (d) => current && setData(d),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [params, tick]);

  /** Row actions (archive, unarchive, purge); the list reloads afterwards. */
  async function rowAction(run: typeof archiveRequest, r: Row) {
    setError(null);
    try {
      if (await run(r)) setTick((t) => t + 1);
    } catch (e) {
      setError(errorText(e));
    }
  }
  const manage = (r: Row) =>
    can(me, r.office.id, 'canDelete') ? (run: typeof archiveRequest) => rowAction(run, r) : null;
  useEffect(() => {
    api<typeof offices>('/offices').then(setOffices, () => undefined);
  }, []);

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    // The stage tabs and "Archivadas" are exclusive.
    if (key === 'stage') next.delete('archived');
    if (key === 'archived') next.delete('stage');
    router.push(`${basePath}?${next.toString()}`);
  }

  const page = Number(params.get('page') ?? '1');
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const stage = params.get('stage') ?? '';

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0 }}>{assignedToMe ? 'Mis tareas' : title}</h1>
          <p className="muted" style={{ margin: 0 }}>
            {subtitle}
          </p>
        </div>
        <Link className="button" href="/solicitudes/nueva">
          Nueva solicitud
        </Link>
      </div>

      <section className="card" style={{ marginBottom: 16 }} aria-label="Filtros">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="tabs" role="group" aria-label="Etapa" style={{ margin: 0 }}>
            {TABS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={stage === key && !archivedTab}
                onClick={() => setParam('stage', key)}
              >
                {label}
                {key && data?.stageCounts && !archivedTab ? (
                  <span className="tab-count">{data.stageCounts[key] ?? 0}</span>
                ) : stage === key && !archivedTab && data ? (
                  ` (${data.total})`
                ) : (
                  ''
                )}
              </button>
            ))}
            <button
              key={ARCHIVED}
              type="button"
              aria-pressed={archivedTab}
              onClick={() => setParam('archived', archivedTab ? '' : 'true')}
            >
              Archivadas{archivedTab && data ? ` (${data.total})` : ''}
            </button>
          </div>
          <form
            role="search"
            className="row"
            style={{ alignItems: 'center', gap: 8, flex: '1 1 320px', justifyContent: 'flex-end' }}
            onSubmit={(e) => {
              e.preventDefault();
              setParam('q', q.trim());
            }}
          >
            <input
              type="search"
              aria-label="Buscar"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar folio, colegio o destino…"
              style={{ flex: '1 1 220px', maxWidth: 360 }}
              maxLength={100}
            />
            <button
              type="button"
              className="secondary"
              aria-expanded={showFilters}
              aria-controls="filtros-avanzados"
              onClick={() => setShowFilters(!showFilters)}
            >
              Filtros avanzados
            </button>
          </form>
        </div>
        {showFilters && (
          <div id="filtros-avanzados" className="row" style={{ marginTop: 12 }}>
            <label>
              Estado
              <select value={params.get('status') ?? ''} onChange={(e) => setParam('status', e.target.value)}>
                <option value="">Todos</option>
                {Object.entries(STATUS_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Oficina
              <select
                value={params.get('officeId') ?? ''}
                onChange={(e) => setParam('officeId', e.target.value)}
              >
                <option value="">Todas</option>
                {offices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code}
                    {'\u2003'}
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="row" style={{ alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={assignedToMe}
                onChange={(e) => setParam('assignedToMe', e.target.checked ? 'true' : '')}
              />
              Solo asignadas a mí
            </label>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="expedientes">
        <div
          className="row"
          style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}
        >
          <h2 id="expedientes" style={{ margin: 0 }}>
            Expedientes{data ? ` (${data.total})` : ''}
          </h2>
          <div className="tabs" role="group" aria-label="Vista" style={{ margin: 0 }}>
            {VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => setParam('vista', key === 'ROWS' ? '' : key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {data && data.items.length === 0 && <p className="muted">No hay solicitudes con estos filtros.</p>}
        {data && data.items.length > 0 && view === 'ROWS' && (
          <div className="table-wrap">
            <table className="req-table">
              <thead>
                <tr>
                  <th>Folio</th>
                  <th>Grupo</th>
                  <th>Destino / fechas</th>
                  <th>Responsable</th>
                  <th>Etapa del proceso</th>
                  <th className="num">Esc.</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/solicitudes/${r.id}`}>{r.folio}</Link>
                      <div>
                        <span className="ofc-code">{r.office.code}</span>
                      </div>
                    </td>
                    <td className="req-two">
                      <RowWho r={r} />
                    </td>
                    <td className="req-two">
                      {r.city}, {r.countryCode}
                      {r.dueDate && `\u2003entrega ${fmtDate(r.dueDate).slice(0, -5)}`}
                      <div className="muted">
                        {sameYear(r) ? fmtDate(r.departureDate).slice(0, -5) : fmtDate(r.departureDate)} →{' '}
                        {fmtDate(r.returnDate)}
                      </div>
                    </td>
                    <td>{(r.assignee ?? r.requester).name}</td>
                    <td>
                      <Stage r={r} />
                    </td>
                    <td className="num">{r.scenarios}</td>
                    <td className="req-actions">
                      <Actions r={r} quotes={canSeeQuotes(me, r.office.id)} manage={manage(r)} icons />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.items.length > 0 && view === 'CARDS' && (
          <div className="wcards compact req-cards">
            {data.items.map((r) => (
              <RequestCard key={r.id} r={r} quotes={canSeeQuotes(me, r.office.id)} manage={manage(r)} />
            ))}
          </div>
        )}
        {data && data.items.length > 0 && view === 'KANBAN' && (
          <div
            className="kanban"
            style={{ gridTemplateColumns: `repeat(${STEPS.length}, minmax(250px, 1fr))` }}
          >
            {STEPS.map((name, i) => {
              const col = data.items.filter((r) => stepOf(r) === i + 1);
              return (
                <section key={name} aria-label={`Etapa ${name}`}>
                  <h3>
                    {i < 5 ? `0${i + 1}. ` : ''}
                    {name} <span className="muted">({col.length})</span>
                  </h3>
                  <div className="wcards compact">
                    {col.map((r) => (
                      <RequestCard
                        key={r.id}
                        r={r}
                        quotes={canSeeQuotes(me, r.office.id)}
                        manage={manage(r)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
        {data && pages > 1 && (
          <nav className="row" aria-label="Paginación" style={{ marginTop: 12 }}>
            <button
              className="secondary"
              disabled={page <= 1}
              onClick={() => setParam('page', String(page - 1))}
            >
              Anterior
            </button>
            <span className="muted">
              Página {page} de {pages}
            </span>
            <button
              className="secondary"
              disabled={page >= pages}
              onClick={() => setParam('page', String(page + 1))}
            >
              Siguiente
            </button>
          </nav>
        )}
      </section>
    </>
  );
}

function Who({ r }: { r: Row }) {
  return (
    <>
      <strong>{r.clientName ? `${r.clientName} — ${r.groupName}` : r.groupName}</strong>
      <div className="muted">
        {r.participants} alum.{'\u2003'}
        {r.chaperones} chap.{'\u2003'}
        {r.program ? `${r.program}\u2003` : ''}Solicita: {r.requester.name}
        {r.budget &&
          `\u2003Presupuesto: ${thousands(r.budget.amount)} ${r.budget.currency}${r.budget.basis === 'TOTAL' ? '' : ' por alumno'}`}
      </div>
    </>
  );
}

const sameYear = (r: Row) => r.departureDate?.slice(0, 4) === r.returnDate?.slice(0, 4);

/** Filas: two lines, each cut with "…" (full text on hover); "Solicita" only when it is not the responsible. */
function RowWho({ r }: { r: Row }) {
  const title = r.clientName ? `${r.clientName} — ${r.groupName}` : r.groupName;
  const owner = (r.assignee ?? r.requester).id;
  const detail = [
    `${r.participants} alum.`,
    `${r.chaperones} chap.`,
    r.program,
    r.requester.id !== owner ? `Solicita: ${r.requester.name}` : null,
    r.budget &&
      `${thousands(r.budget.amount)} ${r.budget.currency}${r.budget.basis === 'TOTAL' ? ' total' : '/alum.'}`,
  ]
    .filter(Boolean)
    .join('\u2003');
  return (
    <>
      <strong className="req-cut" title={title}>
        {title}
      </strong>
      <div className="muted req-cut" title={detail}>
        {detail}
      </div>
    </>
  );
}

/** Cotizar and Comparar both land on the request's scenarios (the comparison table lives there). */
type Manage = ((run: typeof archiveRequest) => Promise<void>) | null;

/** Filas show each action as a small icon; Tarjetas as a link with icon (opción B, 2026-12-09). Archivar is icon-only in both. */
const label = (icon: LineIconName, text: string, iconOnly: boolean) =>
  iconOnly
    ? { children: <LineIcon name={icon} />, 'aria-label': text, title: text }
    : {
        children: (
          <>
            <LineIcon name={icon} size={14} />
            {text}
          </>
        ),
      };

function Actions({ r, quotes, manage, icons }: { r: Row; quotes: boolean; manage: Manage; icons?: boolean }) {
  const L = (icon: LineIconName, text: string, iconOnly = !!icons) => label(icon, text, iconOnly);
  // Tarjetas: quiet links instead of filled buttons; Filas keep their icon buttons.
  const kind = (k: string) => (icons ? `${k} req-act` : `req-link${k.includes('danger') ? ' danger' : ''}`);
  if (r.archivedAt)
    return (
      <span className="row" style={{ gap: 6, alignItems: 'center' }}>
        <Link className={kind('button secondary')} href={`/solicitudes/${r.id}`} {...L('eye', 'Ver')} />
        {manage && (
          <>
            <button
              type="button"
              className={kind('secondary')}
              onClick={() => manage(unarchiveRequest)}
              {...L('undo', 'Desarchivar')}
            />
            <button
              type="button"
              className={kind('danger')}
              onClick={() => manage(purgeRequest)}
              {...L('trash', 'Borrar')}
            />
          </>
        )}
      </span>
    );
  const open = r.status === 'SUBMITTED' || r.status === 'QUOTING';
  return (
    <span className="row" style={{ gap: 6, alignItems: 'center' }}>
      {quotes && open && (
        <Link
          className={icons ? 'button secondary req-act' : 'req-link main'}
          href={`/solicitudes/${r.id}#escenarios`}
          {...L('pencil', 'Cotizar')}
        />
      )}
      {r.scenarios > 1 && (
        <Link
          className={kind('button secondary')}
          href={`/solicitudes/${r.id}#escenarios`}
          {...L('columns', 'Comparar')}
        />
      )}
      <Link
        className={kind('button secondary')}
        href={`/solicitudes/${r.id}#archivos`}
        {...L('folder', 'Expediente')}
      />
      {manage && (
        <button
          type="button"
          className={icons ? 'secondary req-act' : 'req-link end'}
          onClick={() => manage(archiveRequest)}
          {...L('archive', 'Archivar', true)}
        />
      )}
    </span>
  );
}

function RequestCard({ r, quotes, manage }: { r: Row; quotes: boolean; manage: Manage }) {
  return (
    <article className="card wcard req-card" aria-label={`${r.folio} ${r.groupName}`}>
      <div className="req-card-top">
        <div className="eyebrow">
          {r.folio}
          {'\u2003'}
          {r.office.code}
          {'\u2003'}Entrega {fmtDate(r.dueDate)}
        </div>
        <span className={stepClass(r)}>{stepName(r)}</span>
      </div>
      <Who r={r} />
      <div className="muted">
        {r.city}, {r.countryCode}
        {'\u2003'}
        {r.participants} + {r.chaperones} chap.{'\u2003'}
        {r.scenarios === 1 ? '1 escenario' : `${r.scenarios} escenarios`}
      </div>
      <div className="foot">
        <Actions r={r} quotes={quotes} manage={manage} />
      </div>
    </article>
  );
}

/** 4-step bar like V2 (Solicitada → Por aprobar → Aprobada → Enviada); closed requests show no bar. */
function Stage({ r }: { r: Row }) {
  const n = Math.min(stepOf(r), 4);
  const closed = stepOf(r) === 6;
  const name = stepName(r);
  const chip = requestLabel(r.status, r.stage);
  return (
    <span className="req-stage">
      {!closed && (
        <span className="stage-bar" role="img" aria-label={`Etapa ${n} de 4`}>
          {[1, 2, 3, 4].map((i) => (
            <span key={i} className={i <= n ? 'on' : undefined} />
          ))}
        </span>
      )}
      <span className={stepClass(r)}>{name}</span>
      {/* The chip only adds something when it differs from the step name (e.g. "En cotización"). */}
      {!name.includes(chip) && (
        <span className={`badge st-${r.status === 'QUOTING' ? `q${r.stage}` : r.status.toLowerCase()}`}>
          {chip}
        </span>
      )}
    </span>
  );
}

interface InboxProps {
  basePath: string;
  title: string;
  subtitle: string;
}

export function RequestInbox(props: InboxProps) {
  return (
    <Suspense fallback={<p className="muted">Cargando…</p>}>
      <Inbox {...props} />
    </Suspense>
  );
}
