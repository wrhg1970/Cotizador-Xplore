import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, EE_AGENCY_ID, type Role } from '@ee/db';
import request from 'supertest';
import type { IdClaims, LoginChecks, OidcProvider } from '../src/auth/oidc.js';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import type { Mail, Mailer } from '../src/notify/notifier.js';
import type { SheetReader } from '../src/quotes/sheet-import.js';
import type { WeTravel } from '../src/integrations/wetravel.js';
import type { StockPhotos } from '../src/integrations/pixabay.js';
import type { Banxico } from '../src/rates/banxico.js';
import { GoneSubscription, type PushSender } from '../src/notify/push.js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL es obligatorio para las pruebas de la API');

export const WEB = 'http://localhost:3000';
export const DOMAIN = 'ee-test.example';

export const testEnv = (overrides: Record<string, string> = {}) =>
  loadEnv({
    NODE_ENV: 'test',
    WEB_ORIGIN: WEB,
    // supertest calls arrive on 127.0.0.1; login only starts on the callback's host.
    API_PUBLIC_URL: 'http://127.0.0.1:4000',
    DATABASE_URL,
    ALLOWED_GOOGLE_DOMAINS: DOMAIN,
    SESSION_SECRET: 'test-only-session-secret-0123456789abcdef',
    ...overrides,
  });

/** Mimics Google: state must round-trip, claims are whatever the test sets. */
export class FakeOidc implements OidcProvider {
  claims: IdClaims = { sub: 'nobody' };
  redirectUri?: string;
  async authorizationUrl({ state }: LoginChecks, redirectUri?: string): Promise<URL> {
    this.redirectUri = redirectUri;
    return new URL(`https://accounts.example/auth?state=${state}`);
  }
  async exchange(url: URL, checks: LoginChecks): Promise<IdClaims> {
    if (url.searchParams.get('state') !== checks.state) throw new Error('state mismatch');
    return this.claims;
  }
}

export const prisma = createPrismaClient(DATABASE_URL);

/** Records instead of sending; `fail` simulates an SMTP outage. */
export class FakeMailer implements Mailer {
  sent: Mail[] = [];
  fail = false;
  async send(mail: Mail) {
    if (this.fail) throw Object.assign(new Error('smtp down'), { code: 'ECONNECTION' });
    this.sent.push(mail);
  }
}

export async function makeApp(
  oidc = new FakeOidc(),
  reader?: SheetReader,
  mailer?: Mailer,
  wetravel?: WeTravel,
  banxico?: Banxico,
  env = testEnv(),
  push?: PushSender,
  stock?: StockPhotos,
) {
  const app: INestApplication = await createApp(env, oidc, reader, mailer, wetravel, banxico, push, stock);
  await app.init();
  return { app, oidc, http: () => request(app.getHttpServer()) };
}

export const uniq = () => crypto.randomUUID().slice(0, 8);

export async function makeOffice(agencyId = EE_AGENCY_ID) {
  return prisma.office.create({
    data: { agencyId, code: `T-${uniq()}`.toUpperCase(), name: 'Oficina prueba' },
  });
}

export async function makeAgency() {
  return prisma.agency.create({
    data: { code: `AG-${uniq()}`.toUpperCase(), name: 'Agencia prueba', allowedDomains: [DOMAIN] },
  });
}

export async function makeUser(
  roles: { officeId: string; role: Role }[],
  status: 'INVITED' | 'ACTIVE' = 'INVITED',
  agencyId = EE_AGENCY_ID,
) {
  const email = `u-${uniq()}@${DOMAIN}`;
  return prisma.user.create({
    data: { agencyId, email, name: 'Usuario', status, officeRoles: { create: roles } },
  });
}

/** Runs the full fake login and returns the session cookie header. */
export async function loginAs(
  ctx: Awaited<ReturnType<typeof makeApp>>,
  email: string,
  sub = `sub-${email}`,
  host?: string,
) {
  ctx.oidc.claims = { sub, email, email_verified: true, hd: email.split('@')[1], name: 'Usuario' };
  const start = await ctx
    .http()
    .get('/api/v1/auth/google/login')
    .set('X-Forwarded-Host', host ?? '127.0.0.1')
    .expect(302);
  const state = new URL(start.headers.location as string).searchParams.get('state');
  const loginCookie = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  const cb = await ctx
    .http()
    .get(`/api/v1/auth/google/callback?code=x&state=${state}`)
    .set('Cookie', loginCookie);
  const session = ((cb.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('ee_session=') && c !== 'ee_session=');
  return { response: cb, cookie: session };
}

/** Records pushes; endpoints listed in `gone` answer like a push service whose device unsubscribed. */
export class FakePush implements PushSender {
  publicKey = 'BTEST';
  sent: { endpoint: string; payload: Record<string, string> }[] = [];
  gone = new Set<string>();
  async send(sub: { endpoint: string }, payload: string) {
    if (this.gone.has(sub.endpoint)) throw new GoneSubscription();
    this.sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as Record<string, string> });
  }
}

/** The requester's "Aceptar" (tested in quotes.test.ts), for tests that only need to send afterwards. */
export const markAccepted = (versionId: string) =>
  prisma.quoteVersion.update({ where: { id: versionId }, data: { requesterAcceptedAt: new Date() } });
