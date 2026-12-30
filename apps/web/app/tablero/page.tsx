'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { fmtDate } from '../lib/types';
import { canExportXlsx, useMe } from '../lib/useMe';
import { DEFAULT_OFFICE_VIEW, OfficeFilter, visibleOffices } from '../OfficeFilter';
import { FichaTabs } from '../Ficha';
import { type CohortRow, DX_TABS, type DxTab, Panel } from './Panel';

interface Bucket {
  requests: number;
  open: number;
  won: number;
  lost: number;
  cancelled: number;
  wonStudents: number;
  wonAmount: Record<string, string>;
  conversion: number | null;
}
interface Executive {
  period: { from: string; to: string };
  totals: Bucket;
  funnel: { stage: 1 | 2 | 3 | 4; count: number }[];
  /** Every office in scope; `active` = requests in Borrador, Por asignar or En cotización today. */
  byOffice: (Bucket & { id: string; code: string; name: string; active: number })[];
  monthly: (Bucket & { month: string })[];
  upcoming: {
    id: string;
    folio: string;
    groupName: string;
    officeCode: string;
    departureDate: string;
    participants: number;
    chaperones: number;
  }[];
  goals: {
    year: number;
    offices: {
      id: string;
      code: string;
      name: string;
      goalMxn: string;
      wonMxn: string;
      progress: number | null;
      withoutRate: number;
    }[];
  };
  requests: CohortRow[];
}
interface Office {
  id: string;
  code: string;
  name: string;
}

const amounts = (a: Record<string, string>) =>
  Object.entries(a)
    .map(
      ([c, x]) =>
        `${new Intl.NumberFormat('es-MX', { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 }).format(Number(x))} ${c}`,
    )
    .join('\u2003') || '—';
const pct = (x: number | null) => (x === null ? '—' : `${x}%`);
// Display only: the API keeps the exact decimal.
const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

