import {
  calculateQuote,
  D,
  dec,
  marginForPrice,
  QuoteEngineError,
  type QuoteInput,
  roundMoney,
  syncChaperoneLines,
} from '@ee/quote-engine';
import { thousands } from '../../lib/format';
import type { QuoteDto } from '../../lib/types';

const money = (x: InstanceType<typeof D>) => roundMoney(x, 2).toFixed(2);

export type Preview =
  | {
      ok: true;
      cost: string;
      price: string;
      group: string;
      margin: string;
      marginEach: string;
      pct: string;
      mxn: string | null;
      lineTotals: string[];
      byCategory: Record<string, string>;
      /** SubTotal 2: cost the % comisión applies to (no plane ticket). */
      programCost: string;
      /** Avión in sale currency; null without one. */
      flight: {
        added: boolean;
        currency: string;
        tickets: number;
        groupCost: string;
        cost: string;
        price: string;
        margin: string;
      } | null;
      /** Engine input with the effective margin, for what-if tables (volume, sensitivity). */
      input: QuoteInput;
    }
  | { ok: false; reason: string };

/**
 * Unsaved figures with the same engine the API runs (packages/quote-engine), so the bar matches
 * "Guardar y calcular" to the cent. A typed final price derives the % like the server does.
 */
export function preview(d: QuoteDto, marginPct: string, targetPrice: string, byPrice: boolean): Preview {
  try {
    const input: QuoteInput = {
      saleCurrency: d.saleCurrency,
      participants: d.participants,
      chaperones: d.chaperones,
      staff: d.staff,
      // Same 6 decimals the editor saves (fromPct in page.tsx).
      targetMarginRate: dec(marginPct.trim() || '0')
        .div(100)
        .toDecimalPlaces(6),
      // Same chaperone seguro/kit/transfer copy the server applies on save.
      lines: syncChaperoneLines(d.lines).map((l) => ({
        category: l.category,
        description: l.description,
        quantity: dec(l.quantity || '0'),
        unitCost: dec(l.unitCost || '0'),
        currency: l.currency,
      })),
      fxRates: Object.fromEntries(
        d.fxRates.filter((f) => f.rate).map((f) => [f.fromCurrency, dec(f.rate)] as const),
      ),
      mxnRate: d.saleCurrency !== 'MXN' && d.mxnRate ? dec(d.mxnRate) : null,
      studentsPerFreePlace: d.freeCourseByRatio ? d.studentsPerFreePlace : null,
      freePlaceBenefit: d.freePlaceBenefit,
      flight: d.flight && {
        ...d.flight,
        netCost: dec(d.flight.netCost || '0'),
        finalPrice: dec(d.flight.finalPrice || '0'),
      },
    };
    if (!d.participants) return { ok: false, reason: 'Captura el número de estudiantes' };
    let r = calculateQuote(input);
    if (byPrice && /^[1-9]\d*$/.test(targetPrice.trim())) {
      input.targetMarginRate = marginForPrice(r, new D(targetPrice.trim()));
      r = calculateQuote(input);
    }
    return {
      ok: true,
      cost: money(r.costPerParticipant),
      price: money(r.pricePerParticipant),
      group: money(r.groupPrice),
      margin: money(r.groupMargin),
      marginEach: money(r.marginPerParticipant),
      pct: r.pricePerParticipant.isZero()
        ? '0'
        : String(Number(r.marginPerParticipant.div(r.pricePerParticipant).mul(100).toFixed(2))),
      mxn: r.pricePerParticipantMxn && money(r.pricePerParticipantMxn),
      lineTotals: r.lineTotals.map(money),
      byCategory: Object.fromEntries(Object.entries(r.byCategory).map(([k, v]) => [k, money(v)])),
      programCost: money(r.programCostPerParticipant),
      flight: r.flight && {
        added: r.flight.added,
        currency: r.flight.currency,
        tickets: r.flight.tickets,
        groupCost: money(r.flight.groupCost),
        cost: money(r.flight.costPerParticipant),
        price: money(r.flight.pricePerParticipant),
        margin: money(r.flight.marginPerParticipant),
      },
      input,
    };
  } catch (e) {
    if (!(e instanceof QuoteEngineError)) throw e;
    return {
      ok: false,
      reason:
        e.code === 'INVALID_AMOUNT'
          ? 'Hay una cantidad o costo con formato inválido (usa punto decimal)'
          : e.code === 'RATE_OUT_OF_RANGE'
            ? 'El % de comisión debe ser menor que 100 y el precio mayor que el costo'
            : e.message,
    };
  }
}

/** Course and plane parts of the price per student and of the group total (plane is added without commission). */
export function priceSplit(p: Extract<Preview, { ok: true }>) {
  const flight = new D(p.flight?.added ? p.flight.price : '0');
  const flightGroup = flight.mul(p.input.participants);
  return {
    course: money(new D(p.price).minus(flight)),
    courseGroup: money(new D(p.group).minus(flightGroup)),
    flightGroup: money(flightGroup),
  };
}

/**
 * Active scenario bar, pinned to the top: live figures from the same engine and, for whoever edits,
 * the unsaved state and the save button. The scenario chips live in the scenario bar above.
 */
export function TotalsBar({
  p,
  currency,
  dirty,
  saving,
  error,
  onSave,
}: {
  p: Preview;
  currency: string;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  onSave?: () => void;
}) {
  // Will (2026-11-25): with the plane added to the course, show what each part of the price is.
  const split = p.ok && p.flight?.added ? priceSplit(p) : null;
  return (
    <div className="totals-bar" role="region" aria-label="Totales del viaje">
      {p.ok ? (
        <dl>
          <div>
            <dt>Costo por estudiante</dt>
            <dd>{thousands(p.cost)}</dd>
          </div>
          <div>
            <dt>% Comisión (utilidad)</dt>
            <dd className="hl">
              {p.pct}% ({thousands(p.marginEach)})
            </dd>
          </div>
          <div className="main">
            <dt>Precio por estudiante</dt>
            <dd>
              {thousands(p.price)} <small>{currency}</small>
            </dd>
            {split && (
              <dd className="split">
                Curso {thousands(split.course)} + Avión {thousands(p.flight!.price)}
              </dd>
            )}
          </div>
          <div>
            <dt>Total del grupo</dt>
            <dd>{thousands(p.group)}</dd>
            {split && (
              <dd className="split">
                Curso {thousands(split.courseGroup)} + Avión {thousands(split.flightGroup)}
              </dd>
            )}
          </div>
          <div>
            <dt>Comisión del grupo</dt>
            <dd>{thousands(p.margin)}</dd>
          </div>
          {/* Will (2026-12-09, opción A): the price lives only in this rail, so the plane sold apart shows here too. */}
          {p.flight && !p.flight.added && (
            <div>
              <dt>Avión (aparte)</dt>
              <dd>
                {thousands(p.flight.price)} <small>{p.flight.currency}</small>
              </dd>
            </div>
          )}
          {p.mxn && (
            <div>
              <dt>Aprox. por estudiante</dt>
              <dd className="ok">{thousands(p.mxn)} MXN</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="reason">{p.reason}</p>
      )}
      <div className="save">
        {onSave && (
          <>
            {error ? (
              <span className="error" role="alert">
                {error}
              </span>
            ) : (
              <span className="muted">{dirty ? 'Cambios sin guardar' : 'Guardado'}</span>
            )}
            <button disabled={saving} onClick={onSave}>
              {saving ? 'Guardando…' : 'Guardar y calcular'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
