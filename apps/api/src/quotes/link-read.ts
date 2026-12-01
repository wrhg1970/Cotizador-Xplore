import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ItineraryDay, MAX_ATTACHMENT_BYTES } from '@ee/contracts';
import { z } from 'zod';
import { MAX_SHEET_TEXT, SheetImportError } from './sheet-import.js';

const MAX_REDIRECTS = 3;

/** Private, loopback, link-local (Cloud Run metadata 169.254.169.254), CGNAT and multicast ranges. */
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, bits, 'ipv6');

export const isPublicIp = (ip: string) => {
  const family = isIP(ip);
  return family !== 0 && !blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
};

/** Checks the address the socket really connects to, so DNS rebinding can't reach the internal network. */
const safeLookup: LookupFunction = (host, options, cb) =>
  dnsLookup(host, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, '', 0);
    const list = addrs as unknown as LookupAddress[];
    const bad = list.find((a) => !isPublicIp(a.address));
    if (bad || !list.length) return cb(new SheetImportError('Esa liga apunta a una red privada'), '', 0);
    if (options.all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });

type Want = { accept: string; type: RegExp; notType: string; maxBytes: number; cutLong: boolean };
const PAGE: Want = {
  accept: 'text/html,text/plain',
  type: /text\/(html|plain)/i,
  notType: 'La liga no es una página web',
  maxBytes: 2 * 1024 * 1024,
  // Long pages: the first 2 MB are plenty for the model.
  cutLong: true,
};
const IMAGE: Want = {
  accept: 'image/jpeg,image/png',
  type: /^image\/(jpeg|png)/i,
  notType: 'Esa foto no es JPG o PNG',
  maxBytes: MAX_ATTACHMENT_BYTES,
  cutLong: false,
};

/** One GET over https: public addresses only, no redirects followed here, size and 10 s at most. */
function getOnce(
  url: URL,
  want: Want,
): Promise<{ status: number; location?: string; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        lookup: safeLookup,
        timeout: 10_000,
        headers: {
          // Some hosts answer a bare bot name with a challenge page; still say who we are.
          'user-agent': 'Mozilla/5.0 (compatible; CotizadorBot/1.0)',
          accept: want.accept,
          'accept-language': 'es-MX,es;q=0.9,en;q=0.8',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location, type: '', body: Buffer.alloc(0) });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > want.maxBytes) {
            if (want.cutLong) return res.destroy();
            return res.destroy(new SheetImportError('La foto pesa más de 3 MB'));
          }
          chunks.push(c);
        });
        const done = () =>
          resolve({ status, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks) });
        res.on('end', done);
        res.on('close', () => (size <= want.maxBytes || want.cutLong ? done() : undefined));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new SheetImportError('La página tardó demasiado en responder')));
    req.on('error', reject);
  });
}

/** 202/401/403/429/503 are what anti-bot walls (SiteGround, Cloudflare, AWS WAF) answer to a server. */
export function statusMessage(status: number): string {
  if ([202, 401, 403, 429, 503].includes(status))
    return 'Ese sitio no deja que lo leamos automáticamente (tiene protección contra robots). Prueba otra página del mismo sitio o copia la información a mano.';
  if (status === 404 || status === 410) return 'Esa página no existe; revisa la liga';
  return `La página respondió ${status}; revisa la liga o prueba más tarde`;
}

/** GET of a public https resource, following up to 3 https redirects (each one checked again). */
async function fetchPublic(raw: string, want: Want): Promise<{ url: URL; body: Buffer }> {
  let url = new URL(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:') throw new SheetImportError('La liga debe empezar con https://');
    if (url.port && url.port !== '443') throw new SheetImportError('La liga no puede usar otro puerto');
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicIp(url.hostname.replace(/^\[|\]$/g, '')))
      throw new SheetImportError('Esa liga apunta a una red privada');
    const res = await getOnce(url, want).catch((e: unknown) => {
      if (e instanceof SheetImportError) throw e;
      throw new SheetImportError('No se pudo abrir la página; revisa la liga');
    });
    if (res.location) {
      url = new URL(res.location, url);
      continue;
    }
    if (res.status !== 200) throw new SheetImportError(statusMessage(res.status));
    if (!want.type.test(res.type)) throw new SheetImportError(want.notType);
    return { url, body: res.body };
  }
  throw new SheetImportError('La página redirige demasiadas veces');
}

/** A public web page's HTML and its final address (after redirects, to resolve relative images). */
export async function fetchPublicPage(raw: string): Promise<{ url: URL; html: string }> {
  const { url, body } = await fetchPublic(raw, PAGE);
  return { url, html: body.toString('utf8') };
}

/** A JPG or PNG from a public https address, 3 MB at most. */
export const fetchPublicImage = async (raw: string) => (await fetchPublic(raw, IMAGE)).body;

const MAX_IMAGES = 12;
const NOT_PHOTO = /\.(svg|gif|ico|webp|avif)(\?|$)|logo|icon|sprite|pixel|avatar|badge|flag/i;

/** Photo candidates on a page: og:image first, then <img> (src or lazy data-src), https only, no icons. */
export function pageImages(html: string, base: URL): string[] {
  const found: string[] = [];
  const og = /<meta\b[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*>/gi;
  for (const m of html.matchAll(og)) found.push(/content=["']([^"']+)["']/i.exec(m[0])?.[1] ?? '');
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const attr = (n: string) => new RegExp(`\\s${n}=["']([^"']+)["']`, 'i').exec(m[0])?.[1];
    found.push(attr('data-src') ?? attr('data-lazy-src') ?? attr('src') ?? '');
  }
  const out = new Set<string>();
  for (const f of found) {
    let u: URL;
    try {
      u = new URL(f.replace(/&amp;/g, '&').trim(), base);
    } catch {
      continue;
    }
    if (u.protocol === 'https:' && !NOT_PHOTO.test(u.pathname) && u.href.length <= 500) out.add(u.href);
    if (out.size >= MAX_IMAGES) break;
  }
  return [...out];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Visible text of an HTML page for the model: no scripts, styles or tags. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e: string) =>
      e[0] === '#'
        ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
        : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
    .slice(0, MAX_SHEET_TEXT);
}

const phrases = (x: unknown) =>
  (Array.isArray(x) ? x : [])
    .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
    .map((e) => e.trim().slice(0, 300))
    .slice(0, 20);
const text = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : null);

/** Keeps only what the editor can save as is; nothing is saved here. */
export function normalizePage(raw: unknown) {
  const r = z
    .record(z.string(), z.unknown())
    .catch({})
    .parse(raw ?? {});
  return {
    title: text(r.title, 200),
    includes: phrases(r.includes),
    exclusions: phrases(r.exclusions),
    paragraph: text(r.paragraph, 2000),
    itinerary: (Array.isArray(r.itinerary) ? r.itinerary : [])
      .flatMap((d) => {
        const p = ItineraryDay.safeParse(d);
        return p.success ? [p.data] : [];
      })
      .slice(0, 120),
    warnings: phrases(r.warnings).slice(0, 10),
  };
}
export type PageInfo = ReturnType<typeof normalizePage>;
