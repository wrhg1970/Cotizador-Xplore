'use client';

import { type FormEvent, useState } from 'react';
import { api, errorText } from '../lib/api';
import { ACTION_LABEL, type ScenarioDto } from '../lib/types';
import { describe, type TimelineData } from '../cotizaciones/[id]/Timeline';

const SHOWN = 8;
const shortFmt = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Compact log beside the scenario comparison (Will, 2026-12-03): latest moves, by scenario, plus a comment box. */
export function ScenarioLog({
  requestId,
  items,
  data,
  onCommented,
}: {
  requestId: string;
  items: ScenarioDto[];
  /** The request's timeline, loaded once by the page so this list and the Bitácora tab stay in step. */
  data: TimelineData | null;
  onCommented: () => Promise<void>;
}) {
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Version events point at a version; scenario create/duplicate point at the request with scenarioId in detail.
  const scenarioOf = new Map(
    items.flatMap((s) => [[s.id, s.name] as const, ...s.versions.map((v) => [v.id, s.name] as const)]),
  );
  const field = (d: unknown, k: string) =>
    d && typeof d === 'object' && typeof (d as Record<string, unknown>)[k] === 'string'
      ? String((d as Record<string, unknown>)[k])
      : '';
  const rows = data
    ? [
        ...data.events
          .filter((e) => e.action !== 'request.commented')
          .map((e) => ({
            id: e.id,
            at: e.at,
            tag:
              scenarioOf.get(e.entityId ?? '') ??
              scenarioOf.get(field(e.detail, 'scenarioId')) ??
              'Solicitud',
            title: ACTION_LABEL[e.action] ?? e.action,
            detail: scenarioOf.has(field(e.detail, 'from'))
              ? `de ${scenarioOf.get(field(e.detail, 'from'))}`
              : describe(e.detail),
            actor: e.actor?.name ?? 'Proceso automático',
          })),
        ...data.comments.map((c) => ({
          id: c.id,
          at: c.createdAt,
          tag: 'Solicitud',
          title: 'Comentario',
          detail: c.body,
          actor: c.author.name,
        })),
      ].sort((a, b) => b.at.localeCompare(a.at))
    : [];
  const shown = rows.filter((r) => !filter || r.tag === filter).slice(0, SHOWN);

  async function comment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = String(new FormData(form).get('body') ?? '').trim();
    if (!body) return;
    setError(null);
    try {
      await api(`/requests/${requestId}/comments`, { method: 'POST', body: { body } });
      form.reset();
      await onCommented();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <aside className="esc-log" aria-labelledby="esc-log">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 id="esc-log">
          Bitácora <small className="muted">últimos movimientos</small>
        </h3>
        <a href="#bitacora">Ver completa</a>
      </div>
      <div className="esc-log-chips" role="group" aria-label="Filtrar bitácora">
        {['', ...items.map((s) => s.name), 'Solicitud'].map((f) => (
          <button key={f || 'todo'} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f || 'Todo'}
          </button>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!data ? (
        <p className="muted">Cargando…</p>
      ) : shown.length === 0 ? (
        <p className="muted">Sin movimientos.</p>
      ) : (
        <ol>
          {shown.map((r) => (
            <li key={r.id}>
              <time className="muted">{shortFmt.format(new Date(r.at))}</time>
              <div>
                <span className="esc-log-tag">{r.tag}</span> <strong>{r.title}</strong>
                {r.detail && (
                  <p className="clamp1" title={r.detail}>
                    {r.detail}
                  </p>
                )}
                <small className="muted esc-log-actor">{r.actor}</small>
              </div>
            </li>
          ))}
        </ol>
      )}
      <form onSubmit={(e) => void comment(e)} className="esc-log-form">
        <input
          name="body"
          maxLength={2000}
          required
          placeholder="Escribe un comentario…"
          aria-label="Comentario"
        />
        <button className="secondary">Comentar</button>
      </form>
    </aside>
  );
}
