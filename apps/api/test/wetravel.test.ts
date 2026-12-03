import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentLinkBody, TripBody, WeTravel } from '../src/integrations/wetravel.js';
import {
  itineraryDays,
  orderBalance,
  studentNames,
  toTrip,
  tripBody,
  WeTravelError,
  wetravelReason,
} from '../src/integrations/wetravel.js';
import { loginAs, makeApp, makeOffice, makeUser, prisma, uniq } from './helpers.js';

class FakeWeTravel implements WeTravel {
  bodies: PaymentLinkBody[] = [];
  fail = false;
  async createPaymentLink(body: PaymentLinkBody) {
    if (this.fail) throw new WeTravelError(500, 'WeTravel respondió 500 al crear la liga de pago');
    this.bodies.push(body);
    const uuid = `wt-${uniq()}`;
    return { uuid, checkoutUrl: `https://wetravel.example/checkout/${uuid}` };
  }
  async linkTrip(uuid: string) {
    if (this.fail) throw new WeTravelError(400, 'WeTravel respondió 400 al leer la liga de pago');
    return `trip-of-${uuid}`;
  }
  async tripBalances(tripUuid: string) {
    if (this.fail) throw new WeTravelError(400, 'WeTravel respondió 400 al leer las reservas');
    this.read.push(tripUuid);
    return {
      currency: 'USD',
      orders: [
        {
          students: 'Ana Garza',
          count: 1,
          payer: 'Laura Garza',
          price: 485000,
          paid: 170000,
          balance: 315000,
        },
      ],
    };
  }
  read: string[] = [];
  queries: (string | undefined)[] = [];
  async listTrips(query?: string) {
    if (this.fail) throw new WeTravelError(400, 'WeTravel respondió 400 al leer los viajes: bad filter');
    this.queries.push(query);
    return [
      {
        uuid: '12345678',
        title: 'Montreal Summer Camp 2027',
        url: 'https://www.wetravel.com/trips/montreal-12345678',
        startDate: '2027-06-25',
        endDate: '2027-07-02',
      },
    ];
  }
  trips: { body: TripBody; uuid?: string }[] = [];
  uploads: string[] = [];
  async saveTrip(body: TripBody, uuid?: string) {
    if (this.fail) throw new WeTravelError(400, 'WeTravel respondió 400 al crear el viaje: Title is missing');
    this.trips.push({ body, uuid });
    const id = uuid ?? `trip-${uniq()}`;
    return {
      uuid: id,
      url: `https://www.wetravel.com/trips/roma-${id}`,
      checkoutUrl: `https://www.wetravel.com/checkout_embed?uuid=${id}`,
    };
  }
  failUploads = false;
  async uploadImage(file: { fileName: string }) {
    if (this.failUploads) throw new WeTravelError(403, 'WeTravel respondió 403 al subir una foto');
    this.uploads.push(file.fileName);
    return `https://cdn.filestackcontent.com/h-${this.uploads.length}`;
  }
  async tripItinerary(uuid: string) {
    return uuid === '12345678' ? [{ day: 1, title: 'Llegada', details: 'Aeropuerto · Hotel' }] : [];
  }
}

const wt = new FakeWeTravel();
let ctx: Awaited<ReturnType<typeof makeApp>>;
const c: Record<'advisor' | 'quoter' | 'adminB' | 'approver' | 'approverB', string> = {} as never;
const ids: Record<string, string> = {};
let officeA: string;

async function wonRequest(status: 'WON' | 'SENT' | 'APPROVED' = 'WON') {
  const r = await prisma.travelRequest.create({
    data: {
      folio: `EE-2027-${uniq().toUpperCase()}`,
      officeId: officeA,
      requesterId: ids.advisor!,
      assigneeId: ids.quoter!,
      status: 'SENT',
      groupName: 'Roma 2027',
      city: 'Roma',
      countryCode: 'IT',
      departureDate: new Date('2027-03-19'),
      returnDate: new Date('2027-03-25'),
      participants: 10,
    },
  });
  const scenario = await prisma.quoteScenario.create({
    data: { requestId: r.id, name: 'Opción 1', createdById: ids.quoter! },
  });
  const v = await prisma.quoteVersion.create({
    data: {
      scenarioId: scenario.id,
      number: 1,
      status: status === 'APPROVED' ? 'APPROVED' : 'SENT',
      saleCurrency: 'USD',
      participants: 10,
      chaperones: 0,
      staff: 0,
      createdById: ids.quoter!,
      lines: {
        create: [
          {
            position: 1,
            category: 'PER_PARTICIPANT',
            description: 'Hotel',
            quantity: 1,
            unitCost: 1000,
            currency: 'USD',
          },
        ],
      },
    },
  });
  if (status === 'WON')
    await prisma.travelRequest.update({ where: { id: r.id }, data: { status: 'WON', wonVersionId: v.id } });
  return { id: r.id, folio: r.folio, version: v.id };
}

