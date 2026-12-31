'use client';

import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { downloadCsv } from '../lib/csv';
import { fmtDate } from '../lib/types';

interface HistoryRow {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  rateDate: string;
  source: string;
}

const ORDER = ['USD', 'EUR', 'GBP', 'CHF', 'JPY'];
const DAYS = 30;

/** One row per date, one column per currency against MXN; the latest capture of each day wins. */
export function pivot(rows: HistoryRow[]) {
  const mxn = rows.filter((r) => r.toCurrency === 'MXN');
  const currencies = [...new Set(mxn.map((r) => r.fromCurrency))].sort(
    (a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b),
  );
  const byDate = new Map<string, Record<string, string>>();
  for (const r of mxn) {
    const day = byDate.get(r.rateDate) ?? {};
    day[r.fromCurrency] ??= r.rate; // rows come newest first
    byDate.set(r.rateDate, day);
  }
  const dates = [...byDate.keys()].sort().reverse().slice(0, DAYS);
  return { currencies, dates, byDate };
}

export function RateHistory({ refresh }: { refresh: unknown }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<HistoryRow[]>('/official-rates/history').then(setRows, (e) => setError(errorText(e)));
  }, [refresh]);

  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!rows) return null;
  const { currencies, dates, byDate } = pivot(rows);
  if (dates.length === 0) return null;

  return (
    <>
      <div className="cfg-bar">
        <strong>Histórico</strong>
        <span className="cfg-help">últimos {DAYS} días con datos</span>
        <span className="sp" />
        <button
          type="button"
          className="secondary"
          onClick={() =>
            downloadCsv('tipos-de-cambio.csv', [
              ['Fecha', ...currencies.map((c) => `${c}/MXN`)],
              ...dates.map((d) => [d, ...currencies.map((c) => byDate.get(d)?.[c] ?? '')]),
            ])
          }
        >
          Descargar CSV
        </button>
      </div>
      <div className="table-wrap">
        <table aria-label="Histórico de tipos de cambio">
          <thead>
            <tr>
              <th>Fecha</th>
              {currencies.map((c) => (
                <th key={c} className="num">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dates.map((d, i) => (
              <tr key={d}>
                <td>{fmtDate(d)}</td>
                {currencies.map((c) => {
                  const v = byDate.get(d)?.[c];
                  const older = dates.slice(i + 1).find((x) => byDate.get(x)?.[c]);
                  const before = older && byDate.get(older)?.[c];
                  const dir = v && before ? Math.sign(Number(v) - Number(before)) : 0;
                  return (
                    <td key={c} className="num">
                      {v ?? ''}
                      {dir > 0 && (
                        <span className="fx-up" aria-label="subió">
                          {' '}
                          ▲
                        </span>
                      )}
                      {dir < 0 && (
                        <span className="fx-down" aria-label="bajó">
                          {' '}
                          ▼
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
