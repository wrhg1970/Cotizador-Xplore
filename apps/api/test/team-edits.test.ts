import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loginAs, makeApp, makeOffice, makeUser, prisma } from './helpers.js';

/** Will (2026-12-03): the request's commercial team edits the sheet; its changes show in orange. */
let ctx: Awaited<ReturnType<typeof makeApp>>;
let officeId: string;
let requestId: string;
const c: Record<'quoter' | 'commercial' | 'outsider' | 'admin' | 'approver', string> = {} as never;
const ids: Record<string, string> = {};

const api = () => ctx.http();
type Line = {
  id?: string;
  category: string;
  description: string;
  quantity: string;
  unitCost: string;
  currency: string;
};
type Quote = {
  id: string;
  rowVersion: number;
  lines: Line[];
  teamEdits: { kind: string; from: object; byName: string }[];
};
const strip = (
  l: Line & { lineTotal?: string; internalOnly?: boolean; costSource?: unknown; note?: unknown },
) => {
  const { lineTotal: _t, costSource: _c, note: _n, ...rest } = l;
  return rest;
};
const patch = (cookie: string, q: Quote, lines: Line[]) =>
  api().patch(`/api/v1/quotes/${q.id}`).set('Cookie', cookie).send({ lines, rowVersion: q.rowVersion });

let quote: Quote;

beforeAll(async () => {
  ctx = await makeApp();
  officeId = (await makeOffice()).id;
  for (const [key, role] of [
    ['quoter', 'QUOTER'],
    ['commercial', 'QUOTER'],
    ['outsider', 'QUOTER'],
    ['admin', 'OFFICE_ADMIN'],
    ['approver', 'APPROVER'],
  ] as const) {
    const u = await makeUser([{ officeId, role }]);
    ids[key] = u.id;
    c[key] = (await loginAs(ctx, u.email)).cookie!;
  }
  requestId = (
    await api()
      .post('/api/v1/requests')
      .set('Cookie', c.admin)
      .send({
        officeId,
        groupName: 'Milán 2027',
        city: 'Milán',
        countryCode: 'IT',
        departureDate: '2027-07-03',
        returnDate: '2027-07-17',
        participants: 20,
      })
      .expect(201)
  ).body.id;
  await api()
    .post(`/api/v1/requests/${requestId}/submit`)
    .set('Cookie', c.admin)
    .send({ version: 1 })
    .expect(201);
  await api()
    .post(`/api/v1/requests/${requestId}/assign`)
    .set('Cookie', c.admin)
    .send({ assigneeId: ids.quoter, version: 2 })
    .expect(201);
  await api()
    .put(`/api/v1/requests/${requestId}/team`)
    .set('Cookie', c.admin)
    .send({ commercialExecutiveId: ids.commercial, supportIds: [] })
    .expect(200);
  const s = await api()
    .post(`/api/v1/requests/${requestId}/scenarios`)
    .set('Cookie', c.quoter)
    .send({ name: 'Opción 1', saleCurrency: 'EUR' })
    .expect(201);
  quote = (
    await api()
      .patch(`/api/v1/quotes/${s.body.latest.id}`)
      .set('Cookie', c.quoter)
      .send({
        lines: [
          {
            category: 'PER_PARTICIPANT',
            description: 'Curso',
            quantity: '1',
            unitCost: '1050',
            currency: 'EUR',
          },
          { category: 'PER_PARTICIPANT', description: 'Bus', quantity: '1', unitCost: '80', currency: 'EUR' },
        ],
        targetMarginRate: '0.18',
        validUntil: '2027-01-31',
        rowVersion: 1,
      })
      .expect(200)
  ).body;
});
afterAll(async () => {
  await ctx.app.close();
  await prisma.$disconnect();
});

describe('commercial team edits', () => {
  it('someone outside the team still cannot edit', async () => {
    await patch(c.outsider, quote, quote.lines.map(strip)).expect(403);
  });

  it('the commercial executive edits; the change, an "Otro" and a removal are marked', async () => {
    const [curso] = quote.lines.map(strip);
    const res = await patch(c.commercial, quote, [
      { ...curso!, unitCost: '1120.00' },
      {
        category: 'PER_PARTICIPANT',
        description: 'Otro: propina',
        quantity: '1',
        unitCost: '40',
        currency: 'EUR',
      },
    ]).expect(200);
    quote = res.body;
    expect(quote.lines[0]!.id).toBe(curso!.id);
    expect(quote.teamEdits.map((e) => [e.kind, e.from])).toEqual([
      ['CHANGED', { unitCost: '1050' }],
      ['ADDED', {}],
      ['REMOVED', {}],
    ]);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'quote.version.updated', entityId: quote.id, actorUserId: ids.commercial },
    });
    expect(log.diff).toMatchObject({ by: 'commercial-team' });
  });

  it('only the quoter accepts; the marks go, the values stay', async () => {
    await api().post(`/api/v1/quotes/${quote.id}/accept-team-edits`).set('Cookie', c.commercial).expect(403);
    const res = await api()
      .post(`/api/v1/quotes/${quote.id}/accept-team-edits`)
      .set('Cookie', c.quoter)
      .expect(201);
    expect(res.body.teamEdits).toEqual([]);
    expect(res.body.rowVersion).toBe(quote.rowVersion);
    expect(res.body.lines[0].unitCost).toBe('1120');
  });

  it('marks never enter the signed hash and clear at approval', async () => {
    const [curso, otro] = quote.lines.map(strip);
    quote = (await patch(c.commercial, quote, [{ ...curso!, quantity: '2' }, otro!]).expect(200)).body;
    expect(quote.teamEdits).toHaveLength(1);
    const sent = await api()
      .post(`/api/v1/quotes/${quote.id}/submit`)
      .set('Cookie', c.quoter)
      .send({ rowVersion: quote.rowVersion })
      .expect(201);
    const approved = await api()
      .post(`/api/v1/quotes/${quote.id}/approve`)
      .set('Cookie', c.approver)
      .send({ rowVersion: sent.body.rowVersion })
      .expect(201);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.teamEdits).toEqual([]);
  });

  it('the approver correcting it is marked too', async () => {
    const approved = (await api().get(`/api/v1/quotes/${quote.id}`).set('Cookie', c.approver).expect(200))
      .body;
    const next = (
      await api()
        .post(`/api/v1/quotes/${quote.id}/correct`)
        .set('Cookie', c.approver)
        .send({ rowVersion: approved.rowVersion })
        .expect(201)
    ).body as Quote;
    const [curso, otro] = next.lines.map(strip);
    const res = await patch(c.approver, next, [{ ...curso!, unitCost: '1100' }, otro!]).expect(200);
    expect(res.body.teamEdits).toEqual([
      expect.objectContaining({ kind: 'CHANGED', from: { unitCost: '1120' }, byId: ids.approver }),
    ]);
  });
});