/** V2 executive dashboard: cohort of requests created in the period, client prices only. */
export default function ExecutivePage() {
  const me = useMe();
  const canExport = !!me?.roles.some((r) => canExportXlsx(me, r.officeId));
  const [offices, setOffices] = useState<Office[]>([]);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<Executive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [officeView, setOfficeView] = useState(DEFAULT_OFFICE_VIEW);
  const [tab, setTab] = useState<DxTab>('resumen');

  useEffect(() => {
    api<Office[]>('/offices').then(setOffices, () => undefined);
  }, []);
  useEffect(() => {
    setError(null);
    api<Executive>(`/dashboard/executive${query}`).then(setData, (e) => setError(errorText(e)));
  }, [query]);

  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const p = new URLSearchParams();
    for (const k of ['officeId', 'from', 'to']) if (f.get(k)) p.set(k, String(f.get(k)));
    setQuery(p.size ? `?${p}` : '');
  }

  /** Plain navigation: same-origin download carries the session cookie. Empty fields use the server's defaults. */
  function download(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const p = new URLSearchParams();
    for (const k of ['officeId', 'from', 'to']) if (f.get(k)) p.set(k, String(f.get(k)));
    window.location.assign(`/api/v1/reports/financial.xlsx${p.size ? `?${p}` : ''}`);
  }

  const t = data?.totals;
  const activeIds = new Set(data?.byOffice.filter((o) => o.active > 0).map((o) => o.id));
  const shownOffices = visibleOffices(data?.byOffice ?? [], officeView, (o) => activeIds.has(o.id));
  const shownGoals = visibleOffices(data?.goals.offices ?? [], officeView, (o) => activeIds.has(o.id));
  const noOffices = (
    <tr>
      <td colSpan={7} className="muted">
        {officeView.officeId
          ? 'Sin datos para esta oficina.'
          : 'Ninguna oficina tiene solicitudes en Borrador, Por asignar o En cotización.'}
      </td>
    </tr>
  );

  return (
    <>
      <div className="dx-head">
        <div>
          <h1 style={{ marginBottom: 4 }}>Dashboard ejecutivo</h1>
          <p className="muted" style={{ margin: 0 }}>
            Panel comercial y financiero de las solicitudes creadas en el periodo, sin borradores
          </p>
        </div>
        <Link className="button" href="/solicitudes/nueva">
          + Nueva solicitud
        </Link>
      </div>
      <form className="row card" onSubmit={apply} style={{ margin: '16px 0' }}>
        <label>
          Oficina
          <select name="officeId" defaultValue="">
            <option value="">Todas las de mi alcance</option>
            {offices.map((o) => (
              <option key={o.id} value={o.id}>
                {o.code}
                {'\u2003'}
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Creadas desde
          <input name="from" type="date" defaultValue={data?.period.from} key={`f${data?.period.from}`} />
        </label>
        <label>
          hasta
          <input name="to" type="date" defaultValue={data?.period.to} key={`t${data?.period.to}`} />
        </label>
        <button className="secondary">Aplicar</button>
      </form>
      {canExport && (
        <details className="card" style={{ marginBottom: 16 }}>
          <summary>Reporte financiero (uso interno, con costos y comisión)</summary>
          <form className="row" onSubmit={download} style={{ marginTop: 8 }}>
            <label>
              Oficina
              <select name="officeId" defaultValue="">
                <option value="">Todas las que puedo exportar</option>
                {offices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code}
                    {'\u2003'}
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Salidas desde
              <input name="from" type="date" />
            </label>
            <label>
              Salidas hasta
              <input name="to" type="date" />
            </label>
            <button className="secondary">Descargar Excel</button>
          </form>
          <p className="muted">Viajes vendidos por fecha de salida; si no eliges fechas, el año en curso.</p>
        </details>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && t && (
        <>
          <FichaTabs tabs={DX_TABS} tab={tab} onTab={setTab} label="Secciones del dashboard" />
          <Panel rows={data.requests} to={data.period.to} tab={tab} onTab={setTab} />
          {tab === 'tendencia' && (
            <div className="dx-two">
              <div className="card stage">
                <div className="eyebrow">Monto vendido (precio al cliente)</div>
                <div className="count">{amounts(t.wonAmount)}</div>
                <div className="muted">
                  {t.won} vendidas{'\u2003'}
                  {t.wonStudents} alumnos. Cada moneda por separado; no se convierten tipos de cambio.
                </div>
              </div>
              <section className="card" aria-labelledby="salidas">
                <h2 id="salidas" style={{ marginTop: 0 }}>
                  Salidas vendidas en 60 días
                </h2>
                {data.upcoming.length === 0 ? (
                  <p className="muted">Ninguna.</p>
                ) : (
                  <ol className="timeline">
                    {data.upcoming.map((u) => (
                      <li key={u.id}>
                        <strong>{fmtDate(u.departureDate)}</strong>
                        {'\u2003'}
                        <Link href={`/solicitudes/${u.id}`}>{u.folio}</Link>
                        {'\u2003'}
                        {u.groupName}
                        {'\u2003'}
                        {u.officeCode} {'\u2003'}
                        {u.participants} alum. + {u.chaperones} chap.
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          )}

          {tab === 'oficinas' && data.goals.offices.length > 0 && (
            <section className="card" aria-labelledby="metas" style={{ marginTop: 16 }}>
              <OfficeFilter
                id="metas"
                title={`Meta anual ${data.goals.year}`}
                offices={data.byOffice}
                value={officeView}
                onChange={setOfficeView}
              />
              <div className="table-wrap">
                <table className="office-table">
                  <thead>
                    <tr>
                      <th>Oficina</th>
                      <th className="num">Meta (MXN)</th>
                      <th className="num">Vendido (MXN)</th>
                      <th>Avance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownGoals.length === 0 && noOffices}
                    {shownGoals.map((o) => (
                      <tr key={o.id}>
                        <th scope="row">
                          <span className="ofc-code">{o.code}</span> {o.name}
                        </th>
                        <td className="num">{mxn.format(Number(o.goalMxn))}</td>
                        <td className="num">
                          {mxn.format(Number(o.wonMxn))}
                          {o.withoutRate > 0 && (
                            <div className="muted">+ {o.withoutRate} sin tipo de cambio a MXN</div>
                          )}
                        </td>
                        <td>
                          <div className="goal-bar">
                            <span
                              className="track"
                              role="progressbar"
                              aria-label={`Avance ${o.code}`}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.min(100, o.progress ?? 0)}
                            >
                              <span
                                className={(o.progress ?? 0) >= 100 ? 'fill done' : 'fill'}
                                style={{ width: `${Math.min(100, o.progress ?? 0)}%` }}
                              />
                            </span>
                            <strong>{o.progress === null ? '—' : `${o.progress}%`}</strong>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {tab === 'oficinas' && (
            <section className="card" aria-labelledby="por-oficina" style={{ marginTop: 16 }}>
              <OfficeFilter
                id="por-oficina"
                title="Por oficina"
                offices={data.byOffice}
                value={officeView}
                onChange={setOfficeView}
              />
              <div className="table-wrap">
                <table className="office-table">
                  <thead>
                    <tr>
                      <th>Oficina</th>
                      <th className="num">Solicitudes</th>
                      <th className="num">Abiertas</th>
                      <th className="num">Vendidas</th>
                      <th className="num">Perdidas</th>
                      <th className="num">Conversión</th>
                      <th>Monto vendido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownOffices.length === 0 && noOffices}
                    {shownOffices.map((o) => (
                      <tr key={o.id}>
                        <th scope="row">
                          <span className="ofc-code">{o.code}</span> {o.name}
                        </th>
                        <td className="num">{o.requests}</td>
                        <td className={o.open ? 'num' : 'num zero'}>{o.open}</td>
                        <td className={o.won ? 'num' : 'num zero'}>{o.won}</td>
                        <td className={o.lost ? 'num' : 'num zero'}>{o.lost}</td>
                        <td className="num">{pct(o.conversion)}</td>
                        <td>{amounts(o.wonAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}
