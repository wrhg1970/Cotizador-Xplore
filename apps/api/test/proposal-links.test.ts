import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  fetchPublicImage,
  fetchPublicPage,
  htmlToText,
  isPublicIp,
  normalizePage,
  pageImages,
  statusMessage,
} from '../src/quotes/link-read.js';
import type { SheetReader } from '../src/quotes/sheet-import.js';
import { FakeOidc, loginAs, makeApp, makeOffice, makeUser, prisma } from './helpers.js';

class FakeReader implements SheetReader {
  calls = 0;
  async read() {
    this.calls++;
    return {};
  }
}

let ctx: Awaited<ReturnType<typeof makeApp>>;
let off: Awaited<ReturnType<typeof makeApp>>;
const reader = new FakeReader();
const c: Record<'quoter' | 'quoter2' | 'adminB', string> = {} as never;
let quoteId: string;
let requestId: string;
let quoterEmail: string;

beforeAll(async () => {
  ctx = await makeApp(new FakeOidc(), reader);
  off = await makeApp();
  const officeA = (await makeOffice()).id;
  const officeB = (await makeOffice()).id;
  const users = {
    advisor: await makeUser([{ officeId: officeA, role: 'ADVISOR' }]),
    quoter: await makeUser([{ officeId: officeA, role: 'QUOTER' }]),
    quoter2: await makeUser([{ officeId: officeA, role: 'QUOTER' }]),
    adminA: await makeUser([{ officeId: officeA, role: 'OFFICE_ADMIN' }]),
    adminB: await makeUser([{ officeId: officeB, role: 'OFFICE_ADMIN' }]),
  };
  quoterEmail = users.quoter.email;
  const cookie = async (u: { email: string }) => (await loginAs(ctx, u.email)).cookie!;
  c.quoter = await cookie(users.quoter);
  c.quoter2 = await cookie(users.quoter2);
  c.adminB = await cookie(users.adminB);
  const advisor = await cookie(users.advisor);
  const adminA = await cookie(users.adminA);

  const id = (requestId = (
    await ctx
      .http()
      .post('/api/v1/requests')
      .set('Cookie', advisor)
      .send({
        officeId: officeA,
        groupName: 'Roma 2027',
        city: 'Roma',
        countryCode: 'IT',
        departureDate: '2027-03-19',
        returnDate: '2027-03-25',
        participants: 10,
      })
      .expect(201)
  ).body.id);
  await ctx
    .http()
    .post(`/api/v1/requests/${id}/submit`)
    .set('Cookie', advisor)
    .send({ version: 1 })
    .expect(201);
  await ctx
    .http()
    .post(`/api/v1/requests/${id}/assign`)
    .set('Cookie', adminA)
    .send({ assigneeId: users.quoter.id, version: 2 })
    .expect(201);
  quoteId = (
    await ctx
      .http()
      .post(`/api/v1/requests/${id}/scenarios`)
      .set('Cookie', c.quoter)
      .send({ name: 'Opción 1', saleCurrency: 'EUR' })
      .expect(201)
  ).body.latest.id;
});
afterAll(async () => {
  await ctx.app.close();
  await off.app.close();
  await prisma.$disconnect();
});

const patch = (body: object) =>
  ctx.http().patch(`/api/v1/quotes/${quoteId}`).set('Cookie', c.quoter).send(body);
const readLink = (url: string, cookie = c.quoter) =>
  ctx.http().post(`/api/v1/quotes/${quoteId}/read-link`).set('Cookie', cookie).send({ url });

describe('Ligas y párrafos en la propuesta', () => {
  it('guarda ligas https y párrafos, y el colegio los ve en la propuesta', async () => {
    const v = (await ctx.http().get(`/api/v1/quotes/${quoteId}`).set('Cookie', c.quoter).expect(200)).body;
    expect(v.links).toEqual([]);
    const links = [
      { title: 'Así es Roma', url: 'https://youtu.be/abc123' },
      { title: '', url: 'https://example.com/escuela' },
    ];
    const saved = (
      await patch({
        rowVersion: v.rowVersion,
        links,
        includesNote: '  Clases por la mañana y actividades por la tarde.  ',
        exclusionsNote: null,
      }).expect(200)
    ).body;
    expect(saved.links).toEqual(links);
    expect(saved.includesNote).toBe('Clases por la mañana y actividades por la tarde.');
    const p = (await ctx.http().get(`/api/v1/quotes/${quoteId}/proposal`).set('Cookie', c.quoter).expect(200))
      .body;
    expect(p.links).toEqual(links);
    expect(p.includesNote).toBe('Clases por la mañana y actividades por la tarde.');
    expect(p.exclusionsNote).toBeNull();

    // Quitar todas las ligas
    const cleared = (await patch({ rowVersion: saved.rowVersion, links: [] }).expect(200)).body;
    expect(cleared.links).toEqual([]);
  });

  it('rechaza ligas sin https, más de 6 y párrafos de más de 2,000 caracteres', async () => {
    const v = (await ctx.http().get(`/api/v1/quotes/${quoteId}`).set('Cookie', c.quoter).expect(200)).body;
    const rv = v.rowVersion;
    await patch({ rowVersion: rv, links: [{ title: 'x', url: 'http://example.com' }] }).expect(400);
    await patch({ rowVersion: rv, links: [{ title: 'x', url: 'javascript:alert(1)' }] }).expect(400);
    await patch({
      rowVersion: rv,
      links: Array.from({ length: 7 }, (_, i) => ({ title: '', url: `https://e.com/${i}` })),
    }).expect(400);
    await patch({ rowVersion: rv, includesNote: 'a'.repeat(2001) }).expect(400);
  });
});