const link = (cookie: string, versionId: string) =>
  ctx.http().post(`/api/v1/quotes/${versionId}/wetravel`).set('Cookie', cookie);

beforeAll(async () => {
  ctx = await makeApp(undefined, undefined, undefined, wt);
  officeA = (await makeOffice()).id;
  const officeB = (await makeOffice()).id;
  const login = async (
    key: keyof typeof c,
    officeId: string,
    role: 'ADVISOR' | 'QUOTER' | 'OFFICE_ADMIN' | 'APPROVER',
  ) => {
    const u = await makeUser([{ officeId, role }]);
    ids[key] = u.id;
    c[key] = (await loginAs(ctx, u.email)).cookie!;
  };
  await login('advisor', officeA, 'ADVISOR');
  await login('quoter', officeA, 'QUOTER');
  await login('adminB', officeB, 'OFFICE_ADMIN');
  await login('approver', officeA, 'APPROVER');
  await login('approverB', officeB, 'APPROVER');
});
afterAll(async () => {
  await ctx.app.close();
  await prisma.$disconnect();
});

describe('WeTravel payment link', () => {
  it('publishes the winning proposal once, stores the link and audits it', async () => {
    const r = await wonRequest();
    const res = await link(c.quoter, r.version).expect(201);
    expect(res.body.wetravelUrl).toMatch(/^https:\/\/wetravel\.example\/checkout\//);
    expect(wt.bodies.at(-1)).toMatchObject({
      external_id: r.folio,
      start_date: '2027-03-19',
      end_date: '2027-03-25',
      currency: 'USD',
      participant_fees: 'none',
    });
    expect(wt.bodies.at(-1)!.package.price).toBeGreaterThan(0);

    const req = await ctx.http().get(`/api/v1/requests/${r.id}`).set('Cookie', c.quoter).expect(200);
    expect(req.body.wetravelUrl).toBe(res.body.wetravelUrl);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: r.id, action: 'request.wetravel_link' },
    });
    expect(log.actorUserId).toBe(ids.quoter);

    const calls = wt.bodies.length;
    await link(c.quoter, r.version).expect(409);
    expect(wt.bodies.length).toBe(calls);
  });

  it('refuses non-winning versions, advisors and other offices', async () => {
    const sent = await wonRequest('SENT');
    await link(c.quoter, sent.version).expect(403);
    const r = await wonRequest();
    await link(c.advisor, r.version).expect(404);
    await link(c.adminB, r.version).expect(404);
    await ctx.http().post(`/api/v1/quotes/${r.version}/wetravel`).expect(401);
  });

  it('a WeTravel outage is a 502 and nothing is stored', async () => {
    const r = await wonRequest();
    wt.fail = true;
    await link(c.quoter, r.version).expect(502);
    wt.fail = false;
    expect((await prisma.travelRequest.findUniqueOrThrow({ where: { id: r.id } })).wetravelUrl).toBeNull();
  });
});

