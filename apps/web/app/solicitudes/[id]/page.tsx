'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { RequestStatus } from '@ee/contracts';
import { api, errorText } from '../../lib/api';
import {
  ACTION_LABEL,
  fmtDate,
  fmtDateTime,
  requestLabel,
  type Stage,
  type TravelRequestDto,
} from '../../lib/types';
import { can, canExportXlsx, canSeeQuotes, isOfficeAdmin, useMe } from '../../lib/useMe';
import { type ProposalRow, Proposals } from '../Proposals';
import { RequestFactRows, RequestNotes } from '../RequestFacts';
import { RequestFiles } from '../RequestFiles';
import { RequestTeam } from '../RequestTeam';
import { WeTravelPayments } from '../WeTravelPayments';
import { Scenarios } from '../Scenarios';
import type { TimelineData } from '../../cotizaciones/[id]/Timeline';
import { ApprovedQuote } from '../ApprovedQuote';
import { archiveRequest, purgeRequest, unarchiveRequest } from '../archive';

type Tab = 'escenarios' | 'datos' | 'equipo' | 'documentos' | 'bitacora';
/** Old in-page anchors (#escenarios, #archivos…) keep working by opening the tab that holds them. */
const HASH_TAB: Record<string, Tab> = {
  escenarios: 'escenarios',
  propuestas: 'escenarios',
  datos: 'datos',
  equipo: 'equipo',
  archivos: 'documentos',
  documentos: 'documentos',
  comentarios: 'bitacora',
  historial: 'bitacora',
  bitacora: 'bitacora',
};

/** The path a request follows, as Will reads it; lost and cancelled requests show only their status. */
const STEPS = ['Solicitada', 'En cotización', 'Por aprobar', 'Aprobada', 'Enviada', 'Vendida'];
const stepIndex = (status: RequestStatus, stage?: Stage): number | null =>
  status === 'LOST' || status === 'CANCELLED'
    ? null
    : status === 'WON'
      ? 5
      : status === 'SENT'
        ? 4
        : status === 'QUOTING'
          ? (stage ?? 1)
          : 0;

interface Quoter {
  id: string;
  name: string;
}

