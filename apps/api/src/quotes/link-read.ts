import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ItineraryDay } from '@ee/contracts';
import { z } from 'zod';
import { MAX_SHEET_TEXT, SheetImportError } from './sheet-import.js';

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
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

/** One GET over https: public addresses only, no redirects followed here, 2 MB and 10 s at most. */
function getOnce(url: URL): Promise<{ status: number; location?: string; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        lookup: safeLookup,
        timeout: 10_000,
        headers: {
          'user-agent': 'CotizadorBot/1.0',
          accept: 'text/html,text/plain',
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
          // Long pages: the first 2 MB are plenty for the model.
          if (size > MAX_PAGE_BYTES) return res.destroy();
          chunks.push(c);
        });
        const done = () =>
          resolve({ status, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks) });
        res.on('end', done);
        res.on('close', done);
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new SheetImportError('La página tardó demasiado en responder')));
    req.on('error', reject);
  });
}

/** Fetches a public web page's HTML, following up to 3 https redirects (each one checked again). */
export async function fetchPublicPage(raw: string): Promise<string> {
  let url = new URL(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:') throw new SheetImportError('La liga debe empezar con https://');
    if (url.port && url.port !== '443') throw new SheetImportError('La liga no puede usar otro puerto');
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicIp(url.hostname.replace(/^\[|\]$/g, '')))
      throw new SheetImportError('Esa liga apunta a una red privada');
    const res = await getOnce(url).catch((e: unknown) => {
      if (e instanceof SheetImportError) throw e;
      throw new SheetImportError('No se pudo abrir la página; revisa la liga');
    });
    if (res.location) {
      url = new URL(res.location, url);
      continue;
    }
    if (res.status !== 200) throw new SheetImportError(`La página respondió ${res.status}`);
    if (!/text\/(html|plain)/i.test(res.type)) throw new SheetImportError('La liga no es una página web');
    return res.body.toString('utf8');
  }
  throw new SheetImportError('La página redirige demasiadas veces');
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