describe('Leer liga', () => {
  it('no deja leer redes privadas, el servidor de metadatos ni http', async () => {
    for (const url of [
      'https://127.0.0.1/',
      'https://169.254.169.254/computeMetadata/v1/',
      'https://[::1]/',
      'https://10.0.0.5/',
      'https://localhost/',
      'https://example.com:8443/',
    ]) {
      const res = await readLink(url).expect(400);
      expect(res.body.code).toBe('LINK_READ');
    }
    await readLink('http://example.com/').expect(400);
    expect(reader.calls).toBe(0);
  });

  it('solo quien trabaja la cotización y nunca fuera de su oficina', async () => {
    await readLink('https://127.0.0.1/', c.quoter2).expect(403);
    await readLink('https://127.0.0.1/', c.adminB).expect(404);
  });

  it('sin IA configurada responde 503', async () => {
    const cookie = (await loginAs(off, quoterEmail)).cookie!;
    await off
      .http()
      .post(`/api/v1/quotes/${quoteId}/read-link`)
      .set('Cookie', cookie)
      .send({ url: 'https://e.com' })
      .expect(503);
  });

  it('fetchPublicPage rechaza un host que resuelve a la red interna', async () => {
    await expect(fetchPublicPage('https://localhost/')).rejects.toThrow(/red privada/);
    await expect(fetchPublicPage('https://[::ffff:127.0.0.1]/')).rejects.toThrow(/red privada/);
  });

  it('fetchPublicImage tampoco alcanza la red interna', async () => {
    await expect(fetchPublicImage('https://169.254.169.254/x.jpg')).rejects.toThrow(/red privada/);
    await expect(fetchPublicImage('http://example.com/x.jpg')).rejects.toThrow(/https/);
  });

  it('pageImages toma og:image y fotos, sin íconos ni http', () => {
    const html = `<meta property="og:image" content="/hero.jpg">
      <img src="https://cdn.x.com/a.jpg?w=800&amp;h=600"><img data-src="b.png" src="data:image/gif;base64,R0">
      <img src="/logo.png"><img src="icons/x.svg"><img src="http://x.com/c.jpg"><img src="/hero.jpg">`;
    expect(pageImages(html, new URL('https://hotel.it/es/grupos'))).toEqual([
      'https://hotel.it/hero.jpg',
      'https://cdn.x.com/a.jpg?w=800&h=600',
      'https://hotel.it/es/b.png',
    ]);
  });

  it('copiar una foto de la liga: solo https pública y solo quien edita la solicitud', async () => {
    const pick = (url: string, cookie = c.quoter) =>
      ctx
        .http()
        .post(`/api/v1/requests/${requestId}/attachments/from-link`)
        .set('Cookie', cookie)
        .send({ url });
    for (const url of [
      'https://127.0.0.1/a.jpg',
      'https://169.254.169.254/a.jpg',
      'https://localhost/a.jpg',
    ]) {
      const res = await pick(url).expect(400);
      expect(res.body.code).toBe('LINK_READ');
    }
    await pick('http://example.com/a.jpg').expect(400);
    await pick('https://127.0.0.1/a.jpg', c.adminB).expect(404);
  });

  it('statusMessage explica en español cuando un sitio bloquea robots', () => {
    for (const s of [202, 403, 429, 503]) expect(statusMessage(s)).toMatch(/protección contra robots/);
    expect(statusMessage(404)).toMatch(/no existe/);
    expect(statusMessage(500)).toMatch(/respondió 500/);
  });

  it('isPublicIp', () => {
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('2606:4700::1111')).toBe(true);
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      'x',
    ])
      expect(isPublicIp(ip), ip).toBe(false);
  });

  it('htmlToText deja solo el texto visible', () => {
    const t = htmlToText(
      '<html><head><style>p{}</style><script>alert(1)</script></head><body><h1>ILAC &amp; Toronto</h1><p>Clases&nbsp;diarias</p><!-- x --><li>Certificado &#233;</li></body></html>',
    );
    expect(t).toBe('ILAC & Toronto\nClases diarias\nCertificado é');
  });

  it('normalizePage descarta lo inválido', () => {
    const p = normalizePage({
      title: '  ILAC  ',
      includes: ['Clases', '', 3, 'x'.repeat(400)],
      exclusions: 'no es lista',
      paragraph: '',
      itinerary: [{ day: 1, title: 'Llegada' }, { day: 'uno' }],
    });
    expect(p.title).toBe('ILAC');
    expect(p.includes).toEqual(['Clases', 'x'.repeat(300)]);
    expect(p.exclusions).toEqual([]);
    expect(p.paragraph).toBeNull();
    expect(p.itinerary).toEqual([{ day: 1, title: 'Llegada' }]);
    expect(normalizePage('basura').includes).toEqual([]);
  });
});