export default function RequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const [r, setR] = useState<TravelRequestDto | null>(null);
  const [tl, setTl] = useState<TimelineData | null>(null);
  const [quoters, setQuoters] = useState<Quoter[]>([]);
  const [proposals, setProposals] = useState<ProposalRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab | null>(null);
  const router = useRouter();

  useEffect(() => {
    const fromHash = () => {
      const t = HASH_TAB[window.location.hash.slice(1)];
      if (t) setTab(t);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);

  const reload = useCallback(async () => {
    try {
      const [req, timeline] = await Promise.all([
        api<TravelRequestDto>(`/requests/${id}`),
        api<TimelineData>(`/requests/${id}/timeline`),
      ]);
      setR(req);
      setTl(timeline);
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const admin = !!r && isOfficeAdmin(me, r.office.id);
  useEffect(() => {
    if (admin && r) api<Quoter[]>(`/offices/${r.office.id}/quoters`).then(setQuoters, () => undefined);
  }, [admin, r]);

  const answered = r?.status === 'SENT' || r?.status === 'WON';
  useEffect(() => {
    if (answered) api<ProposalRow[]>(`/requests/${id}/proposals`).then(setProposals, () => undefined);
  }, [answered, id]);

  async function act(path: string, body: object) {
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      setR(
        await api<TravelRequestDto>(`/requests/${r.id}/${path}`, {
          method: 'POST',
          body: { ...body, version: r.version },
        }),
      );
      await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Archive, unarchive or purge; a purged request has no page left, so go to the archive list. */
  async function archiveAction(run: typeof archiveRequest, purged = false) {
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await run(r))) return;
      if (purged) router.push('/cotizaciones?archived=true');
      else await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function wetravel() {
    if (!r?.wonVersionId) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/quotes/${r.wonVersionId}/wetravel`, { method: 'POST' });
      await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function paymentReminder() {
    if (!r) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const sent = await api<{ number: number; dueDate: string }>(`/requests/${r.id}/payment-reminder`, {
        method: 'POST',
      });
      setNotice(`Recordatorio del pago ${sent.number} (vence ${fmtDate(sent.dueDate)}) enviado al colegio`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function comment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = String(new FormData(form).get('body') ?? '').trim();
    if (!body) return;
    try {
      await api(`/requests/${id}/comments`, { method: 'POST', body: { body } });
      form.reset();
      await reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (!r) return error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>;

  const isRequester = me?.id === r.requester.id;
  const archived = !!r.archivedAt;
  const canArchive = can(me, r.office.id, 'canDelete');
  const editable = !archived && ['DRAFT', 'SUBMITTED', 'QUOTING'].includes(r.status);
  const canEdit =
    editable && can(me, r.office.id, 'canEdit') && (isRequester || admin || me?.id === r.assignee?.id);
  const canSubmit = editable && r.status === 'DRAFT' && (isRequester || admin);
  const canAssign = editable && admin && (r.status === 'SUBMITTED' || r.status === 'QUOTING');
  const canCancel = !archived && canArchive && !['WON', 'LOST', 'CANCELLED'].includes(r.status);
  const canRecordOutcome = !archived && r.status === 'SENT' && (admin || me?.id === r.assignee?.id);
  const sent = proposals.filter((p) => p.sent);
  const winner = proposals.find((p) => p.versionId === r.wonVersionId);
  const quotes = canSeeQuotes(me, r.office.id);
  const step = stepIndex(r.status, r.stage);
  const comments = tl?.comments.length ?? 0;
  const tabs: [Tab, string][] = [
    ...(r.status !== 'DRAFT' ? [['escenarios', quotes ? 'Escenarios' : 'Propuestas'] as [Tab, string]] : []),
    ['datos', 'Datos del viaje'],
    ['equipo', 'Equipo'],
    ['documentos', 'Documentos'],
    ['bitacora', comments ? `Bitácora (${comments})` : 'Bitácora'],
  ];
  const assignForm = (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        void act('assign', { assigneeId: String(new FormData(e.currentTarget).get('assigneeId')) });
      }}
    >
      <label>
        Cotizador
        <select name="assigneeId" required defaultValue={r.assignee?.id ?? ''}>
          <option value="" disabled>
            Selecciona…
          </option>
          {quoters.map((q) => (
            <option key={q.id} value={q.id}>
              {q.name}
            </option>
          ))}
        </select>
      </label>
      <button disabled={busy}>{r.assignee ? 'Reasignar' : 'Asignar'}</button>
    </form>
  );
  const hasMore = (canAssign && !!r.assignee) || canArchive || canCancel;
  const current = tabs.some(([t]) => t === tab) ? tab! : tabs[0]![0];
  // Panels stay mounted (hidden) so forms keep what was typed when switching tabs.
  const panel = (t: Tab) => ({
    id: `panel-${t}`,
    role: 'tabpanel',
    'aria-labelledby': `tab-${t}`,
    hidden: current !== t,
  });

  return (
    <div className="ficha">
      <div className="ficha-head">
        <div className="row ficha-title">
          <h1 style={{ margin: 0 }}>
            {r.folio}
            {'\u2003'}
            {r.groupName}
          </h1>
          <span className={`badge st-${r.status === 'QUOTING' ? `q${r.stage}` : r.status.toLowerCase()}`}>
            {requestLabel(r.status, r.stage)}
            {archived ? '\u2003Archivada' : ''}
          </span>
        </div>
        <div className="row ficha-acts">
          {canEdit && (
            <Link className="button secondary" href={`/solicitudes/${r.id}/editar`}>
              Editar
            </Link>
          )}
          {canSubmit && (
            <button disabled={busy} onClick={() => act('submit', {})}>
              Enviar a cotización
            </button>
          )}
          {/* The first assignment is the next step, so it stays in sight; reassigning goes under "Más". */}
          {canAssign && !r.assignee && assignForm}
          {hasMore && (
            <details className="cfg-more ficha-more">
              <summary className="button secondary">⋯ Más</summary>
              <div className="card">
                {canAssign && r.assignee && assignForm}
                {canArchive && !archived && (
                  <button className="secondary" disabled={busy} onClick={() => archiveAction(archiveRequest)}>
                    Archivar
                  </button>
                )}
                {canArchive && archived && (
                  <>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => archiveAction(unarchiveRequest)}
                    >
                      Desarchivar
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => archiveAction(purgeRequest, true)}
                    >
                      Borrar definitivamente
                    </button>
                  </>
                )}
                {canCancel && (
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() => {
                      const reason = window.prompt('Motivo de la cancelación (obligatorio):')?.trim();
                      if (reason) void act('cancel', { reason });
                    }}
                  >
                    Cancelar solicitud
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      </div>
      <p className="muted ficha-sum">
        <span>
          <b>
            {r.city}, {r.countryCode}
          </b>
        </span>
        <span>
          <b>
            {fmtDate(r.departureDate)} – {fmtDate(r.returnDate)}
          </b>
        </span>
        <span>
          <b>{r.participants}</b> part{'\u2003'}
          {r.chaperones} chap{'\u2003'}
          {r.staff} staff
        </span>
        <span>{r.office.name}</span>
        <span>
          Cotiza: <b>{r.assignee?.name ?? 'sin asignar'}</b>
        </span>
        <span>Solicita: {r.requester.name}</span>
        <span>
          Límite: <b>{fmtDate(r.dueDate)}</b>
        </span>
      </p>
      {step !== null && (
        <ol className="stepper" aria-label="Avance de la solicitud">
          {STEPS.map((name, i) => (
            <li
              key={name}
              className={i < step ? 'done' : i === step ? 'current' : undefined}
              aria-current={i === step ? 'step' : undefined}
            >
              {i < step ? '✓ ' : ''}
              {name}
            </li>
          ))}
        </ol>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {archived && (
        <p className="legend" role="status">
          Archivada el {fmtDateTime(r.archivedAt!)}: no aparece en listas, tableros ni avisos y no se puede
          modificar. Desarchívala para seguir trabajando o bórrala definitivamente.
        </p>
      )}

      {canRecordOutcome && (
        <form
          className="row"
          style={{ marginBottom: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act('outcome', {
              outcome: 'WON',
              versionId: String(new FormData(e.currentTarget).get('versionId')),
            });
          }}
        >
          <label>
            Propuesta vendida
            {/* Remount once proposals load so the single sent option is preselected. */}
            <select
              key={sent.length}
              name="versionId"
              required
              defaultValue={sent.length === 1 ? sent[0]!.versionId : ''}
            >
              <option value="" disabled>
                Selecciona…
              </option>
              {sent.map((p) => (
                <option key={p.versionId} value={p.versionId}>
                  {p.scenarioName} <span className="ver">v{p.number}</span>
                </option>
              ))}
            </select>
          </label>
          <button disabled={busy}>Vendida</button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              const reason = window.prompt('¿Por qué no aceptó el cliente? (obligatorio)')?.trim();
              if (reason) void act('outcome', { outcome: 'LOST', reason });
            }}
          >
            Perdida
          </button>
        </form>
      )}

      {quotes && ['QUOTING', 'SENT', 'WON', 'LOST'].includes(r.status) && (
        <ApprovedQuote
          key={r.version}
          requestId={r.id}
          requestStatus={r.status}
          canExport={canExportXlsx(me, r.office.id)}
        />
      )}

      {(r.status === 'WON' || r.lostReason || r.cancelReason) && (
        <section className="card" aria-label="Resultado">
          <dl className="facts">
            {r.status === 'WON' && (
              <>
                <dt>Propuesta vendida</dt>
                <dd>{winner ? `${winner.scenarioName} v${winner.number}` : 'Registrada'}</dd>
                <dt>Liga de pago WeTravel</dt>
                <dd>
                  {r.wetravelUrl ? (
                    <a href={r.wetravelUrl} target="_blank" rel="noopener noreferrer">
                      {r.wetravelUrl}
                    </a>
                  ) : admin || me?.id === r.assignee?.id ? (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void wetravel()}
                    >
                      Crear liga de pago en WeTravel
                    </button>
                  ) : (
                    'Sin crear'
                  )}
                </dd>
                {(admin || me?.id === r.assignee?.id || me?.id === r.requester.id) && (
                  <>
                    <dt>Recordatorio de pago</dt>
                    <dd>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void paymentReminder()}
                      >
                        Enviar recordatorio de pago al colegio
                      </button>{' '}
                      <small className="muted">También sale solo, días antes de cada pago.</small>
                    </dd>
                  </>
                )}
                <dt>Saldos en WeTravel</dt>
                <dd>
                  <WeTravelPayments requestId={r.id} />
                </dd>
              </>
            )}
            {r.lostReason && (
              <>
                <dt>Motivo (perdida)</dt>
                <dd>{r.lostReason}</dd>
              </>
            )}
            {r.cancelReason && (
              <>
                <dt>Motivo de cancelación</dt>
                <dd>{r.cancelReason}</dd>
              </>
            )}
          </dl>
        </section>
      )}

      <div role="tablist" aria-label="Secciones de la solicitud" className="tabs">
        {tabs.map(([t, label], i) => (
          <button
            key={t}
            id={`tab-${t}`}
            role="tab"
            aria-selected={current === t}
            aria-controls={`panel-${t}`}
            tabIndex={current === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              if (!step) return;
              const next = tabs[(i + step + tabs.length) % tabs.length]![0];
              setTab(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {r.status !== 'DRAFT' && (
        <div {...panel('escenarios')}>
          {quotes ? (
            <Scenarios
              requestId={r.id}
              officeId={r.office.id}
              wonVersionId={r.wonVersionId}
              timeline={tl}
              onCommented={reload}
              canWork={
                r.status === 'QUOTING' &&
                can(me, r.office.id, 'canEdit') &&
                (admin || me?.id === r.assignee?.id)
              }
            />
          ) : (
            <Proposals requestId={r.id} />
          )}
        </div>
      )}

      <div {...panel('datos')}>
        <section className="card" aria-labelledby="datos">
          <h2 id="datos" style={{ marginTop: 0 }}>
            Datos
          </h2>
          <dl className="facts">
            <RequestFactRows r={r} />
          </dl>
          <RequestNotes r={r} />
        </section>
      </div>

      <div {...panel('equipo')}>
        <div className="card">
          <RequestTeam
            requestId={r.id}
            canManage={
              !['WON', 'LOST', 'CANCELLED'].includes(r.status) && (r.requester.id === me?.id || admin)
            }
          />
        </div>
      </div>
      <div {...panel('documentos')}>
        <div className="card">
          <RequestFiles
            requestId={r.id}
            canUpload={r.status !== 'CANCELLED' && can(me, r.office.id, 'canEdit')}
            canDeleteAny={can(me, r.office.id, 'canDelete')}
            meId={me?.id}
          />
        </div>
      </div>

      <div {...panel('bitacora')}>
        <section aria-labelledby="comentarios">
          <h2 id="comentarios">Comentarios</h2>
          {tl?.comments.length === 0 && <p className="muted">Sin comentarios.</p>}
          <ol className="timeline">
            {tl?.comments.map((c) => (
              <li key={c.id}>
                <strong>{c.author.name}</strong> <span className="muted">{fmtDateTime(c.createdAt)}</span>
                <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{c.body}</p>
              </li>
            ))}
          </ol>
          <form onSubmit={comment} className="row" style={{ marginTop: 8 }}>
            <label style={{ flex: 1 }}>
              Nuevo comentario
              <textarea name="body" maxLength={2000} required />
            </label>
            <button>Comentar</button>
          </form>
        </section>

        <section aria-labelledby="historial">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 id="historial">Historial</h2>
            {me?.roles.some((x) => ['OFFICE_ADMIN', 'AUDITOR', 'SYSTEM_ADMIN'].includes(x.role)) && (
              <Link href={`/bitacora?requestId=${r.id}`}>Bitácora detallada (incluye cotizaciones)</Link>
            )}
          </div>
          <ol className="timeline">
            {tl?.events.map((e, i) => (
              <li key={i}>
                {ACTION_LABEL[e.action] ?? e.action}
                {'\u2003'}
                {e.actor?.name ?? 'Sistema'} <span className="muted">{fmtDateTime(e.at)}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
