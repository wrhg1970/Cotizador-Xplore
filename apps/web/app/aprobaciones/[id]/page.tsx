'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../../lib/api';
import {
  fmtDateTime,
  isPicked,
  QUOTE_STATUS_LABEL,
  type QuoteDto,
  type ScenarioDto,
  type TravelRequestDto,
} from '../../lib/types';
import { useMe } from '../../lib/useMe';
import { amount, rate } from '../format';

type Item = ScenarioDto & { preparedBy: string; policy: string };

const FREQUENCY: Record<string, string> = { MONTHLY: 'mensual', BIWEEKLY: 'quincenal', WEEKLY: 'semanal' };
const REJECTED_PREFIX = 'Rechazada: '; // same marker as the API's quotes controller
const CORRECTION_PREFIX = 'En corrección por el autorizador'; // same marker as the API's signatures.ts
const REVOKED_PREFIX = 'Aprobación revocada: ';
const REVISION_PREFIX = 'Revisión solicitada: '; // the requester turned the approved quote down

/** Effective margin over price, after Finance's rounding; null while FX is missing. */
const marginOf = (v: QuoteDto) =>
  v.totals && Number(v.totals.groupPrice) > 0
    ? Number(v.totals.groupMargin) / Number(v.totals.groupPrice)
    : null;
/** Price per student in MXN, only to compare scenarios sold in different currencies. */
const mxnPrice = (v: QuoteDto) =>
  v.saleCurrency === 'MXN' ? v.totals?.pricePerParticipant : v.totals?.pricePerParticipantMxn;
const fx = (v: QuoteDto) =>
  v.saleCurrency !== 'MXN' && v.mxnRate
    ? `${v.mxnRate} (${v.saleCurrency})`
    : v.fxRates.length
      ? v.fxRates.map((f) => `${f.rate} (${f.fromCurrency})`).join('\u2003')
      : '—';
const plan = (v: QuoteDto) =>
  v.paymentPlan
    ? `Inscripción + ${v.paymentPlan.installments} pago(s) (${FREQUENCY[v.paymentPlan.frequency]})`
    : 'Sin plan';
const signed = (x: number, fmt: (n: number) => string) =>
  `${x > 0 ? '+' : x < 0 ? '−' : '+'}${fmt(Math.abs(x))}`;

function Delta({ children }: { children: ReactNode }) {
  return <div className="delta">{children}</div>;
}