describe('WeTravel trip from the authorized quote', () => {
  const trip = (cookie: string, versionId: string, method: 'get' | 'post' = 'post') =>
    ctx.http()[method](`/api/v1/quotes/${versionId}/wetravel/trip`).set('Cookie', cookie);

  it('maps the proposal to a private trip: whole-unit price, plan that adds up, no costs', () => {
    const body = tripBody({
      folio: 'EE-2027-ABC123',
      groupName: 'Roma 2027',
      city: 'Roma',
      countryCode: 'IT',
      departureDate: '2027-03-19',
      returnDate: '2027-03-25',
      currency: 'EUR',
      price: '2450.40',
      schedule: [
        { number: 0, dueDate: '2026-12-15', amount: '500.20' },
        { number: 1, dueDate: '2027-01-15', amount: '975.10' },
        { number: 2, dueDate: '2027-02-15', amount: '975.10' },
      ],
      participants: 40,
      itinerary: [{ day: 1, title: 'Llegada', details: 'Hotel' }],
      includes: ['Hotel', 'Hotel', 'Guía'],
      exclusions: ['Propinas'],
      includesNote: null,
      exclusionsNote: null,
      photoUrls: ['https://cdn.filestackcontent.com/x'],
    });
    const [opt] = body.trip_options;
    expect(opt.price).toBe(245100);
    expect(opt.deposit).toBe(50100);
    expect(opt.payment_plan!.installments.reduce((t, i) => t + i.amount, 0)).toBe(245100 - 50100);
    expect(body).toMatchObject({
      visibility: 'private',
      participant_fees: 'none',
      max_people: 40,
      external_id: 'EE-2027-ABC123',
      destination: { title: 'Roma', country: 'IT' },
      images: [{ url: 'https://cdn.filestackcontent.com/x' }],
      included_items: [{ title: 'Hotel' }, { title: 'Guía' }],
      excluded_items: [{ title: 'Propinas' }],
    });
    expect(body.description).toContain('Día 1: Llegada — Hotel');
    expect(JSON.stringify(body)).not.toMatch(/cost|margin|commission/i);
  });

  it('only the super admin or an authorizer of the office creates it, once; a new version updates it', async () => {
    const r = await wonRequest('APPROVED');
    await trip(c.quoter, r.version).expect(403);
    await trip(c.advisor, r.version).expect(404);
    await trip(c.approverB, r.version).expect(404);
    await ctx.http().post(`/api/v1/quotes/${r.version}/wetravel/trip`).expect(401);

    const preview = (await trip(c.approver, r.version, 'get').expect(200)).body;
    expect(preview).toMatchObject({
      mode: 'create',
      currency: 'USD',
      maxPeople: 10,
      destination: 'Roma, IT',
    });

    const res = await trip(c.approver, r.version).expect(201);
    expect(res.body.wetravelTripUrl).toMatch(/^https:\/\/www\.wetravel\.com\/trips\//);
    expect(wt.trips.at(-1)!.uuid).toBeUndefined();
    const saved = await prisma.travelRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(saved.wetravelTripVersionId).toBe(r.version);
    expect(saved.wetravelUrl).toMatch(/checkout_embed/);
    await prisma.auditLog.findFirstOrThrow({ where: { entityId: r.id, action: 'request.wetravel_trip' } });

    // Corrected and re-approved: same trip, updated in place.
    const v2 = await prisma.quoteVersion.create({
      data: {
        scenarioId: (await prisma.quoteVersion.findUniqueOrThrow({ where: { id: r.version } })).scenarioId,
        number: 2,
        status: 'APPROVED',
        saleCurrency: 'USD',
        participants: 12,
        chaperones: 0,
        staff: 0,
        createdById: ids.quoter!,
        lines: {
          create: [
            {
              position: 1,
              category: 'PER_PARTICIPANT',
              description: 'Hotel',
              quantity: 1,
              unitCost: 1200,
              currency: 'USD',
            },
          ],
        },
      },
    });
    expect((await trip(c.approver, v2.id, 'get').expect(200)).body.mode).toBe('update');
    await trip(c.approver, v2.id).expect(201);
    expect(wt.trips.at(-1)!.uuid).toBe(saved.wetravelTripUuid);
    expect(wt.trips.at(-1)!.body.max_people).toBe(12);
    const after = await prisma.travelRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(after).toMatchObject({ wetravelTripUuid: saved.wetravelTripUuid, wetravelTripVersionId: v2.id });
  });

  it('creates the trip without photos when WeTravel refuses them, and says so', async () => {
    const r = await wonRequest('APPROVED');
    const photo = await prisma.requestAttachment.create({
      data: {
        requestId: r.id,
        fileName: 'milan.jpg',
        mimeType: 'image/jpeg',
        size: 3,
        content: Buffer.from([1, 2, 3]),
        uploadedById: ids.quoter!,
      },
    });
    await prisma.quoteVersion.update({ where: { id: r.version }, data: { photoIds: [photo.id] } });
    wt.failUploads = true;
    try {
      const res = await trip(c.approver, r.version).expect(201);
      expect(res.body.warning).toContain('403');
      expect(res.body.warning).toContain('sin fotos');
      expect(wt.trips.at(-1)!.body.images).toEqual([]);
    } finally {
      wt.failUploads = false;
    }
    const ok = await wonRequest('APPROVED');
    await prisma.quoteVersion.update({ where: { id: ok.version }, data: { photoIds: [photo.id] } });
    // A photo of another request is never sent.
    expect((await trip(c.approver, ok.version).expect(201)).body.warning).toBeNull();
    expect(wt.trips.at(-1)!.body.images).toEqual([]);
  });

  it('refuses drafts and keeps nothing when WeTravel says no', async () => {
    const r = await wonRequest('APPROVED');
    await prisma.quoteVersion.update({ where: { id: r.version }, data: { status: 'IN_REVIEW' } });
    await trip(c.approver, r.version).expect(403);
    await prisma.quoteVersion.update({ where: { id: r.version }, data: { status: 'APPROVED' } });
    wt.fail = true;
    const res = await trip(c.approver, r.version).expect(400);
    wt.fail = false;
    expect(res.body.message).toContain('Title is missing');
    expect(
      (await prisma.travelRequest.findUniqueOrThrow({ where: { id: r.id } })).wetravelTripUuid,
    ).toBeNull();
  });
});

describe('WeTravel not configured', () => {
  it('answers 503', async () => {
    const bare = await makeApp();
    const u = await makeUser([{ officeId: officeA, role: 'QUOTER' }]);
    const cookie = (await loginAs(bare, u.email)).cookie!;
    const r = await wonRequest();
    await prisma.travelRequest.update({ where: { id: r.id }, data: { assigneeId: u.id } });
    await bare.http().post(`/api/v1/quotes/${r.version}/wetravel`).set('Cookie', cookie).expect(503);
    await bare.app.close();
  });
});

describe('student balances read from WeTravel', () => {
  it('one row per order: active students, price, paid and balance that add up', () => {
    expect(
      studentNames([
        { first_name: 'Sofía', last_name: 'Cantú' },
        { first_name: 'Mateo', last_name: 'Cantú' },
        { first_name: 'Baja', last_name: 'Cantú', cancelled: true },
      ]),
    ).toEqual(['Sofía y Mateo Cantú']);
    expect(
      studentNames([
        { first_name: 'Ana', last_name: 'Garza' },
        { first_name: 'Luis', last_name: 'Ríos' },
      ]),
    ).toEqual(['Ana Garza', 'Luis Ríos']);
    expect(
      orderBalance(
        {
          total_amount: 970000,
          paid_amount: 200000,
          already_paid: 240000,
          options: [{ participants: [{ first_name: 'Ana', last_name: 'Garza' }] }],
        },
        'Laura Garza',
      ),
    ).toEqual({
      students: 'Ana Garza',
      count: 1,
      payer: 'Laura Garza',
      price: 970000,
      paid: 240000,
      balance: 730000,
    });
    // No already_paid: paid_amount; overpaid never shows a negative balance; no travelers: the buyer.
    expect(orderBalance({ total_amount: 1000, paid_amount: 1500 }, 'Jorge')).toMatchObject({
      students: 'Jorge',
      paid: 1500,
      balance: 0,
    });
    // Fully cancelled and settled orders are left out.
    expect(
      orderBalance(
        { total_amount: 0, options: [{ participants: [{ first_name: 'X', cancelled: true }] }] },
        'Y',
      ),
    ).toBeNull();
  });

  it('shows balances to whoever sees the request, from the linked trip or the payment link', async () => {
    const r = await wonRequest();
    const get = (cookie?: string) => {
      const q = ctx.http().get(`/api/v1/requests/${r.id}/wetravel/balances`);
      return cookie ? q.set('Cookie', cookie) : q;
    };
    await get(c.quoter).expect(404);
    await link(c.quoter, r.version).expect(201);
    const res = (await get(c.quoter).expect(200)).body;
    expect(res).toMatchObject({ currency: 'USD', orders: [{ students: 'Ana Garza', balance: 315000 }] });
    expect(res.tripUuid).toMatch(/^trip-of-wt-/);
    await prisma.quoteVersion.update({
      where: { id: r.version },
      data: {
        wetravelTrip: {
          uuid: '12345678',
          title: 'Roma',
          url: 'https://www.wetravel.com/trips/roma-12345678',
        },
      },
    });
    expect((await get(c.quoter).expect(200)).body.tripUuid).toBe('12345678');
    expect(wt.read.at(-1)).toBe('12345678');
    await get(c.adminB).expect(404);
    await get().expect(401);
    wt.fail = true;
    await get(c.quoter).expect(502);
    wt.fail = false;
  });
});

describe('WeTravel error reason', () => {
  const res = (body: unknown) => new Response(JSON.stringify(body), { status: 400 });
  it('keeps the first error line WeTravel gives, short, and nothing when the body is not JSON', async () => {
    expect(await wetravelReason(res({ message: 'Invalid  filter\ntrip_uuids' }))).toBe(
      'Invalid filter trip_uuids',
    );
    expect(await wetravelReason(res({ errors: [{ field: 'trip_uuids' }] }))).toBe('{"field":"trip_uuids"}');
    expect(await wetravelReason(res({ error: 'x'.repeat(500) }))).toHaveLength(200);
    expect(await wetravelReason(new Response('<html>', { status: 400 }))).toBe('');
  });
});

describe('WeTravel itinerary for the proposal', () => {
  it('maps visible general sections to days and only keeps wetravel.com trip pages', () => {
    expect(
      itineraryDays({
        sections: [
          { type: 'overview', title: 'Resumen' },
          {
            type: 'general',
            title: 'Llegada a <b>Montreal</b>',
            items: [
              { title: 'Aeropuerto' },
              { title: 'Oculto', hidden_from_traveler: true },
              { title: 'Hotel &amp; cena' },
            ],
          },
          { type: 'general', title: 'Interno', hidden_from_traveler: true },
          { type: 'general', headline: 'Viejo Montreal' },
          { type: 'map', title: 'Mapa' },
        ],
      }),
    ).toEqual([
      { day: 1, title: 'Llegada a Montreal', details: 'Aeropuerto · Hotel & cena' },
      { day: 2, title: 'Viejo Montreal' },
    ]);
    expect(itineraryDays({})).toEqual([]);
    const trip = { uuid: '1', title: 'T', start_date: '2027-06-25T00:00:00.000Z' };
    expect(toTrip({ ...trip, url: 'https://www.wetravel.com/trips/t-1' })).toMatchObject({
      startDate: '2027-06-25',
    });
    expect(toTrip({ ...trip, url: 'https://evil.example/wetravel.com' })).toBeNull();
    expect(toTrip({ ...trip, url: 'javascript:alert(1)' })).toBeNull();
  });

  it('lists trips, brings the itinerary and links the trip so the school sees it', async () => {
    const trips = await ctx
      .http()
      .get('/api/v1/wetravel/trips?q=Montreal')
      .set('Cookie', c.quoter)
      .expect(200);
    expect(trips.body[0]).toMatchObject({
      uuid: '12345678',
      url: 'https://www.wetravel.com/trips/montreal-12345678',
    });
    expect(wt.queries.at(-1)).toBe('Montreal');
    const days = await ctx
      .http()
      .get('/api/v1/wetravel/trips/12345678/itinerary')
      .set('Cookie', c.quoter)
      .expect(200);
    expect(days.body).toEqual([{ day: 1, title: 'Llegada', details: 'Aeropuerto · Hotel' }]);
    await ctx
      .http()
      .get('/api/v1/wetravel/trips/..%2F..%2Fadmin/itinerary')
      .set('Cookie', c.quoter)
      .expect(404);
    await ctx.http().get('/api/v1/wetravel/trips').expect(401);

    const req = await prisma.travelRequest.create({
      data: {
        folio: `EE-2030-${uniq().toUpperCase().slice(0, 6)}`,
        officeId: officeA,
        requesterId: ids.quoter!,
        assigneeId: ids.quoter!,
        status: 'QUOTING',
        groupName: 'Grupo itinerario',
        city: 'Montreal',
        countryCode: 'CA',
        departureDate: new Date('2027-06-25'),
        returnDate: new Date('2027-07-02'),
        participants: 10,
      },
    });
    const draft = (
      await ctx
        .http()
        .post(`/api/v1/requests/${req.id}/scenarios`)
        .set('Cookie', c.quoter)
        .send({ name: 'Opción 1', saleCurrency: 'CAD' })
        .expect(201)
    ).body.latest;
    const patch = (wetravelTrip: unknown) =>
      ctx
        .http()
        .patch(`/api/v1/quotes/${draft.id}`)
        .set('Cookie', c.quoter)
        .send({ wetravelTrip, rowVersion: 1 });
    await patch({ title: 'Falsa', url: 'https://evil.example/trips/1' }).expect(400);
    await patch({ title: 'Falsa', url: 'http://www.wetravel.com/trips/1' }).expect(400);
    const trip = trips.body[0];
    const saved = await patch({ uuid: trip.uuid, title: trip.title, url: trip.url }).expect(200);
    expect(saved.body.wetravelTrip).toEqual({ uuid: trip.uuid, title: trip.title, url: trip.url });
    const p = await ctx
      .http()
      .get(`/api/v1/quotes/${draft.id}/proposal`)
      .set('Cookie', c.advisor)
      .expect(200);
    expect(p.body.itineraryUrl).toBe(trip.url);
  });

  it('turns a WeTravel refusal into a 502 with its reason', async () => {
    wt.fail = true;
    try {
      const res = await ctx.http().get('/api/v1/wetravel/trips').set('Cookie', c.quoter).expect(502);
      expect(res.body.message).toContain('bad filter');
    } finally {
      wt.fail = false;
    }
  });
});
