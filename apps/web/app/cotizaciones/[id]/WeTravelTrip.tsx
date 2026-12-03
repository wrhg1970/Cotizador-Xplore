'use client';

import { useState } from 'react';
import { api, errorText } from '../../lib/api';
import { thousands } from '../../lib/format';
import { fmtDate } from '../../lib/types';

interface TripPreview {
  mode: 'create' | 'update';
  title: string;
  startDate: string;
  endDate: string;
  destination: string;
  currency: string;
  price: number;
  deposit: number | null;
  installments: number;
  maxPeople: number;
  photos: number;
  days: number;
  includes: number;
  excludes: number;
}

/**
 * Will (2026-12-01): once authorized, the super admin or an authorizer creates the trip in WeTravel.
 * Shows what will be sent, then creates it (or updates it when another version was published before).
 */
export function WeTravelTrip({
  versionId,
  tripUrl,
  tripVersionId,
  onSaved,
}: {
  versionId: string;
  tripUrl: string | null;
  tripVersionId: string | null;
  onSaved: (r: { wetravelTripUrl: string; wetravelTripVersionId: string }) => void;
}) {
  const [preview, setPreview] = useState<TripPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const upToDate = tripUrl && tripVersionId === versionId;

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const open = () =>
    run(async () => setPreview(await api<TripPreview>(`/quotes/${versionId}/wetravel/trip`)));
  const save = () =>
    run(async () => {
      const { warning, ...saved } = await api<{
        wetravelTripUrl: string;
        wetravelTripVersionId: string;
        warning: string | null;
      }>(`/quotes/${versionId}/wetravel/trip`, { method: 'POST' });
      onSaved(saved);
      setWarning(warning);
      setPreview(null);
    });

  const n = (x: number) => thousands(x);
  return (
    <>
      {tripUrl && (
        <a className="badge" href={tripUrl} target="_blank" rel="noopener noreferrer">
          ✓ En WeTravel ↗
        </a>
      )}
      {!upToDate && !preview && (
        <button type="button" className="wt" disabled={busy} onClick={() => void open()}>
          {tripUrl ? 'Actualizar en WeTravel' : 'Crear viaje en WeTravel'}
        </button>
      )}
      {warning && <span className="warn-text">{warning}</span>}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      {preview && (
        <div className="wt-preview" role="dialog" aria-label="Viaje en WeTravel">
          <strong>
            {preview.mode === 'update' ? 'Actualizar viaje en WeTravel' : 'Crear viaje en WeTravel'}
          </strong>
          <table className="tray">
            <tbody>
              <tr>
                <td>Nombre</td>
                <td>{preview.title}</td>
              </tr>
              <tr>
                <td>Fechas</td>
                <td>
                  {fmtDate(preview.startDate)} → {fmtDate(preview.endDate)}
                </td>
              </tr>
              <tr>
                <td>Destino</td>
                <td>{preview.destination}</td>
              </tr>
              <tr>
                <td>Precio por estudiante</td>
                <td>
                  <b>
                    {preview.currency} {n(preview.price)}
                  </b>{' '}
                  (sin centavos)
                </td>
              </tr>
              <tr>
                <td>Plan de pagos</td>
                <td>
                  {preview.deposit === null
                    ? 'Pago único'
                    : `Inscripción ${preview.currency} ${n(preview.deposit)} · ${preview.installments} pagos`}
                </td>
              </tr>
              <tr>
                <td>Cupo</td>
                <td>{preview.maxPeople} estudiantes</td>
              </tr>
              <tr>
                <td>Fotos · Itinerario</td>
                <td>
                  {preview.photos} fotos · {preview.days} días
                </td>
              </tr>
              <tr>
                <td>Incluye / No incluye</td>
                <td>
                  {preview.includes} / {preview.excludes} renglones
                </td>
              </tr>
              <tr>
                <td>Visible</td>
                <td>Privado (solo con la liga)</td>
              </tr>
            </tbody>
          </table>
          <small className="muted">
            No se mandan costos, márgenes, comisiones ni conceptos internos. WeTravel publica el viaje en
            cuanto se {preview.mode === 'update' ? 'actualiza' : 'crea'}.
          </small>
          <span className="row">
            <button type="button" className="wt" disabled={busy} onClick={() => void save()}>
              {busy ? 'Enviando…' : preview.mode === 'update' ? 'Actualizar viaje' : 'Crear viaje'}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(null)}>
              Cancelar
            </button>
          </span>
        </div>
      )}
    </>
  );
}
