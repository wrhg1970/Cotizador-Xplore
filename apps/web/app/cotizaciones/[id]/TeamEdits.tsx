'use client';

import type { TeamEdit } from '@ee/contracts';
import { thousands } from '../../lib/format';

const FIELD = { description: 'nombre', quantity: 'cantidad', unitCost: 'costo', currency: 'moneda' } as const;
const when = (at: string) => new Date(at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
const count = (n: number, verb: string) => (n ? [`${verb} ${n} ${n === 1 ? 'concepto' : 'conceptos'}`] : []);

/** Will (2026-12-03): who on the commercial team changed the sheet, what, and the quoter's "Aceptar cambios". */
export function TeamEditsBanner({
  edits,
  canAccept,
  onAccept,
}: {
  edits: TeamEdit[];
  canAccept: boolean;
  onAccept: () => void;
}) {
  if (!edits.length) return null;
  const names = [...new Set(edits.map((e) => e.byName))].join(', ');
  const last = edits
    .map((e) => e.at)
    .sort()
    .at(-1)!;
  const n = (k: TeamEdit['kind']) => edits.filter((e) => e.kind === k).length;
  const parts = [
    ...count(n('CHANGED'), 'cambió'),
    ...count(n('ADDED'), 'agregó'),
    ...count(n('REMOVED'), 'quitó'),
  ];
  return (
    <div className="team-banner" role="status">
      <span className="grow">
        <b>{names}</b> {parts.join(', ')}
        {'\u2003'}
        {when(last)}
      </span>
      <details>
        <summary className="button secondary small">Ver cambios</summary>
        <table aria-label="Cambios del equipo comercial">
          <tbody>
            {edits.map((e, i) => (
              <tr key={i}>
                <td>
                  {e.kind === 'ADDED' ? 'Nuevo' : e.kind === 'REMOVED' ? 'Quitado' : 'Cambió'}:{' '}
                  {e.description}
                </td>
                <td className="muted">
                  {Object.entries(e.from)
                    .map(([f, v]) => `${FIELD[f as keyof typeof FIELD]} antes ${thousands(v)}`)
                    .join('\u2003')}
                </td>
                <td className="muted">
                  {e.byName}, {when(e.at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {canAccept && (
        <button type="button" className="small" onClick={onAccept}>
          Aceptar cambios
        </button>
      )}
    </div>
  );
}
