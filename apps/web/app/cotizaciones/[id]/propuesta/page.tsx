'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, errorText } from '../../../lib/api';
import { type Proposal, ProposalView } from './ProposalView';

/** Set only for whoever requested the quote while it is approved and not yet sent (Will, 2026-12-01). */
type RequesterStep = { accepted: boolean; rowVersion: number } | null;

/** Client-facing proposal, safe to share (no costs). Unauthorized versions carry the pending legend. */
export default function ProposalPage() {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<(Proposal & { requesterStep: RequesterStep }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api<typeof p>(`/quotes/${id}/proposal`).then(setP, (e) => setError(errorText(e)));
  useEffect(() => {
    void load();
  }, [id]);

  const step = p?.requesterStep;
  const act = async (action: 'accept' | 'request-review', comment?: string) => {
    if (!step) return;
    setError(null);
    try {
      await api(`/quotes/${id}/${action}`, {
        method: 'POST',
        body: { rowVersion: step.rowVersion, comment },
      });
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const requestReview = () => {
    const comment = window
      .prompt('Motivo para pedir revisión (obligatorio). Regresa a los autorizadores:')
      ?.trim();
    if (comment) void act('request-review', comment);
  };

  if (!p) return error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>;
  return (
    <>
      {step && (
        <div
          className="auth-strip no-print"
          role="status"
          aria-label="Aceptación"
          style={{ marginBottom: 12 }}
        >
          <strong>Aprobada</strong>
          <span className="last">
            {step.accepted ? (
              'Ya la aceptaste; el cotizador puede enviarla al colegio.'
            ) : (
              <b className="warn-text">Falta tu aceptación antes de enviarla al colegio</b>
            )}
          </span>
          {!step.accepted && (
            <span className="row">
              <button type="button" onClick={() => void act('accept')}>
                ✓ Aceptar
              </button>
              <button type="button" className="secondary" onClick={requestReview}>
                Solicitar revisión
              </button>
            </span>
          )}
          {error && <span className="error">{error}</span>}
        </div>
      )}
      <ProposalView
        p={p}
        coverSrc={`/api/v1/quotes/${id}/proposal/cover`}
        actions={<Link href={`/solicitudes/${p.request.id}`}>← Volver a la solicitud</Link>}
      />
    </>
  );
}