/** V2 "Dictaminar": committee comparison of a request's options, then approve / ask changes / reject each one. */
export default function DecisionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const [req, setReq] = useState<TravelRequestDto | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The approved (or sent) scenario; only one per request, so the others can't be approved. */
  const [pickedId, setPickedId] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      Promise.all([api<TravelRequestDto>(`/requests/${id}`), api<Item[]>(`/requests/${id}/scenarios`)]).then(
        ([r, s]) => {
          setReq(r);
          setPickedId(s.find(isPicked)?.id ?? null);
          setItems(s.filter((x) => x.latest.status !== 'DRAFT'));
        },
        (e) => setError(errorText(e)),
      ),
    [id],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  // Same rule as the server (assertReviewer): office approver; signing twice is refused by the API.
  const approver =
    !!req &&
    !!me?.roles.some(
      (r) => r.role === 'SYSTEM_ADMIN' || (r.officeId === req.office.id && r.role === 'APPROVER'),
    );
  /** Already signed in this round (since the last return), so no second signature from the same person. */
  const signedByMe = (v: QuoteDto) => {
    const last = v.reviews.findLastIndex((r) => r.decision === 'RETURNED');
    return v.reviews.slice(last + 1).some((r) => r.decision === 'APPROVED' && r.reviewerId === me?.id);
  };

  async function decide(v: QuoteDto, kind: 'approve' | 'return' | 'revoke' | 'correct') {
    const ask =
      kind === 'approve'
        ? 'Comentario para el registro (opcional):'
        : kind === 'return'
          ? 'Motivo de la devolución (obligatorio):'
          : kind === 'revoke'
            ? 'Motivo para revocar la aprobación (obligatorio):'
            : 'Qué vas a corregir (opcional):';
    const comment = window.prompt(ask)?.trim();
    if (comment === undefined || ((kind === 'return' || kind === 'revoke') && !comment)) return;
    setError(null);
    setNotice(null);
    try {
      const next = await api<QuoteDto>(`/quotes/${v.id}/${kind}`, {
        method: 'POST',
        body: { rowVersion: v.rowVersion, ...(comment ? { comment } : {}) },
      });
      // The approver edits it himself: same version in review, a new one if it was approved.
      if (kind === 'correct') return router.push(`/cotizaciones/${next.id}`);
      // Fully approved (last signature): the request's ficha shows it on top (Will, 2026-11-10).
      if (kind === 'approve' && next.status === 'APPROVED') return router.push(`/solicitudes/${v.requestId}`);
      setNotice(
        kind === 'approve'
          ? `${v.scenarioName} v${v.number}: firma registrada`
          : kind === 'revoke'
            ? `${v.scenarioName} v${v.number}: aprobación revocada; ya puedes aprobar otro escenario`
            : `${v.scenarioName} v${v.number} regresó a cotización`,
      );
      await reload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (error && !items)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!items || !req) return <p className="muted">Cargando…</p>;
  const base = items[0]?.latest;

  return (
    <>
      <p>
        <Link href="/aprobaciones">← Aprobaciones</Link>
      </p>
      <h1>
        Dictamen {req.folio}
        {'\u2003'}
        {req.clientName ? `${req.clientName} — ${req.groupName}` : req.groupName}
      </h1>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!base ? (
        <p className="muted">Esta solicitud no tiene opciones enviadas a autorización.</p>
      ) : (
        <>
          <section className="card" aria-labelledby="comparador">
            <h2 id="comparador" style={{ marginTop: 0 }}>
              Comparador de diferencias destacadas (Δ) para comité de aprobación
            </h2>
            <p className="muted">
              Contrasta de un vistazo el aforo, margen, precio final, tipo de cambio y plan de pagos frente a{' '}
              {items[0]!.name}.
            </p>
            <div className="table-wrap">
              <table className="tray">
                <thead>
                  <tr>
                    <th>Opción / escenario</th>
                    <th className="num">Aforo (Δ)</th>
                    <th className="num">TC aplicado</th>
                    <th className="num">Comisión / margen (Δ)</th>
                    <th className="num">Precio / alumno (Δ)</th>
                    <th className="num">Utilidad total grupo</th>
                    <th>Plan de pagos configurado</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((s, i) => {
                    const v = s.latest;
                    const m = marginOf(v);
                    const bm = marginOf(base);
                    // Same currency as the base: Δ in the course currency; otherwise Δ in MXN.
                    const same = v.saleCurrency === base.saleCurrency;
                    const p = same ? v.totals?.pricePerParticipant : mxnPrice(v);
                    const bp = same ? base.totals?.pricePerParticipant : mxnPrice(base);
                    const dCur = same ? v.saleCurrency : 'MXN';
                    return (
                      <tr key={s.id}>
                        <th scope="row">
                          {s.name}
                          <div className="muted fine">
                            v{v.number}
                            {'\u2003'}
                            {QUOTE_STATUS_LABEL[v.status]}
                          </div>
                        </th>
                        <td className="num">
                          <strong>{v.participants} alum.</strong>
                          {i > 0 && (
                            <Delta>
                              {signed(v.participants - base.participants, String)} vs {items[0]!.name}
                            </Delta>
                          )}
                        </td>
                        <td className="num">{fx(v)}</td>
                        <td className="num ok">
                          {m === null ? '—' : rate(String(m))}
                          {i > 0 && m !== null && bm !== null && (
                            <Delta>{signed((m - bm) * 100, (x) => `${x.toFixed(2)}%`)}</Delta>
                          )}
                        </td>
                        <td className="num strong">
                          {amount(v.totals?.pricePerParticipant, v.saleCurrency)}
                          {v.saleCurrency !== 'MXN' && v.totals?.pricePerParticipantMxn && (
                            <div className="muted fine">
                              ≈ {amount(v.totals.pricePerParticipantMxn, 'MXN')}
                            </div>
                          )}
                          {i > 0 && p && bp && (
                            <Delta>{signed(Number(p) - Number(bp), (x) => amount(String(x), dCur))}</Delta>
                          )}
                        </td>
                        <td className="num ok">
                          {amount(v.totals?.groupMargin, v.saleCurrency)}
                          {v.saleCurrency !== 'MXN' && v.totals?.groupMarginMxn && (
                            <div className="muted fine">≈ {amount(v.totals.groupMarginMxn, 'MXN')}</div>
                          )}
                        </td>
                        <td>{plan(v)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {items.map((s) => {
            const v = s.latest;
            const m = marginOf(v);
            return (
              <section
                key={s.id}
                className={s.id === pickedId ? 'card decision picked' : 'card decision'}
                aria-label={`${s.name} v${v.number}`}
              >
                <div className="decision-head">
                  <div>
                    <div className="muted fine">
                      Versión actual: v{v.number}
                      {'\u2003'}Elaboró: {s.preparedBy} ({req.office.name}){'\u2003'}
                      <strong>{s.policy}</strong>
                    </div>
                    <h2>
                      <Link href={`/cotizaciones/${v.id}`}>{s.name}</Link>: {v.participants} participantes +{' '}
                      {v.chaperones} chaperones — Estado:{' '}
                      <span className="state">{QUOTE_STATUS_LABEL[v.status]}</span>
                      {s.id === pickedId && <span className="picked-tag">✓ Escenario aprobado</span>}
                    </h2>
                    {pickedId && s.id !== pickedId && v.status === 'IN_REVIEW' && (
                      <div className="muted fine">
                        No se puede aprobar: ya hay un escenario aprobado. Revoca esa aprobación para elegir
                        este.
                      </div>
                    )}
                    <div className="muted fine">
                      Precio/alumno: {amount(v.totals?.pricePerParticipant, v.saleCurrency)}
                      {'\u2003'}Total grupo: {amount(v.totals?.groupPrice, v.saleCurrency)}
                      {'\u2003'}Margen: {m === null ? '—' : rate(String(m))}
                    </div>
                  </div>
                  {approver && v.status === 'APPROVED' && (
                    <div className="row">
                      <button className="changes" onClick={() => void decide(v, 'correct')}>
                        Corregir
                      </button>
                      <button className="secondary" onClick={() => void decide(v, 'revoke')}>
                        Revocar aprobación
                      </button>
                    </div>
                  )}
                  {approver && v.status === 'IN_REVIEW' && (
                    <div className="row">
                      {!(pickedId && s.id !== pickedId) && !signedByMe(v) && (
                        <button className="approve" onClick={() => void decide(v, 'approve')}>
                          Aprobar v{v.number}
                        </button>
                      )}
                      <button className="changes" onClick={() => void decide(v, 'correct')}>
                        Corregir
                      </button>
                      <button className="danger" onClick={() => void decide(v, 'return')}>
                        Devolver
                      </button>
                    </div>
                  )}
                </div>
                <h3>Registro de decisiones de aprobación</h3>
                {v.reviews.length === 0 ? (
                  <p className="muted fine">Sin decisiones todavía.</p>
                ) : (
                  <ol className="decision-log">
                    {v.reviews.map((r) => {
                      const rejected = r.decision === 'RETURNED' && r.comment?.startsWith(REJECTED_PREFIX);
                      const revoked = r.decision === 'RETURNED' && r.comment?.startsWith(REVOKED_PREFIX);
                      const revision = r.decision === 'RETURNED' && r.comment?.startsWith(REVISION_PREFIX);
                      const label =
                        r.decision === 'APPROVED'
                          ? 'Aprobar'
                          : rejected
                            ? 'Rechazar'
                            : revoked
                              ? 'Revocar aprobación'
                              : revision
                                ? 'Pidió revisión el solicitante'
                                : r.comment?.startsWith(CORRECTION_PREFIX)
                                  ? 'Corregir'
                                  : 'Devolver';
                      const comment = rejected
                        ? r.comment!.slice(REJECTED_PREFIX.length)
                        : revoked
                          ? r.comment!.slice(REVOKED_PREFIX.length)
                          : revision
                            ? r.comment!.slice(REVISION_PREFIX.length)
                            : r.comment?.startsWith(CORRECTION_PREFIX)
                              ? r.comment.slice(CORRECTION_PREFIX.length).replace(/^: /, '')
                              : r.comment;
                      return (
                        <li key={r.at}>
                          <span>
                            <strong>{label}</strong> (v{v.number}) por <strong>{r.reviewer}</strong>
                            {comment && `\u2003${comment}`}
                          </span>
                          <span className="muted fine">{fmtDateTime(r.at)}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            );
          })}
        </>
      )}
    </>
  );
}
