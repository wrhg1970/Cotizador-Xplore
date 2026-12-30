import { useEffect, useState } from 'react';
import { LineIcon } from '../../LineIcon';
import { api, errorText } from '../../lib/api';
import { thousands } from '../../lib/format';
import { MAX_BYTES, toBase64 } from './SheetImport';
import {
  fmtDate,
  type ItineraryDayDto,
  paymentLabel,
  type ProposalItemDto,
  type QuoteDto,
} from '../../lib/types';

const SUBTABS = [
  ['fotos', 'Fotos'],
  ['itinerario', 'Itinerario'],
  ['incluye', 'Incluye / No incluye'],
  ['ligas', 'Ligas'],
  ['supuestos', 'Supuestos'],
] as const;

/** Editable proposal extras in sub-tabs: photos, itinerary, Incluye / No incluye and assumptions. */
export function ProposalContent({
  draft,
  set,
  city = '',
}: {
  draft: QuoteDto;
  set: (patch: Partial<QuoteDto>) => void;
  /** The request's city, the first photo search. */
  city?: string;
}) {
  const [sub, setSub] = useState<(typeof SUBTABS)[number][0]>('fotos');
  // New photos from a link: reload the photo picker's file list.
  const [photoKey, setPhotoKey] = useState(0);
  const itinerary = draft.itinerary ?? [];
  const setDay = (i: number, patch: Partial<(typeof itinerary)[number]>) =>
    set({ itinerary: itinerary.map((d, j) => (j === i ? { ...d, ...patch } : d)) });

  return (
    <>
      <LinkReader draft={draft} set={set} onPhotos={() => setPhotoKey((k) => k + 1)} />
      <div className="cfg-sub" role="group" aria-label="Secciones de la propuesta">
        {SUBTABS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={sub === k} onClick={() => setSub(k)}>
            {label}
          </button>
        ))}
      </div>
      {sub === 'fotos' && <PhotoPicker key={photoKey} draft={draft} set={set} city={city} />}
      {sub === 'itinerario' && (
        <section aria-labelledby="itinerario">
          <h2 id="itinerario">Itinerario</h2>
          <WeTravelLink draft={draft} set={set} city={city} />
          {itinerary.map((d, i) => (
            <div className="row" key={i}>
              <label>
                Día
                <input
                  type="number"
                  min={1}
                  max={366}
                  size={4}
                  value={d.day}
                  onChange={(e) => setDay(i, { day: Number(e.target.value) })}
                />
              </label>
              <label style={{ flex: 1 }}>
                Título
                <input
                  value={d.title}
                  maxLength={200}
                  onChange={(e) => setDay(i, { title: e.target.value })}
                />
              </label>
              <label style={{ flex: 2 }}>
                Detalle
                <input
                  value={d.details ?? ''}
                  maxLength={2000}
                  onChange={(e) => setDay(i, { details: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="secondary"
                aria-label={`Quitar día ${d.day}`}
                onClick={() => {
                  const rest = itinerary.filter((_, j) => j !== i);
                  set({ itinerary: rest.length ? rest : null });
                }}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary"
            onClick={() =>
              set({
                itinerary: [...itinerary, { day: (itinerary.at(-1)?.day ?? 0) + 1, title: '', details: '' }],
              })
            }
          >
            Agregar día
          </button>
        </section>
      )}
      {sub === 'incluye' && <IncludesPicker draft={draft} set={set} />}
      {sub === 'ligas' && <LinksEditor draft={draft} set={set} />}
      {sub === 'supuestos' && (
        <section aria-labelledby="supuestos">
          <h2 id="supuestos">Supuestos</h2>
          <label>
            Supuestos y condiciones
            <textarea
              value={draft.assumptions ?? ''}
              maxLength={4000}
              onChange={(e) => set({ assumptions: e.target.value })}
            />
          </label>
        </section>
      )}
    </>
  );
}

type Trip = { uuid: string; title: string; url: string; startDate: string | null; endDate: string | null };
const isWeTravel = (u: string) => {
  try {
    const url = new URL(u);
    return (
      url.protocol === 'https:' && (url.hostname === 'wetravel.com' || url.hostname.endsWith('.wetravel.com'))
    );
  } catch {
    return false;
  }
};

/** Links the proposal to a WeTravel trip: pick one of the account's trips and bring its days, or paste its link. */
function WeTravelLink({
  draft,
  set,
  city,
}: {
  draft: QuoteDto;
  set: (patch: Partial<QuoteDto>) => void;
  city: string;
}) {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [query, setQuery] = useState(city);
  // The request (and its city) loads after the editor mounts.
  useEffect(() => {
    if (city) setQuery((q) => q || city);
  }, [city]);
  const [picked, setPicked] = useState('');
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linked = draft.wetravelTrip;
  const has = (draft.itinerary ?? []).length > 0;

  async function load() {
    setError(null);
    try {
      const q = query.trim();
      setTrips(await api<Trip[]>(`/wetravel/trips${q.length >= 3 ? `?q=${encodeURIComponent(q)}` : ''}`));
    } catch (e) {
      setError(errorText(e));
      setTrips([]);
    }
  }
  async function bring() {
    const t = trips?.find((x) => x.uuid === picked);
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      const days = await api<ItineraryDayDto[]>(`/wetravel/trips/${encodeURIComponent(t.uuid)}/itinerary`);
      set({
        wetravelTrip: { uuid: t.uuid, title: t.title, url: t.url },
        ...(days.length ? { itinerary: days } : {}),
      });
      if (!days.length) setError('Ese viaje no tiene días en su itinerario de WeTravel; quedó ligado.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wt-link">
      <strong>WeTravel</strong>
      {linked ? (
        <span>
          Ligada a{' '}
          <a href={linked.url} target="_blank" rel="noreferrer">
            {linked.title} ↗
          </a>{' '}
          <button type="button" className="secondary" onClick={() => set({ wetravelTrip: null })}>
            Quitar liga
          </button>
        </span>
      ) : trips === null ? (
        <span className="row">
          <input
            aria-label="Buscar viaje en WeTravel"
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="secondary" onClick={() => void load()}>
            Ver viajes de WeTravel
          </button>
        </span>
      ) : (
        <span className="row">
          <select aria-label="Viaje de WeTravel" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">{trips.length ? 'Elige un viaje…' : 'Sin viajes'}</option>
            {trips.map((t) => (
              <option key={t.uuid} value={t.uuid}>
                {t.title}
                {t.startDate ? `\u2003${fmtDate(t.startDate)}` : ''}
              </option>
            ))}
          </select>
          <button type="button" disabled={!picked || busy} onClick={() => void bring()}>
            {has ? 'Reemplazar con su itinerario' : 'Traer itinerario'}
          </button>
          <button type="button" className="secondary" onClick={() => setTrips(null)}>
            Buscar otro
          </button>
        </span>
      )}
      {!linked && (
        <label className="wt-paste">
          o pega la liga del viaje
          <input
            type="url"
            placeholder="https://www.wetravel.com/trips/…"
            value={pasted}
            maxLength={500}
            onChange={(e) => setPasted(e.target.value)}
            onBlur={() => {
              const u = pasted.trim();
              if (!u) return;
              if (!isWeTravel(u)) return setError('La liga debe ser de wetravel.com');
              set({ wetravelTrip: { title: 'Itinerario en WeTravel', url: u } });
              setPasted('');
            }}
          />
        </label>
      )}
      {error && <p className="muted">{error}</p>}
      <p className="muted">
        El colegio verá el botón “Ver itinerario completo en WeTravel”. Los días traídos se pueden editar.
      </p>
    </div>
  );
}

/** What the proposal lists by itself: priced, client-visible per-student concepts (same rule as the API). */
const autoIncludes = (q: QuoteDto) =>
  q.lines
    .filter(
      (l) =>
        !l.internalOnly &&
        l.category === 'PER_PARTICIPANT' &&
        Number(l.unitCost) > 0 &&
        Number(l.quantity) > 0,
    )
    .map((l) => l.description)
    .concat(q.flight?.addToCourse ? ['Boleto de avión'] : []);

/** Incluye / No incluye: one click on a catalog phrase, or "+ Otro" for a one-off. */
function IncludesPicker({ draft, set }: { draft: QuoteDto; set: (patch: Partial<QuoteDto>) => void }) {
  const [catalog, setCatalog] = useState<ProposalItemDto[]>([]);
  useEffect(() => {
    api<ProposalItemDto[]>('/proposal-items').then(
      (all) => setCatalog(all.filter((i) => i.active)),
      () => setCatalog([]),
    );
  }, []);
  const auto = autoIncludes(draft);
  return (
    <>
      <PhraseGroup
        title="Incluye"
        help="En azul claro, los que salen solos de los conceptos con precio. Agrega más del catálogo:"
        fixed={auto}
        options={catalog.filter((i) => !i.excluded).map((i) => i.label)}
        picked={draft.extraIncludes}
        onChange={(extraIncludes) => set({ extraIncludes })}
      />
      <NoteField
        label="Incluye"
        value={draft.includesNote}
        onChange={(includesNote) => set({ includesNote })}
      />
      <PhraseGroup
        title="No incluye"
        options={catalog.filter((i) => i.excluded).map((i) => i.label)}
        picked={draft.exclusions}
        onChange={(exclusions) => set({ exclusions })}
      />
      <NoteField
        label="No incluye"
        value={draft.exclusionsNote}
        onChange={(exclusionsNote) => set({ exclusionsNote })}
      />
      <p className="muted">
        Un clic agrega, otro clic quita. El catálogo se edita en Configuración → Incluye / No incluye.
      </p>
    </>
  );
}

/** Optional free paragraph shown under its list on the proposal (Will, 2026-12-01). */
function NoteField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (v: string) => void;
}) {
  return (
    <textarea
      className="pick-note"
      aria-label={`Párrafo de ${label}`}
      placeholder="Párrafo (opcional)"
      maxLength={2000}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

type ProposalLinkDto = QuoteDto['links'][number];
type PageInfo = {
  title: string | null;
  includes: string[];
  exclusions: string[];
  paragraph: string | null;
  itinerary: ItineraryDayDto[];
  warnings: string[];
  images: string[];
};
const MAX_LINKS = 6;
export const isYouTube = (u: string) => {
  try {
    const h = new URL(u).hostname.replace(/^(www|m)\./, '');
    return h === 'youtube.com' || h === 'youtu.be';
  } catch {
    return false;
  }
};

/** YouTube videos or web pages the school sees as cards; "Leer liga" (above the sub-tabs) reads pages. */
function LinksEditor({ draft, set }: { draft: QuoteDto; set: (patch: Partial<QuoteDto>) => void }) {
  const links = draft.links;
  const setLink = (i: number, patch: Partial<ProposalLinkDto>) =>
    set({ links: links.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const rows = links.length < MAX_LINKS ? [...links, { title: '', url: '' }] : links;

  return (
    <section aria-labelledby="ligas">
      <h2 id="ligas">Ligas</h2>
      {rows.map((l, i) => {
        const isNew = i === links.length;
        return (
          <div className="row link-row" key={i}>
            {l.url && <LineIcon name={isYouTube(l.url) ? 'play' : 'globe'} />}
            <input
              aria-label={`Título de la liga ${i + 1}`}
              placeholder="Título (opcional)"
              maxLength={200}
              value={l.title}
              onChange={(e) =>
                isNew
                  ? set({ links: [...links, { title: e.target.value, url: '' }] })
                  : setLink(i, { title: e.target.value })
              }
            />
            <input
              type="url"
              aria-label={`Dirección de la liga ${i + 1}`}
              placeholder="Pega una liga de YouTube o de un sitio…"
              maxLength={500}
              value={l.url}
              onChange={(e) =>
                isNew
                  ? set({ links: [...links, { title: l.title, url: e.target.value }] })
                  : setLink(i, { url: e.target.value })
              }
            />
            {isNew ? (
              <span />
            ) : (
              <button
                type="button"
                className="secondary"
                aria-label={`Quitar liga ${i + 1}`}
                onClick={() => set({ links: links.filter((_, j) => j !== i) })}
              >
                ✕
              </button>
            )}
          </div>
        );
      })}
      <p className="muted">
        Hasta {MAX_LINKS} ligas, solo https. El colegio las ve como tarjetas que abren la liga.
      </p>
    </section>
  );
}

const isHttps = (u: string) => /^https:\/\/\S+\.\S+/.test(u.trim());
type Found = { url: string; info: PageInfo; pick: Set<string>; photos: string[] };

/**
 * "Leer liga" (Will, 2026-12-01): one page proposes photos, Incluye, No incluye, párrafo and
 * itinerary at once; nothing is added without the user's click and everything stays editable.
 */
function LinkReader({
  draft,
  set,
  onPhotos,
}: {
  draft: QuoteDto;
  set: (patch: Partial<QuoteDto>) => void;
  onPhotos: () => void;
}) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'read' | 'add' | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = photosOf(draft);
  const free = MAX_PHOTOS - chosen.length;
  const saved = draft.links.some((l) => l.url.trim() === found?.url);
  const canSave = !saved && draft.links.length < MAX_LINKS;

  async function read() {
    const u = url.trim();
    setBusy('read');
    setError(null);
    setFound(null);
    try {
      const info = await api<PageInfo>(`/quotes/${draft.id}/read-link`, { method: 'POST', body: { url: u } });
      const pick = new Set<string>((['includes', 'exclusions'] as const).filter((k) => info[k].length));
      if (!draft.links.some((l) => l.url.trim() === u) && draft.links.length < MAX_LINKS) pick.add('link');
      setFound({ url: u, info, pick, photos: info.images.slice(0, Math.max(free, 0)) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  async function apply() {
    if (!found) return;
    const { info, pick } = found;
    setBusy('add');
    setError(null);
    const added: string[] = [];
    let failed = 0;
    let why = '';
    for (const photo of found.photos.slice(0, free)) {
      try {
        const a = await api<{ id: string }>(`/requests/${draft.requestId}/attachments/from-link`, {
          method: 'POST',
          body: { url: photo },
        });
        added.push(a.id);
      } catch (e) {
        failed++;
        why = errorText(e);
      }
    }
    const add = (cur: string[], more: string[]) => [...cur, ...more.filter((m) => !cur.includes(m))];
    const photoIds = [...chosen, ...added];
    set({
      ...(added.length ? { photoIds, coverAttachmentId: photoIds[0] ?? null } : {}),
      ...(pick.has('includes') ? { extraIncludes: add(draft.extraIncludes, info.includes) } : {}),
      ...(pick.has('exclusions') ? { exclusions: add(draft.exclusions, info.exclusions) } : {}),
      ...(pick.has('paragraph') && info.paragraph ? { includesNote: info.paragraph } : {}),
      ...(pick.has('itinerary') && info.itinerary.length ? { itinerary: info.itinerary } : {}),
      ...(pick.has('link') && canSave
        ? { links: [...draft.links, { title: info.title ?? '', url: found.url }] }
        : {}),
    });
    if (added.length) onPhotos();
    if (failed) setError(`${failed} de ${found.photos.length} fotos no se pudieron copiar: ${why}`);
    setFound(null);
    setBusy(null);
  }
  const toggle = (k: string, on: boolean) => {
    if (!found) return;
    const pick = new Set(found.pick);
    if (on) pick.add(k);
    else pick.delete(k);
    setFound({ ...found, pick });
  };
  const togglePhoto = (p: string) => {
    if (!found) return;
    const has = found.photos.includes(p);
    if (!has && found.photos.length >= free) return;
    setFound({ ...found, photos: has ? found.photos.filter((x) => x !== p) : [...found.photos, p] });
  };
  const host = found && new URL(found.url).hostname.replace(/^www\./, '');
  const options = found
    ? (
        [
          ['includes', 'Incluye', found.info.includes.join('\u2003')],
          ['exclusions', 'No incluye', found.info.exclusions.join('\u2003')],
          ['paragraph', 'Párrafo de Incluye', found.info.paragraph ? `“${found.info.paragraph}”` : ''],
          [
            'itinerary',
            'Itinerario (reemplaza el actual)',
            found.info.itinerary.length
              ? `${found.info.itinerary.length} días (Día ${found.info.itinerary[0]!.day} ${found.info.itinerary[0]!.title}…)`
              : '',
          ],
        ] as const
      ).filter(([, , v]) => v)
    : [];
  const anything = options.length > 0 || (found?.info.images.length ?? 0) > 0;

  return (
    <div className="link-reader">
      <form
        className="row link-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (isHttps(url) && !isYouTube(url)) void read();
        }}
      >
        <LineIcon name="link" />
        <input
          type="url"
          aria-label="Liga para leer"
          placeholder="Pega la liga del programa, hotel o escuela y te propongo fotos, Incluye, No incluye e itinerario"
          maxLength={500}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          type="submit"
          disabled={!isHttps(url) || isYouTube(url) || busy !== null}
          title={isYouTube(url) ? 'Un video de YouTube no tiene texto que leer' : undefined}
        >
          {busy === 'read' ? 'Leyendo…' : 'Leer liga'}
        </button>
      </form>
      {found && (
        <div className="link-found">
          <strong>
            {anything
              ? `Encontré esto en ${host}: marca lo que quieres agregar`
              : `No encontré nada útil en ${host}`}
          </strong>
          {found.info.images.length > 0 && (
            <>
              <span>
                <b>Fotos</b>{' '}
                <span className="muted">
                  {free > 0
                    ? `(tienes ${chosen.length} de ${MAX_PHOTOS}; elige hasta ${free})`
                    : `(ya tienes ${MAX_PHOTOS}; quita alguna en Fotos para agregar)`}
                </span>
              </span>
              <ul className="photo-grid small" aria-label={`Fotos de ${host}`}>
                {found.info.images.map((p) => {
                  const n = found.photos.indexOf(p);
                  return (
                    <li key={p}>
                      <button
                        type="button"
                        className="photo"
                        aria-pressed={n >= 0}
                        aria-label={`Foto ${p.split('/').pop()}`}
                        disabled={busy !== null || (n < 0 && found.photos.length >= free)}
                        onClick={() => togglePhoto(p)}
                      >
                        <img src={p} alt="" referrerPolicy="no-referrer" loading="lazy" />
                        {n >= 0 && <span className="photo-n">{chosen.length + n + 1}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {options.map(([k, label, v]) => (
            <label key={k} className="inline">
              <input
                type="checkbox"
                checked={found.pick.has(k)}
                onChange={(e) => toggle(k, e.target.checked)}
              />{' '}
              <b>{label}:</b> {v}
            </label>
          ))}
          {canSave && (
            <label className="inline">
              <input
                type="checkbox"
                checked={found.pick.has('link')}
                onChange={(e) => toggle('link', e.target.checked)}
              />{' '}
              <b>Guardar la liga</b> en Ligas como tarjeta para el colegio
            </label>
          )}
          {found.info.warnings.map((w) => (
            <p key={w} className="muted">
              {w}
            </p>
          ))}
          <span className="row">
            <button
              type="button"
              disabled={busy !== null || (!found.pick.size && !found.photos.length)}
              onClick={() => void apply()}
            >
              {busy === 'add' ? 'Agregando…' : 'Agregar lo marcado'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy !== null}
              onClick={() => setFound(null)}
            >
              Descartar
            </button>
          </span>
          <p className="muted">
            Las fotos se copian a los archivos de la solicitud con el crédito del sitio. Pueden tener derechos
            de autor: úsalo con páginas de proveedores u hoteles con los que trabajas.
          </p>
        </div>
      )}
      {error && <p className="muted">{error}</p>}
    </div>
  );
}

function PhraseGroup({
  title,
  help,
  fixed = [],
  options,
  picked,
  onChange,
}: {
  title: string;
  help?: string;
  fixed?: string[];
  options: string[];
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const [other, setOther] = useState('');
  const shown = [...options, ...picked.filter((p) => !options.includes(p))].filter((p) => !fixed.includes(p));
  const toggle = (p: string) => onChange(picked.includes(p) ? picked.filter((x) => x !== p) : [...picked, p]);
  const addOther = () => {
    const p = other.trim();
    if (p && !picked.includes(p) && !fixed.includes(p)) onChange([...picked, p]);
    setOther('');
  };
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {fixed.length > 0 && (
        <div className="pick-list">
          {fixed.map((p) => (
            <span key={p} className="pick fixed">
              ✓ {p}
            </span>
          ))}
        </div>
      )}
      {help && <p className="muted">{help}</p>}
      <div className="pick-list">
        {shown.map((p) => (
          <button
            key={p}
            type="button"
            className={title === 'No incluye' ? 'pick out' : 'pick'}
            aria-pressed={picked.includes(p)}
            onClick={() => toggle(p)}
          >
            {picked.includes(p) ? (title === 'No incluye' ? '✕ ' : '✓ ') : ''}
            {p}
          </button>
        ))}
        <input
          className="pick-other"
          aria-label={`Otro concepto: ${title}`}
          placeholder="+ Otro…"
          maxLength={300}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addOther();
            }
          }}
          onBlur={addOther}
        />
      </div>
    </section>
  );
}

type Attachment = { id: string; fileName: string; mimeType: string; credit: string | null };
type StockPhoto = { id: number; thumb: string; alt: string; photographer: string; url: string };
const MAX_PHOTOS = 5;
/** Photos of versions made before there were several: their single cover. */
export const photosOf = (q: Pick<QuoteDto, 'photoIds' | 'coverAttachmentId'>) =>
  q.photoIds.length ? q.photoIds : q.coverAttachmentId ? [q.coverAttachmentId] : [];

/** Up to 5 destination photos: Pixabay with one click, own uploads, or images already in the request's files. */
function PhotoPicker({
  draft,
  set,
  city,
}: {
  draft: QuoteDto;
  set: (patch: Partial<QuoteDto>) => void;
  city: string;
}) {
  const [files, setFiles] = useState<Attachment[]>([]);
  const [query, setQuery] = useState(city);
  // The request (and its city) loads after the editor mounts.
  useEffect(() => {
    if (city) setQuery((q) => q || city);
  }, [city]);
  const [found, setFound] = useState<StockPhoto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/requests/${draft.requestId}/attachments`;
  const images = files.filter((a) => a.mimeType.startsWith('image/'));
  const chosen = photosOf(draft);
  const full = chosen.length >= MAX_PHOTOS;
  const choose = (ids: string[]) => set({ photoIds: ids, coverAttachmentId: ids[0] ?? null });
  const toggle = (id: string) =>
    choose(chosen.includes(id) ? chosen.filter((x) => x !== id) : full ? chosen : [...chosen, id]);
  const move = (i: number, by: number) => {
    const next = [...chosen];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    choose(next);
  };

  useEffect(() => {
    api<Attachment[]>(`/requests/${draft.requestId}/attachments`).then(setFiles, () => setFiles([]));
  }, [draft.requestId]);

  async function work(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const search = () =>
    work(async () => {
      const r = await api<{ photos: StockPhoto[] }>(`/stock-photos?q=${encodeURIComponent(query.trim())}`);
      setFound(r.photos);
    });
  const pickStock = (p: StockPhoto) => {
    const have = images.find((a) => a.fileName.replace(/\.png$/, '.jpg') === `pixabay-${p.id}.jpg`);
    if (have) return toggle(have.id);
    if (full) return;
    void work(async () => {
      const a = await api<Attachment>(`${base}/stock`, { method: 'POST', body: { photoId: p.id } });
      setFiles((all) => [...all, a]);
      choose([...chosen, a.id]);
    });
  };
  const uploadOwn = (list: FileList | null) =>
    work(async () => {
      const added: string[] = [];
      for (const file of Array.from(list ?? []).slice(0, MAX_PHOTOS - chosen.length)) {
        if (file.size > MAX_BYTES) throw new Error(`${file.name} pesa más de 3 MB`);
        const a = await api<Attachment>(base, {
          method: 'POST',
          body: { fileName: file.name, fileBase64: await toBase64(file) },
        });
        setFiles((all) => [...all, a]);
        added.push(a.id);
      }
      choose([...chosen, ...added]);
    });
  const src = (id: string) => `/api/v1${base}/${id}`;
  const byId = new Map(images.map((a) => [a.id, a]));

  return (
    <section aria-labelledby="fotos">
      <h2 id="fotos">
        Fotos del destino{' '}
        <small className="muted">
          {'\u2003'}máximo {MAX_PHOTOS}
          {'\u2003'}la 1 es la portada{'\u2003'}
          {chosen.length} de {MAX_PHOTOS}
        </small>
      </h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ol className="photo-row" aria-label="Fotos elegidas">
        {chosen.map((id, i) => (
          <li key={id} className="photo chosen">
            <img src={src(id)} alt={byId.get(id)?.fileName ?? `Foto ${i + 1}`} />
            <span className="photo-n">{i + 1}</span>
            <span className="photo-tools">
              <button
                type="button"
                aria-label={`Mover foto ${i + 1} antes`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                ←
              </button>
              <button
                type="button"
                aria-label={`Mover foto ${i + 1} después`}
                disabled={i === chosen.length - 1}
                onClick={() => move(i, 1)}
              >
                →
              </button>
              <button type="button" aria-label={`Quitar foto ${i + 1}`} onClick={() => toggle(id)}>
                ✕
              </button>
            </span>
          </li>
        ))}
        {chosen.length === 0 && <li className="muted">Sin fotos: la propuesta sale sin portada.</li>}
      </ol>
      <div className="row photo-search">
        <input
          aria-label="Buscar fotos gratis"
          value={query}
          maxLength={100}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (query.trim()) void search();
            }
          }}
        />
        <button type="button" disabled={busy || !query.trim()} onClick={() => void search()}>
          Buscar
        </button>
        <label className="button secondary">
          ⬆ Subir mis fotos
          <input
            type="file"
            accept="image/jpeg,image/png"
            multiple
            hidden
            disabled={busy || full}
            onChange={(e) => {
              void uploadOwn(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      {found && (
        <>
          <ul className="photo-grid" aria-label="Fotos de Pixabay">
            {found.map((p) => {
              const have = images.find((a) => a.fileName.replace(/\.png$/, '.jpg') === `pixabay-${p.id}.jpg`);
              const n = have ? chosen.indexOf(have.id) : -1;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    className="photo"
                    aria-pressed={n >= 0}
                    aria-label={`${p.alt || 'Foto'}\u2003${p.photographer}`}
                    disabled={busy || (n < 0 && full)}
                    onClick={() => pickStock(p)}
                  >
                    <img src={p.thumb} alt="" />
                    {n >= 0 && <span className="photo-n">{n + 1}</span>}
                    <small>Foto: {p.photographer}</small>
                  </button>
                </li>
              );
            })}
          </ul>
          {found.length === 0 && <p className="muted">Sin resultados; prueba otra palabra.</p>}
        </>
      )}
      {images.length > 0 && (
        <>
          <p className="muted">Fotos ya en los archivos de la solicitud:</p>
          <ul className="photo-grid small" aria-label="Fotos de la solicitud">
            {images.map((a) => {
              const n = chosen.indexOf(a.id);
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    className="photo"
                    aria-pressed={n >= 0}
                    aria-label={a.fileName}
                    disabled={n < 0 && full}
                    onClick={() => toggle(a.id)}
                  >
                    <img src={src(a.id)} alt="" />
                    {n >= 0 && <span className="photo-n">{n + 1}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <p className="muted">
        Un clic agrega, otro clic quita. Fotos gratis de{' '}
        <a href="https://pixabay.com" target="_blank" rel="noreferrer">
          Pixabay
        </a>
        ; se guarda una copia y la propuesta da crédito al fotógrafo.
      </p>
    </section>
  );
}

/** Saved schedule, per student, as the client will see it. */
export function PaymentSchedule({ q }: { q: Pick<QuoteDto, 'paymentSchedule'> & { saleCurrency: string } }) {
  const ps = q.paymentSchedule;
  if (!ps) return null;
  const count = ps.filter((p) => p.number > 0).length;
  return (
    <table aria-label="Plan de pagos por estudiante">
      <thead>
        <tr>
          <th>Pago</th>
          <th>Fecha límite</th>
          <th className="num">Monto ({q.saleCurrency})</th>
        </tr>
      </thead>
      <tbody>
        {ps.map((p) => (
          <tr key={p.number}>
            <td>{paymentLabel(p, count)}</td>
            <td>{fmtDate(p.dueDate)}</td>
            <td className="num">{thousands(p.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
