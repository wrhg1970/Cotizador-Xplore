import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import {
  CreateScenario,
  FlightInput,
  WeTravelTripLink,
  ProposalLink,
  ItineraryDay,
  PaymentPlanInput,
  QuoteLineInput,
  DuplicateScenario,
  ReturnQuote,
  RevokeApproval,
  ReviewQuote,
  SendQuote,
  TeamEdit,
  UpdateQuote,
} from '@ee/contracts';
import {
  Prisma,
  EE_AGENCY_ID,
  type PrismaClient,
  type ProposalDelivery,
  type QuoteFxRate,
  type QuoteLine,
  type QuoteReview,
  type QuoteVersion,
  type TravelRequest,
} from '@ee/db';
import {
  atGroupSize,
  calculateQuote,
  syncChaperoneLines,
  calculationHash,
  D,
  freePlaces,
  paymentSchedule,
  marginForPrice,
  QuoteEngineError,
  roundMoney,
  safeDivide,
  type Dec,
} from '@ee/quote-engine';
import type { z } from 'zod';
import { audit } from '../audit.js';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/session.guard.js';
import { MAILER, type Mailer, Notifier } from '../notify/notifier.js';
import { parseEmails, proposalMail } from '../notify/client-mail.js';
import { ENV, type Env } from '../env.js';
import { hash as tokenHash } from './share.controller.js';
import { PRISMA } from '../prisma.service.js';
import { approvalLimitMxn, canExportInternalXlsx, hasOfficeRole, isPlatformAdmin } from '../auth/authz.js';
import {
  canEditQuoteAsTeam,
  canView,
  canViewQuotes,
  canWorkQuotes,
  type RequestRef,
} from '../requests/request-policy.js';
import { trackTeamEdits } from './team-edits.js';
import { ZodPipe } from '../zod.pipe.js';
import { quoteWorkbook } from './quote-xlsx.js';
import { compareVersions } from './compare.js';
import {
  CORRECTION_PREFIX,
  PREPARER_SIGNED,
  isCorrecting,
  preparerIds,
  signatureSummary,
  signaturesNeeded,
  SUPER_ADMIN_SIGNED,
  signersThisRound,
} from './signatures.js';
import { approvalRules } from '../settings/settings.js';
import { agencyOfOffice, clientMailBrand, toBrand } from '../agency/brand.js';
import { type AgencyBrand, type ApprovalRules } from '@ee/contracts';
import {
  paymentLinkBody,
  tripBody,
  type TripSource,
  type WeTravel,
  WETRAVEL,
  WeTravelError,
} from '../integrations/wetravel.js';

type Tx = Prisma.TransactionClient;
export type FullVersion = QuoteVersion & {
  lines: QuoteLine[];
  fxRates: QuoteFxRate[];
  scenario: { name: string; requestId: string };
  reviews: (QuoteReview & { reviewer: { name: string } | null })[];
  deliveries: (ProposalDelivery & { sentBy: { name: string } })[];
};

const uuid = new ParseUUIDPipe({ version: '4' });
export const full = {
  lines: { orderBy: { position: 'asc' } },
  fxRates: { orderBy: { fromCurrency: 'asc' } },
  scenario: { select: { name: true, requestId: true } },
  reviews: { orderBy: { createdAt: 'asc' }, include: { reviewer: { select: { name: true } } } },
  deliveries: { orderBy: { createdAt: 'asc' }, include: { sentBy: { select: { name: true } } } },
} as const;
const EDITABLE = ['DRAFT', 'RETURNED'] as const;
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const conflict = () =>
  new ConflictException({
    code: 'VERSION_CONFLICT',
    message: 'La cotización cambió; recarga e inténtalo de nuevo',
  });

const asciiName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.-]+/g, '_');

const money = (x: Dec) => roundMoney(x, 2).toFixed(2);
// Json columns: a null clears the column; Prisma spells that DbNull.
const json = (x: unknown) => (x === null ? Prisma.DbNull : (x as Prisma.InputJsonValue));
const plan = (v: QuoteVersion) => (v.paymentPlan ? PaymentPlanInput.parse(v.paymentPlan) : null);

/** Per-student schedule from the rounded price; a plan that no longer fits the price becomes a warning. */
function schedule(v: FullVersion, price: Dec | null) {
  const p = plan(v);
  if (!p || !price) return { payments: null, warning: null };
  try {
    const payments = paymentSchedule(price, {
      ...p,
      depositRate: p.depositRate ? new D(p.depositRate) : null,
      depositAmount: p.depositAmount ? new D(p.depositAmount) : null,
      overrides: p.overrides?.map((o) => ({ ...o, amount: o.amount ? new D(o.amount) : null })),
    });
    return {
      payments: payments.map((x) => ({ number: x.number, dueDate: x.dueDate, amount: x.amount.toFixed(2) })),
      warning: null,
    };
  } catch (e) {
    if (!(e instanceof QuoteEngineError)) throw e;
    return { payments: null, warning: { code: 'PAYMENT_PLAN', message: `Plan de pagos: ${e.message}` } };
  }
}

/** Pure engine run over a stored version; also used by "Mi trabajo" for the headline price. */
export const engine = (v: QuoteVersion & { lines: QuoteLine[]; fxRates: QuoteFxRate[] }) =>
  calculateQuote({
    ...v,
    targetMarginRate: new D(v.targetMarginRate.toString()),
    lines: v.lines.map((l) => ({
      ...l,
      quantity: new D(l.quantity.toString()),
      unitCost: new D(l.unitCost.toString()),
    })),
    fxRates: Object.fromEntries(v.fxRates.map((f) => [f.fromCurrency, new D(f.rate.toString())])),
    mxnRate: v.mxnRate && v.saleCurrency !== 'MXN' ? new D(v.mxnRate.toString()) : null,
    // Versions priced before gratuities freed the course keep it informative (see freeCourseByRatio).
    studentsPerFreePlace: v.freeCourseByRatio ? v.studentsPerFreePlace : null,
    flight: flightOf(v),
  });

/** The stored plane ticket with exact decimals, or null. */
function flightOf(v: Pick<QuoteVersion, 'flight'>) {
  if (!v.flight) return null;
  const f = FlightInput.parse(v.flight);
  return { ...f, netCost: new D(f.netCost), finalPrice: new D(f.finalPrice) };
}

export type ProposalContact = { name: string | null; email: string | null; office: string | null };

/**
 * Who the school talks to: the commercial executive chosen in the request's team (Will, 2026-12-01),
 * else the assignee, else whoever asked for it; plus the request's office.
 */
export async function proposalContact(prisma: PrismaClient, r: TravelRequest): Promise<ProposalContact> {
  const [office, commercial] = await Promise.all([
    prisma.office.findUnique({ where: { id: r.officeId }, select: { name: true } }),
    prisma.requestMember.findFirst({
      where: { requestId: r.id, kind: 'COMMERCIAL' },
      select: { user: { select: { name: true, email: true } } },
    }),
  ]);
  const user =
    commercial?.user ??
    (await prisma.user.findUnique({
      where: { id: r.assigneeId ?? r.requesterId },
      select: { name: true, email: true },
    }));
  return { name: user?.name ?? null, email: user?.email ?? null, office: office?.name ?? null };
}

/** The proposal's photos in order: the chosen ones, or the single cover of versions made before. */
export const photoList = (v: Pick<QuoteVersion, 'photoIds' | 'coverAttachmentId'>) =>
  v.photoIds.length ? v.photoIds : v.coverAttachmentId ? [v.coverAttachmentId] : [];

/** Stock photo credits ("Ana Pérez / Pixabay") of the proposal's photos, once each, in photo order. */
export async function photoCredits(
  prisma: PrismaClient,
  v: Pick<QuoteVersion, 'photoIds' | 'coverAttachmentId'>,
) {
  const ids = photoList(v);
  if (!ids.length) return [];
  const rows = await prisma.requestAttachment.findMany({
    where: { id: { in: ids }, credit: { not: null } },
    select: { id: true, credit: true },
  });
  const by = new Map(rows.map((a) => [a.id, a.credit!]));
  return [...new Set(ids.map((id) => by.get(id)).filter((c): c is string => !!c))];
}

/** Client-safe proposal (PRD §PDF): price, group, validity and included concepts; never costs or margin. */
export function clientProposal(
  v: FullVersion,
  r: TravelRequest,
  brand: AgencyBrand,
  contact: ProposalContact | null = null,
  credits: string[] = [],
) {
  const dto = toDto(v);
  const { totals, validUntil, assumptions } = dto;
  return {
    id: v.id,
    number: v.number,
    scenarioName: v.scenario.name,
    authorized: v.status === 'APPROVED' || v.status === 'SENT',
    request: {
      id: r.id,
      folio: r.folio,
      groupName: r.groupName,
      city: r.city,
      countryCode: r.countryCode,
      departureDate: day(r.departureDate),
      returnDate: day(r.returnDate),
      clientName: r.clientName,
      contactName: r.contactName,
    },
    contact,
    participants: v.participants,
    chaperones: v.chaperones,
    saleCurrency: v.saleCurrency,
    pricePerParticipant: totals?.pricePerParticipant ?? null,
    pricePerParticipantMxn: totals?.pricePerParticipantMxn ?? null,
    validUntil,
    assumptions,
    paymentSchedule: dto.paymentSchedule,
    freePlaces: dto.freePlaces && { count: dto.freePlaces, benefit: dto.freePlaceBenefit },
    itinerary: dto.itinerary ?? [],
    /** "Ver itinerario completo en WeTravel": the linked trip's public page. */
    itineraryUrl: dto.wetravelTrip?.url ?? null,
    exclusions: dto.exclusions,
    includesNote: dto.includesNote,
    exclusionsNote: dto.exclusionsNote,
    links: dto.links,
    hasCover: !!v.coverAttachmentId,
    /** Photos served by index (0 = cover); credits only for stock photos. */
    photos: photoList(v).length,
    photoCredits: credits,
    // Prices only (no costs); shown when whoever quotes ticks it.
    volumePrices: v.showVolumePrices ? dto.volumePrices : null,
    // Only the winning proposal carries the payment link, the same one WeTravel's checkout shows.
    paymentUrl: r.wonVersionId === v.id ? r.wetravelUrl : null,
    brand: {
      name: brand.brandName ?? brand.name,
      logoUrl: brand.logoUrl,
      footer: brand.proposalFooter,
      primaryColor: brand.primaryColor,
      accentColor: brand.accentColor,
    },
    includes: v.lines
      // Base concepts start at zero; an unpriced one is not something the trip includes.
      .filter(
        (l) => !l.internalOnly && l.category === 'PER_PARTICIPANT' && l.unitCost.gt(0) && l.quantity.gt(0),
      )
      .map((l) => l.description)
      .concat(dto.flight?.addToCourse ? ['Boleto de avión'] : [])
      .concat(dto.extraIncludes)
      .filter((d, i, all) => all.indexOf(d) === i),
    /** Avión not added to the course: its own price per student, in its own currency. */
    airTicket:
      dto.flight && !dto.flight.addToCourse && totals?.flight
        ? { pricePerParticipant: totals.flight.pricePerParticipant, currency: dto.flight.currency }
        : null,
  };
}

/** Effective margin over price and group total in MXN (null when a non-MXN version has no MXN rate). */
function marginAndMxn(v: FullVersion) {
  const r = engine(v);
  const margin = r.groupPrice.gt(0) ? r.groupMargin.div(r.groupPrice) : new D(0);
  const rate = v.saleCurrency === 'MXN' ? new D(1) : v.mxnRate && new D(v.mxnRate.toString());
  return { margin, groupMxn: rate ? r.groupPrice.mul(rate) : null };
}

const pct = (x: Dec) => `${x.mul(100).toDecimalPlaces(2).toString()}%`;

/** The rule text when the version qualifies for auto-authorization, else null. */
export function autoApproval(rules: ApprovalRules, v: FullVersion): string | null {
  if (!rules.autoApprove) return null;
  const { margin, groupMxn } = marginAndMxn(v);
  const min = new D(rules.autoMinMarginRate);
  const max = new D(rules.autoMaxGroupMxn);
  if (!groupMxn || margin.lt(min) || groupMxn.gt(max)) return null;
  return `Autorizada por regla: margen ${pct(margin)} ≥ ${pct(min)} y total ${money(groupMxn)} MXN ≤ ${money(max)} MXN`;
}

export const REJECTED_PREFIX = 'Rechazada: ';
export const REVOKED_PREFIX = 'Aprobación revocada: ';
export const WITHDRAWN_COMMENT = 'Retirada de autorización para editar';
/** The requester turned an approved quote down: back to the approvers, signatures start over (Will, 2026-12-01). */
export const REVISION_PREFIX = 'Revisión solicitada: ';

type MaybePromise<T> = T | Promise<T>;

/**
 * One approved scenario per request (Will, 2026-11-06): an approved or sent version in another
 * scenario blocks sending this one to review or authorizing it. Locks the request row so two
 * approvers can't pick different scenarios at the same time.
 */
export async function assertOnlyApprovedScenario(tx: Tx, v: FullVersion) {
  const requestId = v.scenario.requestId;
  await tx.$queryRaw`SELECT 1 FROM travel_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
  const other = await tx.quoteVersion.findFirst({
    where: {
      status: { in: ['APPROVED', 'SENT'] },
      scenario: { requestId, id: { not: v.scenarioId } },
    },
    select: { scenario: { select: { name: true } } },
  });
  if (other)
    throw new ConflictException({
      code: 'SCENARIO_ALREADY_APPROVED',
      message: `Ya está aprobado el escenario «${other.scenario.name}»; solo puede haber uno por solicitud. Revoca esa aprobación para aprobar otro.`,
    });
}

/**
 * Once a scenario is approved, sent or sold, the others can't be opened, edited or duplicated
 * until that approval is revoked (Will, 2026-11-25).
 */
export async function assertScenarioOpen(
  db: Tx | PrismaClient,
  requestId: string,
  scenarioId: string | null, // null: a scenario about to be created
) {
  const picked = await db.quoteVersion.findFirst({
    where: {
      status: { in: ['APPROVED', 'SENT'] },
      scenario: { requestId, ...(scenarioId ? { id: { not: scenarioId } } : {}) },
    },
    select: { scenario: { select: { name: true } } },
  });
  // A scenario that was itself approved or sent stays open (historic imports send every option).
  const own =
    picked &&
    scenarioId &&
    (await db.quoteVersion.count({ where: { scenarioId, status: { in: ['APPROVED', 'SENT'] } } }));
  if (picked && !own)
    throw new ConflictException({
      code: 'SCENARIO_LOCKED',
      message: `Ya está aprobado el escenario «${picked.scenario.name}»; solo se puede abrir ese. Revoca su aprobación para abrir, crear o duplicar otro.`,
    });
}

/** Approvals given since the version last went back to the quoter, for the same calculation. */
function approvalsThisRound(v: FullVersion) {
  const hash = snapshotHash(v);
  return signersThisRound(v).filter((x) => x.calculationHash === hash);
}

/** The requester may not see costs (advisors): his accept / request-review answers carry only the state. */
const requesterView = (d: QuoteDto) => ({
  id: d.id,
  status: d.status,
  rowVersion: d.rowVersion,
  requesterAcceptedAt: d.requesterAcceptedAt,
  requesterAcceptedById: d.requesterAcceptedById,
});

/**
 * Requester acceptance after a status change: undefined = unchanged, false = cleared, or who accepted.
 * Reaching APPROVED counts as accepted when the requester signed it himself; back to review clears it.
 */
export function acceptanceAfter(
  v: Pick<FullVersion, 'status' | 'requesterAcceptedAt' | 'reviews'>,
  next: { status: string; decision?: string; reviewer?: null; accept?: true },
  requesterId: string,
  actorId: string,
): { by: string } | false | undefined {
  if (next.accept) return { by: actorId };
  if (next.status === 'IN_REVIEW' || next.status === 'RETURNED')
    return v.requesterAcceptedAt ? false : undefined;
  if (next.status !== 'APPROVED' || v.status === 'APPROVED') return undefined;
  const signers = signersThisRound(v).map((x) => x.reviewerId);
  if (next.decision === 'APPROVED' && next.reviewer !== null) signers.push(actorId);
  return signers.includes(requesterId) ? { by: requesterId } : undefined;
}

/** Live figures for the editor; frozen with a hash when the version goes to approval. */
function calculate(v: FullVersion) {
  const r = engine(v);
  return {
    directPerParticipant: money(r.directPerParticipant),
    sharedPerParticipant: money(r.sharedPerParticipant),
    /** SubTotal 2: what the % comisión applies to (all but the plane ticket). */
    programCostPerParticipant: money(r.programCostPerParticipant),
    costPerParticipant: money(r.costPerParticipant),
    marginPerParticipant: money(r.marginPerParticipant),
    pricePerParticipant: money(r.pricePerParticipant),
    groupPrice: money(r.groupPrice),
    groupMargin: money(r.groupMargin),
    pricePerParticipantMxn: r.pricePerParticipantMxn && money(r.pricePerParticipantMxn),
    groupMarginMxn: r.groupMarginMxn && money(r.groupMarginMxn),
    /** Avión in sale currency: tickets the group pays, its cost and final price per student. */
    flight: r.flight && {
      added: r.flight.added,
      currency: r.flight.currency,
      tickets: r.flight.tickets,
      groupCost: money(r.flight.groupCost),
      costPerParticipant: money(r.flight.costPerParticipant),
      pricePerParticipant: money(r.flight.pricePerParticipant),
      marginPerParticipant: money(r.flight.marginPerParticipant),
    },
    /** Per line, in sale currency and already multiplied by headcount where it applies. */
    lineTotals: r.lineTotals.map(money),
  };
}

export const VOLUME_SIZES = [15, 20, 25, 30, 35] as const;

/**
 * V2 volume table: price per student if the group had N students, same costs and margin; chaperones
 * grow with the free places earned (atGroupSize).
 * Derived from the version's inputs, so it stays out of the approval hash like `sheet`.
 */
export function volumePrices(v: FullVersion) {
  return VOLUME_SIZES.map((participants) => ({
    participants,
    pricePerParticipant: money(
      engine(atGroupSize(v, participants, v.studentsPerFreePlace)).pricePerParticipant,
    ),
  }));
}

/**
 * The EE sheet's subtotals (V2 layout). Derived from the same inputs as `totals`, so it stays out of
 * the approval hash: adding display rows must not invalidate approvals already given.
 */
function sheet(v: FullVersion) {
  const { byCategory: b } = engine(v);
  const chaperones = b.PER_CHAPERONE.plus(b.PER_STAFF);
  const participants = new D(v.participants);
  return {
    chaperonesTotal: money(chaperones),
    emergencyFund: money(b.CONTINGENCY),
    totalChaperones: money(chaperones.plus(b.CONTINGENCY)),
    leaderPerParticipant: money(safeDivide(chaperones.plus(b.CONTINGENCY), participants)),
    groupFixedTotal: money(b.PER_GROUP),
    groupFixedPerParticipant: money(safeDivide(b.PER_GROUP, participants)),
  };
}

/** What an approval vouches for: every input and the resulting figures (US-071, US-075). */
export function snapshotHash(v: FullVersion) {
  const {
    id: _i,
    scenarioId: _s,
    scenarioName: _n,
    requestId: _r,
    status: _st,
    rowVersion: _rv,
    createdAt: _c,
    updatedAt: _u,
    reviews: _rw,
    createdById: _cb,
    requesterAcceptedAt: _ra,
    requesterAcceptedById: _rb,
    warnings: _w,
    sheet: _sh,
    volumePrices: _vp,
    paymentSchedule: _ps,
    freePlaces: _fp,
    // Engine mode, already reflected in totals; kept out so older approvals keep their hash.
    freeCourseByRatio: _fc,
    // Review marks, not part of what gets signed.
    teamEdits: _te,
    lines,
    ...rest
  } = toDto(v);
  // Proposal fields added later enter the hash only when set, so earlier approvals keep their hash.
  const added = [
    'paymentPlan',
    'studentsPerFreePlace',
    'freePlaceBenefit',
    'itinerary',
    'coverAttachmentId',
    'flight',
    'wetravelTrip',
    'includesNote',
    'exclusionsNote',
  ] as const;
  for (const k of added) if (rest[k] === null) delete rest[k];
  if (!rest.links.length) delete (rest as { links?: unknown }).links;
  if (!rest.photoIds.length) delete (rest as { photoIds?: string[] }).photoIds;
  if (!rest.showVolumePrices) delete (rest as { showVolumePrices?: boolean }).showVolumePrices;
  const { exclusions, extraIncludes, ...kept } = rest;
  return calculationHash({
    ...kept,
    ...(exclusions.length ? { exclusions } : {}),
    ...(extraIncludes.length ? { extraIncludes } : {}),
    // Line notes came later: only a set note enters the hash.
    lines: lines.map(({ id: _l, note, ...l }) => (note ? { ...l, note } : l)),
  });
}

export type QuoteDto = ReturnType<typeof toDto>;

export function toDto(v: FullVersion) {
  const rated = new Set(v.fxRates.map((f) => f.fromCurrency));
  const flight = v.flight ? FlightInput.parse(v.flight) : null;
  const missingFx = [
    ...new Set([...v.lines.map((l) => l.currency), ...(flight?.addToCourse ? [flight.currency] : [])]),
  ].filter((c) => c !== v.saleCurrency && !rated.has(c));
  const pay = schedule(v, missingFx.length ? null : engine(v).pricePerParticipant);
  return {
    id: v.id,
    scenarioId: v.scenarioId,
    scenarioName: v.scenario.name,
    requestId: v.scenario.requestId,
    number: v.number,
    status: v.status,
    rowVersion: v.rowVersion,
    saleCurrency: v.saleCurrency,
    targetMarginRate: v.targetMarginRate.toFixed(),
    mxnRate: v.mxnRate?.toFixed() ?? null,
    participants: v.participants,
    chaperones: v.chaperones,
    staff: v.staff,
    validUntil: day(v.validUntil),
    assumptions: v.assumptions,
    paymentPlan: plan(v),
    studentsPerFreePlace: v.studentsPerFreePlace,
    freePlaceBenefit: v.freePlaceBenefit,
    freeCourseByRatio: v.freeCourseByRatio,
    itinerary: v.itinerary ? ItineraryDay.array().parse(v.itinerary) : null,
    exclusions: v.exclusions,
    extraIncludes: v.extraIncludes,
    coverAttachmentId: v.coverAttachmentId,
    photoIds: v.photoIds,
    wetravelTrip: v.wetravelTrip ? WeTravelTripLink.parse(v.wetravelTrip) : null,
    includesNote: v.includesNote,
    exclusionsNote: v.exclusionsNote,
    links: v.links ? ProposalLink.array().parse(v.links) : [],
    showVolumePrices: v.showVolumePrices,
    flight,
    teamEdits: TeamEdit.array().parse(v.teamEdits ?? []),
    paymentSchedule: pay.payments,
    freePlaces: v.studentsPerFreePlace ? freePlaces(v.participants, v.studentsPerFreePlace) : null,
    lines: v.lines.map((l) => ({
      id: l.id,
      category: l.category,
      description: l.description,
      quantity: l.quantity.toFixed(),
      unitCost: l.unitCost.toFixed(),
      currency: l.currency,
      lineTotal: l.quantity.mul(l.unitCost).toFixed(),
      internalOnly: l.internalOnly,
      costSource: l.costSource,
      note: l.note,
    })),
    fxRates: v.fxRates.map((f) => ({
      fromCurrency: f.fromCurrency,
      toCurrency: f.toCurrency,
      rate: f.rate.toFixed(),
      rateDate: day(f.rateDate),
      source: f.source,
    })),
    totals: missingFx.length ? null : calculate(v),
    volumePrices: missingFx.length ? null : volumePrices(v),
    sheet: missingFx.length ? null : sheet(v),
    warnings: [
      ...missingFx.map((c) => ({
        code: 'MISSING_FX',
        message: `Falta tipo de cambio ${c} → ${v.saleCurrency}`,
      })),
      ...(pay.warning ? [pay.warning] : []),
    ],
    deliveries: v.deliveries.map((d) => ({
      recipients: d.recipients,
      channel: d.channel,
      sentOn: day(d.sentOn),
      notes: d.notes,
      sentBy: d.sentBy.name,
    })),
    reviews: v.reviews.map((r) => ({
      decision: r.decision,
      reviewerId: r.reviewerId,
      reviewer: r.reviewer?.name ?? 'Regla automática',
      comment: r.comment,
      at: r.createdAt.toISOString(),
    })),
    /** Who built this version: with the assignee, a preparer for the signature rule (signatures.ts). */
    createdById: v.createdById,
    /** Set once whoever requested the quote accepted it; Enviar al colegio waits for it. */
    requesterAcceptedAt: v.requesterAcceptedAt?.toISOString() ?? null,
    requesterAcceptedById: v.requesterAcceptedById,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

/** Copies a version's inputs into a new DRAFT; approval state is never carried over (US-048). */
async function copyVersion(tx: Tx, src: FullVersion, scenarioId: string, number: number, userId: string) {
  return tx.quoteVersion.create({
    data: {
      scenarioId,
      number,
      saleCurrency: src.saleCurrency,
      targetMarginRate: src.targetMarginRate,
      mxnRate: src.mxnRate,
      participants: src.participants,
      chaperones: src.chaperones,
      staff: src.staff,
      validUntil: src.validUntil,
      assumptions: src.assumptions,
      paymentPlan: src.paymentPlan ?? Prisma.DbNull,
      studentsPerFreePlace: src.studentsPerFreePlace,
      freePlaceBenefit: src.freePlaceBenefit,
      itinerary: src.itinerary ?? Prisma.DbNull,
      exclusions: src.exclusions,
      extraIncludes: src.extraIncludes,
      coverAttachmentId: src.coverAttachmentId,
      photoIds: src.photoIds,
      showVolumePrices: src.showVolumePrices,
      flight: src.flight ?? Prisma.DbNull,
      wetravelTrip: src.wetravelTrip ?? Prisma.DbNull,
      includesNote: src.includesNote,
      exclusionsNote: src.exclusionsNote,
      links: src.links ?? Prisma.DbNull,
      createdById: userId,
      lines: {
        create: syncChaperoneLines(
          src.lines.map(({ id: _i, versionId: _v, ...l }) => ({
            ...l,
            quantity: l.quantity.toFixed(),
            unitCost: l.unitCost.toFixed(),
          })),
        ),
      },
      fxRates: {
        create: src.fxRates.map(({ id: _i, versionId: _v, createdAt: _c, ...f }) => f),
      },
    },
    include: full,
  });
}

/** Catalog phrases ticked by default ("Siempre marcado") for a scenario started without a template. */
async function defaultProposalItems(tx: Tx, agencyId: string) {
  const items = await tx.proposalItem.findMany({
    where: { agencyId, active: true, isDefault: true },
    orderBy: [{ position: 'asc' }, { label: 'asc' }],
  });
  return {
    extraIncludes: items.filter((i) => !i.excluded).map((i) => i.label),
    exclusions: items.filter((i) => i.excluded).map((i) => i.label),
  };
}

@Controller()
export class QuotesController {
  private readonly logger = new Logger(QuotesController.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly notifier: Notifier,
    @Inject(WETRAVEL) private readonly wetravel: WeTravel | null,
    @Inject(MAILER) private readonly mailer: Mailer | null,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Loads the request behind a quote; anything the user may not see is a 404 (US-004). */
  private async request(
    tx: Tx | PrismaClient,
    id: string,
    user: AuthUser,
    canSee: (u: AuthUser, r: RequestRef) => boolean = canViewQuotes,
  ): Promise<RequestRef & { id: string }> {
    const r = await tx.travelRequest.findUnique({ where: { id } });
    if (!r || !canSee(user, r) || r.status === 'DRAFT')
      throw new NotFoundException('Solicitud no encontrada');
    return r;
  }

  private assertWork(user: AuthUser, r: RequestRef) {
    if (!canWorkQuotes(user, r))
      throw new ForbiddenException(
        'Solo el cotizador asignado o el coordinador, con la solicitud en cotización',
      );
  }

  /** The approver who opened a correction of this version, while he still holds the role. */
  private correcting(user: AuthUser, r: RequestRef, v: Parameters<typeof isCorrecting>[0]) {
    return (
      r.status === 'QUOTING' && hasOfficeRole(user, r.officeId, ['APPROVER']) && isCorrecting(v, user.id)
    );
  }

  /** Edits a version: the quoter's people, or the approver correcting it. */
  private assertEditor(user: AuthUser, r: RequestRef, v: Parameters<typeof isCorrecting>[0]) {
    if (!this.correcting(user, r, v)) this.assertWork(user, r);
  }

  private async latest(tx: Tx, scenarioId: string) {
    return tx.quoteVersion.findFirstOrThrow({
      where: { scenarioId },
      orderBy: { number: 'desc' },
      include: full,
    });
  }

  /** US-047: one row per scenario with its latest version, for the comparison view. */
  @Get('requests/:id/scenarios')
  async list(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const r = await this.request(this.prisma, id, user);
    const scenarios = await this.prisma.quoteScenario.findMany({
      where: { requestId: id },
      include: {
        versions: {
          orderBy: { number: 'desc' },
          include: { ...full, createdBy: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return scenarios.map((s) => ({
      id: s.id,
      name: s.name,
      createdAt: s.createdAt.toISOString(),
      versions: s.versions.map((v) => ({ id: v.id, number: v.number, status: v.status })),
      latest: toDto(s.versions[0]!),
      preparedBy: s.versions[0]!.createdBy.name,
      policy: signatureSummary(s.versions[0]!, preparerIds(s.versions[0]!, r.assigneeId)),
    }));
  }

  /** US-029: a scenario starts with v1 as a DRAFT, group sizes taken from the request. */
  @Post('requests/:id/scenarios')
  async create(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(CreateScenario)) body: z.infer<typeof CreateScenario>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.travelRequest.findUnique({ where: { id } });
      if (!r || !canViewQuotes(user, r)) throw new NotFoundException('Solicitud no encontrada');
      this.assertWork(user, r);
      await assertScenarioOpen(tx, r.id, null);
      const template = body.templateId
        ? await tx.quoteTemplate.findFirst({
            where: { id: body.templateId, officeId: r.officeId, active: true },
          })
        : null;
      if (body.templateId && !template) throw new NotFoundException('Plantilla no encontrada');
      // Allowances count both travel days: return − departure + 1 (Finance, 2026-10-22).
      const tripDays = (r.returnDate.getTime() - r.departureDate.getTime()) / 86_400_000 + 1;
      const lines = template
        ? syncChaperoneLines(QuoteLineInput.array().parse(template.lines))
        : (
            await tx.conceptTemplate.findMany({
              where: { agencyId: user.agencyId, active: true, isBase: true },
              orderBy: [{ category: 'asc' }, { position: 'asc' }, { label: 'asc' }],
            })
          ).map((t) => ({
            category: t.category,
            description: t.label,
            quantity: String(t.perTripDay ? tripDays : 1),
            unitCost: '0',
            currency: body.saleCurrency,
            internalOnly: t.internalOnly,
          }));
      const scenario = await tx.quoteScenario.create({
        data: {
          requestId: id,
          name: body.name,
          createdById: user.id,
          versions: {
            create: {
              number: 1,
              saleCurrency: body.saleCurrency,
              participants: body.participants ?? r.participants,
              chaperones: body.chaperones ?? r.chaperones,
              staff: body.staff ?? r.staff,
              createdById: user.id,
              ...(template && {
                targetMarginRate: template.targetMarginRate,
                studentsPerFreePlace: template.studentsPerFreePlace,
                freePlaceBenefit: template.freePlaceBenefit,
                itinerary: template.itinerary ?? Prisma.DbNull,
                exclusions: template.exclusions,
                extraIncludes: template.extraIncludes,
                assumptions: template.assumptions,
              }),
              ...(!template && (await defaultProposalItems(tx, user.agencyId))),
              lines: {
                create: lines.map((l, position) => ({
                  ...l,
                  position,
                  quantity: new Prisma.Decimal(l.quantity),
                  unitCost: new Prisma.Decimal(l.unitCost),
                })),
              },
            },
          },
        },
        include: { versions: { include: full } },
      });
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.scenario.created',
        entityType: 'TravelRequest',
        entityId: id,
        correlationId: req.correlationId,
        diff: { scenarioId: scenario.id, name: scenario.name, templateId: template?.id ?? null },
      });
      return { id: scenario.id, name: scenario.name, latest: toDto(scenario.versions[0]!) };
    });
  }

  /** US-030: new scenario from the latest version of another; the original is untouched. */
  @Post('scenarios/:id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(DuplicateScenario)) body: z.infer<typeof DuplicateScenario>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const src = await tx.quoteScenario.findUnique({ where: { id } });
      if (!src) throw new NotFoundException('Escenario no encontrado');
      const r = await this.request(tx, src.requestId, user);
      this.assertWork(user, r);
      await assertScenarioOpen(tx, r.id, id);
      // An approved scenario is copied only after its approval is revoked (Will, 2026-11-23).
      if (await tx.quoteVersion.count({ where: { scenarioId: id, status: 'APPROVED' } }))
        throw new ConflictException({
          code: 'SCENARIO_APPROVED',
          message: 'Revoca la aprobación de este escenario antes de duplicarlo',
        });
      const scenario = await tx.quoteScenario.create({
        data: { requestId: r.id, name: body.name, createdById: user.id },
      });
      const v = await copyVersion(tx, await this.latest(tx, id), scenario.id, 1, user.id);
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.scenario.duplicated',
        entityType: 'TravelRequest',
        entityId: r.id,
        correlationId: req.correlationId,
        diff: { from: id, scenarioId: scenario.id },
      });
      return { id: scenario.id, name: scenario.name, latest: toDto(v) };
    });
  }

  /** Rename a scenario; once one of its versions reached the client the name is frozen (sent proposals are immutable). */
  @Patch('scenarios/:id')
  async rename(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(DuplicateScenario)) body: z.infer<typeof DuplicateScenario>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const scenario = await tx.quoteScenario.findUnique({ where: { id } });
      if (!scenario) throw new NotFoundException('Escenario no encontrado');
      this.assertWork(user, await this.request(tx, scenario.requestId, user));
      await assertScenarioOpen(tx, scenario.requestId, id);
      const sent = await tx.quoteVersion.count({
        where: { scenarioId: id, OR: [{ status: 'SENT' }, { deliveries: { some: {} } }] },
      });
      if (sent)
        throw new ConflictException({
          code: 'SCENARIO_SENT',
          message: 'Este escenario ya se envió al colegio; su nombre queda fijo',
        });
      if (body.name === scenario.name) return { id, name: scenario.name };
      await tx.quoteScenario.update({ where: { id }, data: { name: body.name } });
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.scenario.renamed',
        entityType: 'TravelRequest',
        entityId: scenario.requestId,
        correlationId: req.correlationId,
        diff: { scenarioId: id, from: scenario.name, to: body.name },
      });
      return { id, name: body.name };
    });
  }

  /** New version from the latest one, e.g. after it was sent (DATABASE.md: sent versions are immutable). */
  @Post('scenarios/:id/versions')
  async newVersion(@CurrentUser() user: AuthUser, @Req() req: Request, @Param('id', uuid) id: string) {
    return this.prisma.$transaction(async (tx) => {
      const scenario = await tx.quoteScenario.findUnique({ where: { id } });
      if (!scenario) throw new NotFoundException('Escenario no encontrado');
      this.assertWork(user, await this.request(tx, scenario.requestId, user));
      await assertScenarioOpen(tx, scenario.requestId, id);
      const last = await this.latest(tx, id);
      if ((EDITABLE as readonly string[]).includes(last.status))
        throw new ConflictException({
          code: 'DRAFT_EXISTS',
          message: `La versión ${last.number} sigue editable; modifícala en lugar de crear otra`,
        });
      const v = await copyVersion(tx, last, id, last.number + 1, user.id);
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.version.created',
        entityType: 'QuoteVersion',
        entityId: v.id,
        correlationId: req.correlationId,
        diff: { scenarioId: id, number: v.number, from: last.id },
      });
      return toDto(v);
    });
  }

  /** US-095: advisors compare proposals without seeing costs. */
  @Get('requests/:id/proposals')
  async proposals(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const r = await this.prisma.travelRequest.findUnique({ where: { id } });
    if (!r || !canView(user, r)) throw new NotFoundException('Solicitud no encontrada');
    const scenarios = await this.prisma.quoteScenario.findMany({
      where: { requestId: id },
      include: { versions: { orderBy: { number: 'desc' }, take: 1, include: full } },
      orderBy: { createdAt: 'asc' },
    });
    return scenarios.map((s) => {
      const v = s.versions[0]!;
      return {
        versionId: v.id,
        scenarioName: s.name,
        number: v.number,
        authorized: v.status === 'APPROVED' || v.status === 'SENT',
        sent: v.status === 'SENT',
        participants: v.participants,
        saleCurrency: v.saleCurrency,
        pricePerParticipant: toDto(v).totals?.pricePerParticipant ?? null,
      };
    });
  }

  /**
   * What may be shared with the client: price, group, validity and included concepts, never costs
   * or margin (PRD §PDF). Advisors can read it; `authorized` drives the pending legend.
   */
  @Get('quotes/:id/proposal')
  async proposal(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const v = await this.prisma.quoteVersion.findUnique({ where: { id }, include: full });
    const r = v && (await this.prisma.travelRequest.findUnique({ where: { id: v.scenario.requestId } }));
    if (!v || !r || !canView(user, r) || r.status === 'DRAFT')
      throw new NotFoundException('Cotización no encontrada');
    return {
      ...clientProposal(
        v,
        r,
        toBrand(await agencyOfOffice(this.prisma, r.officeId)),
        await proposalContact(this.prisma, r),
        await photoCredits(this.prisma, v),
      ),
      // Only for whoever requested it, while it waits for his "Aceptar" (never on the school's link).
      requesterStep:
        r.requesterId === user.id && v.status === 'APPROVED' && r.status === 'QUOTING'
          ? { accepted: !!v.requesterAcceptedAt, rowVersion: v.rowVersion }
          : null,
    };
  }

  /** Changes against the previous version of the same scenario (null when this is v1). */
  @Get('quotes/:id/compare')
  async compare(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const v = await this.prisma.quoteVersion.findUnique({ where: { id }, include: full });
    if (!v) throw new NotFoundException('Cotización no encontrada');
    await this.request(this.prisma, v.scenario.requestId, user);
    const prev = await this.prisma.quoteVersion.findFirst({
      where: { scenarioId: v.scenarioId, number: { lt: v.number } },
      orderBy: { number: 'desc' },
      include: full,
    });
    if (!prev) return { previous: null, fields: [], lines: [] };
    return {
      previous: { id: prev.id, number: prev.number, status: prev.status },
      ...compareVersions(toDto(prev), toDto(v)),
    };
  }

  @Get('quotes/:id')
  async get(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const v = await this.prisma.quoteVersion.findUnique({
      where: { id },
      include: full,
    });
    if (!v) throw new NotFoundException('Cotización no encontrada');
    await this.request(this.prisma, v.scenario.requestId, user);
    await assertScenarioOpen(this.prisma, v.scenario.requestId, v.scenarioId);
    return toDto(v);
  }

  /** PRD: internal XLSX with concepts, quantities, currency, cost, price, margin. Never for clients. */
  @Get('quotes/:id/export.xlsx')
  async exportXlsx(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Res() res: Response) {
    const v = await this.prisma.quoteVersion.findUnique({ where: { id }, include: full });
    if (!v) throw new NotFoundException('Cotización no encontrada');
    const ref = await this.request(this.prisma, v.scenario.requestId, user);
    await assertScenarioOpen(this.prisma, ref.id, v.scenarioId);
    if (!canExportInternalXlsx(user, ref.officeId))
      throw new ForbiddenException('Tu rol no tiene permiso para descargar el Excel interno');
    const r = await this.prisma.travelRequest.findUniqueOrThrow({ where: { id: ref.id } });
    const file = await quoteWorkbook(toDto(v), { folio: r.folio, groupName: r.groupName });
    res
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      // ASCII-only name: accents and spaces break the download name in some browsers and on Windows.
      .attachment(`${r.folio}-${asciiName(v.scenario.name)}-v${v.number}.xlsx`)
      .send(file);
  }

  /** Draft edit with optimistic lock; `lines`/`fxRates` replace the whole set (US-031, US-055). */
  @Patch('quotes/:id')
  async update(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(UpdateQuote)) body: z.infer<typeof UpdateQuote>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.quoteVersion.findUnique({
        where: { id },
        include: {
          scenario: true,
          fxRates: true,
          lines: { orderBy: { position: 'asc' } },
          reviews: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!v) throw new NotFoundException('Cotización no encontrada');
      const r = await this.request(tx, v.scenario.requestId, user);
      const correcting = this.correcting(user, r, v);
      const quoter = canWorkQuotes(user, r) || correcting;
      const team =
        !quoter &&
        canEditQuoteAsTeam(
          user,
          r,
          !!(await tx.requestMember.count({ where: { requestId: r.id, userId: user.id } })),
        );
      if (!team) this.assertEditor(user, r, v);
      await assertScenarioOpen(tx, v.scenario.requestId, v.scenarioId);
      if (!(EDITABLE as readonly string[]).includes(v.status))
        throw new ForbiddenException('Solo se editan versiones en borrador o devueltas');
      if (v.rowVersion !== body.rowVersion) throw conflict();

      const { lines: input, fxRates, rowVersion, validUntil, ...fields } = body;
      // Chaperones' seguro/kit/transfer always follow the student's (shared engine rule).
      // A saved line keeps its id (once), so the team's marks stay on it; anything else is new.
      const savedIds = new Set(v.lines.map((l) => l.id));
      const lines =
        input &&
        syncChaperoneLines(input).map(({ id: lineId, ...l }) => {
          const keep = lineId && savedIds.delete(lineId);
          return {
            ...l,
            id: keep ? lineId : randomUUID(),
            quantity: new Prisma.Decimal(l.quantity).toFixed(),
            unitCost: new Prisma.Decimal(l.unitCost).toFixed(),
          };
        });
      const previousEdits = TeamEdit.array().parse(v.teamEdits ?? []);
      const teamEdits =
        lines && (team || correcting || previousEdits.length)
          ? trackTeamEdits(
              previousEdits,
              v.lines.map((l) => ({ ...l, quantity: l.quantity.toFixed(), unitCost: l.unitCost.toFixed() })),
              lines,
              // The approver's corrections go orange too (Will, 2026-12-03).
              team || correcting ? { id: user.id, name: user.name } : null,
              new Date().toISOString(),
            )
          : undefined;
      const saleCurrency = fields.saleCurrency ?? v.saleCurrency;
      // Stored rates point at the old sale currency; silently re-labelling them would misprice.
      if (saleCurrency !== v.saleCurrency && !fxRates && v.fxRates.length)
        throw new BadRequestException({
          code: 'FX_REQUIRED',
          message: 'Al cambiar la moneda de venta, vuelve a capturar los tipos de cambio',
        });
      if (fxRates?.some((f) => f.fromCurrency === saleCurrency))
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'No se captura tipo de cambio de la moneda de venta consigo misma',
        });

      if (fields.photoIds) {
        const ok = await tx.requestAttachment.count({
          where: {
            id: { in: fields.photoIds },
            requestId: v.scenario.requestId,
            mimeType: { startsWith: 'image/' },
          },
        });
        if (ok !== fields.photoIds.length)
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: 'Las fotos deben ser imágenes JPG o PNG de esta solicitud',
          });
        // The first photo is the cover; old clients keep sending coverAttachmentId alone.
        fields.coverAttachmentId = fields.photoIds[0] ?? null;
      }
      if (fields.coverAttachmentId) {
        const cover = await tx.requestAttachment.findFirst({
          where: { id: fields.coverAttachmentId, requestId: v.scenario.requestId },
          select: { mimeType: true },
        });
        if (!cover?.mimeType.startsWith('image/'))
          throw new BadRequestException({
            code: 'VALIDATION_ERROR',
            message: 'La portada debe ser una imagen JPG o PNG adjunta a esta solicitud',
          });
      }
      const {
        targetMarginRate,
        targetPricePerParticipant,
        mxnRate,
        paymentPlan,
        itinerary,
        flight,
        wetravelTrip,
        links,
        ...rest
      } = fields;
      const { count } = await tx.quoteVersion.updateMany({
        where: { id, rowVersion },
        data: {
          ...rest,
          ...(targetMarginRate ? { targetMarginRate: new Prisma.Decimal(targetMarginRate) } : {}),
          ...(mxnRate !== undefined
            ? { mxnRate: mxnRate === null ? null : new Prisma.Decimal(mxnRate) }
            : {}),
          ...(validUntil !== undefined ? { validUntil: validUntil ? toDate(validUntil) : null } : {}),
          ...(paymentPlan !== undefined ? { paymentPlan: json(paymentPlan) } : {}),
          ...(itinerary !== undefined ? { itinerary: json(itinerary) } : {}),
          ...(flight !== undefined ? { flight: json(flight) } : {}),
          ...(wetravelTrip !== undefined ? { wetravelTrip: json(wetravelTrip) } : {}),
          ...(links !== undefined ? { links: links.length ? json(links) : Prisma.DbNull } : {}),
          ...(teamEdits ? { teamEdits: teamEdits.length ? json(teamEdits) : Prisma.DbNull } : {}),
          rowVersion: { increment: 1 },
          // Editing (e.g. after being returned) moves the version to the current gratuities rule.
          freeCourseByRatio: true,
        },
      });
      if (!count) throw conflict();
      if (lines) {
        await tx.quoteLine.deleteMany({ where: { versionId: id } });
        await tx.quoteLine.createMany({
          data: lines.map((l, position) => ({
            ...l,
            versionId: id,
            position,
            quantity: new Prisma.Decimal(l.quantity),
            unitCost: new Prisma.Decimal(l.unitCost),
          })),
        });
      }
      if (fxRates) {
        await tx.quoteFxRate.deleteMany({ where: { versionId: id } });
        await tx.quoteFxRate.createMany({
          data: fxRates.map((f) => ({
            ...f,
            versionId: id,
            toCurrency: saleCurrency,
            rate: new Prisma.Decimal(f.rate),
            rateDate: toDate(f.rateDate),
            capturedById: user.id,
          })),
        });
      }
      if (targetPricePerParticipant) await this.priceFromTarget(tx, id, targetPricePerParticipant);
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.version.updated',
        entityType: 'QuoteVersion',
        entityId: id,
        correlationId: req.correlationId,
        // Costs stay out of the log; the version itself is the record.
        diff: {
          fields: Object.keys(fields).concat(validUntil !== undefined ? ['validUntil'] : []),
          ...(lines ? { lines: lines.length } : {}),
          ...(team ? { by: 'commercial-team' } : {}),
          ...(fxRates
            ? { fxRates: fxRates.map((f) => ({ from: f.fromCurrency, rate: f.rate, source: f.source })) }
            : {}),
        },
      });
      return toDto(await tx.quoteVersion.findUniqueOrThrow({ where: { id }, include: full }));
    });
  }

  /** Typed final price → the margin that rounds back to exactly that price, from the saved lines. */
  private async priceFromTarget(tx: Tx, id: string, target: string) {
    const v = await tx.quoteVersion.findUniqueOrThrow({ where: { id }, include: full });
    const dto = toDto(v);
    if (!dto.totals)
      throw new BadRequestException({
        code: 'FX_REQUIRED',
        message: 'Registra los tipos de cambio antes de fijar el precio final',
      });
    const price = new D(target);
    let rate: Dec;
    try {
      rate = marginForPrice(engine(v), price);
    } catch (e) {
      if (!(e instanceof QuoteEngineError)) throw e;
      throw new BadRequestException({
        code: 'PRICE_BELOW_COST',
        message: `El precio final debe ser mayor que el costo por estudiante (${dto.totals.costPerParticipant} ${v.saleCurrency})`,
      });
    }
    const check = engine({ ...v, targetMarginRate: new Prisma.Decimal(rate.toFixed()) });
    if (!check.pricePerParticipant.eq(price))
      throw new BadRequestException({
        code: 'PRICE_UNREACHABLE',
        message: 'Ese precio no se alcanza con un % de seis decimales; captura el % de comisión',
      });
    await tx.quoteVersion.update({
      where: { id },
      data: { targetMarginRate: new Prisma.Decimal(rate.toFixed()) },
    });
  }

  /** US-045, US-051: only a complete, priced version with a validity date goes to review. */
  @Post('quotes/:id/submit')
  async submit(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReviewQuote)) body: z.infer<typeof ReviewQuote>,
  ) {
    const rules = await approvalRules(this.prisma, user.agencyId);
    let auto: string | null = null;
    let approvedAlone = false;
    const dto = await this.review(
      user,
      req,
      id,
      body.rowVersion,
      'quote.submitted_for_approval',
      async (v, r, tx) => {
        this.assertEditor(user, r, v);
        if (!(EDITABLE as readonly string[]).includes(v.status))
          throw new ForbiddenException('Solo se envían a autorización versiones en borrador o devueltas');
        const dto = toDto(v);
        const missing = [
          // Base concepts start at zero, so "has lines" is not enough.
          !dto.lines.some((l) => new D(l.lineTotal).gt(0)) && 'conceptos',
          !dto.validUntil && 'vigencia',
          !dto.totals && 'tipos de cambio',
          dto.warnings.some((w) => w.code === 'PAYMENT_PLAN') && 'plan de pagos',
        ].filter(Boolean);
        if (missing.length)
          throw new BadRequestException({
            code: 'INCOMPLETE_QUOTE',
            message: `Falta completar: ${missing.join(', ')}`,
          });
        await assertOnlyApprovedScenario(tx, v);
        auto = autoApproval(rules, v);
        // A rule approval is a formal policy exception (CLAUDE.md): recorded as its own review, audited.
        if (auto) return { status: 'APPROVED', decision: 'APPROVED', comment: auto, reviewer: null };
        // Will (2026-11-24): the super admin completes the whole process alone; his signature is the approval.
        if (isPlatformAdmin(user)) {
          approvedAlone = true;
          return { status: 'APPROVED', decision: 'APPROVED', comment: SUPER_ADMIN_SIGNED };
        }
        // An approver who sends his own work signs it; another approver gives the second signature.
        return hasOfficeRole(user, r.officeId, ['APPROVER'])
          ? { status: 'IN_REVIEW', decision: 'APPROVED', comment: PREPARER_SIGNED }
          : { status: 'IN_REVIEW' };
      },
    );
    void this.notifier.notify(
      { kind: auto || approvedAlone ? 'APPROVED' : 'REVIEW_REQUESTED', versionId: id },
      user.id,
    );
    return dto;
  }

  /** US-071, US-073: one office approver's signature, or two when a signer prepared or corrected it. */
  @Post('quotes/:id/approve')
  async approve(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReviewQuote)) body: z.infer<typeof ReviewQuote>,
  ) {
    let final = true;
    const dto = await this.review(user, req, id, body.rowVersion, 'quote.approved', async (v, r, tx) => {
      this.assertReviewer(user, v, r);
      this.assertWithinLimit(user, v);
      await assertOnlyApprovedScenario(tx, v);
      const earlier = approvalsThisRound(v);
      const sole = isPlatformAdmin(user);
      if (!sole && earlier.some((x) => x.reviewerId === user.id))
        throw new ForbiddenException('Ya autorizaste esta versión; falta la firma de otra persona');
      const comment = sole ? [SUPER_ADMIN_SIGNED, body.comment].filter(Boolean).join(': ') : body.comment;
      const signers = [
        ...earlier,
        { reviewerId: user.id, decision: 'APPROVED' as const, comment: comment ?? null },
      ];
      final = signers.length >= signaturesNeeded(signers, preparerIds(v, r.assigneeId));
      return final
        ? { status: 'APPROVED', decision: 'APPROVED', comment }
        : { status: 'IN_REVIEW', decision: 'APPROVED', comment: body.comment ?? 'Primera firma de dos' };
    });
    if (final) void this.notifier.notify({ kind: 'APPROVED', versionId: id }, user.id);
    return dto;
  }

  /** US-072: back to the quoter with a mandatory reason. */
  @Post('quotes/:id/return')
  async returnForChanges(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReturnQuote)) body: z.infer<typeof ReturnQuote>,
  ) {
    const action = body.reject ? 'quote.rejected' : 'quote.rejected_for_changes';
    // shortcut: a rejection is a return whose comment starts with REJECTED_PREFIX; add a decision if it needs its own status.
    const comment = body.reject ? `${REJECTED_PREFIX}${body.comment}` : body.comment;
    const current = await this.prisma.quoteVersion.findUnique({ where: { id }, select: { status: true } });
    // The approver correcting it hands it back to the quoter with his note: that copy is already the new version.
    const dto =
      current?.status === 'RETURNED'
        ? await this.review(user, req, id, body.rowVersion, action, (v, r) => {
            if (!this.correcting(user, r, v)) this.assertReviewer(user, v, r);
            return { status: 'RETURNED', decision: 'RETURNED', comment };
          })
        : // Will (2026-12-03): the returned version is frozen and the next one opens for the quoter.
          await this.reopen(user, req, id, body.rowVersion, action, comment);
    void this.notifier.notify({ kind: 'RETURNED', versionId: dto.id }, user.id);
    return dto;
  }

  /**
   * Takes back an authorization not yet sent, so another scenario can be the approved one.
   * Same people who can authorize; the version goes back to RETURNED with the reason, like "Rechazar".
   */
  @Post('quotes/:id/revoke')
  async revoke(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(RevokeApproval)) body: z.infer<typeof RevokeApproval>,
  ) {
    const dto = await this.review(user, req, id, body.rowVersion, 'quote.approval_revoked', (v, r) => {
      if (v.status !== 'APPROVED')
        throw new ForbiddenException('Solo se revoca una versión aprobada y no enviada');
      this.assertReviewer(user, { ...v, status: 'IN_REVIEW' }, r);
      return { status: 'RETURNED', decision: 'RETURNED', comment: `${REVOKED_PREFIX}${body.comment}` };
    });
    void this.notifier.notify({ kind: 'RETURNED', versionId: id }, user.id);
    return dto;
  }

  /**
   * The approver fixes a version himself (Will, 2026-11-23). The version in review or approved is
   * frozen as superseded and a new version is opened from it (Will, 2026-12-03, also in review).
   * He edits until he signs and sends it ("Firmar y enviar") or returns it to the quoter; having
   * corrected it, his signature then needs a second approver's.
   */
  /** The quoter accepts the commercial team's changes: the orange marks go away, the values stay. */
  @Post('quotes/:id/accept-team-edits')
  async acceptTeamEdits(@CurrentUser() user: AuthUser, @Req() req: Request, @Param('id', uuid) id: string) {
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.quoteVersion.findUnique({ where: { id }, include: full });
      if (!v) throw new NotFoundException('Cotización no encontrada');
      this.assertEditor(user, await this.request(tx, v.scenario.requestId, user), v);
      // Marks only, not content: the row version stays so an open sheet can still save.
      await tx.quoteVersion.update({ where: { id }, data: { teamEdits: Prisma.DbNull } });
      await audit(tx, {
        actorUserId: user.id,
        action: 'quote.team_edits.accepted',
        entityType: 'QuoteVersion',
        entityId: id,
        correlationId: req.correlationId,
        diff: { accepted: TeamEdit.array().parse(v.teamEdits ?? []).length },
      });
      return toDto(await tx.quoteVersion.findUniqueOrThrow({ where: { id }, include: full }));
    });
  }

  @Post('quotes/:id/correct')
  async correct(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReviewQuote)) body: z.infer<typeof ReviewQuote>,
  ) {
    const comment = body.comment ? `${CORRECTION_PREFIX}: ${body.comment}` : CORRECTION_PREFIX;
    return this.reopen(user, req, id, body.rowVersion, 'quote.correction_started', comment);
  }

  /**
   * Freezes a version in review or approved (SUPERSEDED, read-only) and opens the next one from it,
   * editable, carrying the reviewer's RETURNED note. Both keep the note in their history.
   */
  private reopen(
    user: AuthUser,
    req: Request,
    id: string,
    rowVersion: number,
    action: string,
    comment: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.quoteVersion.findUnique({ where: { id }, include: full });
      if (!v) throw new NotFoundException('Cotización no encontrada');
      const r = await this.request(tx, v.scenario.requestId, user);
      if (v.status !== 'IN_REVIEW' && v.status !== 'APPROVED')
        throw new ForbiddenException('La versión no está en revisión');
      this.assertReviewer(user, { ...v, status: 'IN_REVIEW' }, r);
      if (r.status !== 'QUOTING')
        throw new ForbiddenException('Solo se corrige o devuelve con la solicitud en cotización');
      const last = await this.latest(tx, v.scenarioId);
      if (last.id !== id)
        throw new ConflictException({ code: 'NOT_LATEST', message: 'Ya hay una versión más nueva' });
      const { count } = await tx.quoteVersion.updateMany({
        where: { id, rowVersion, status: v.status },
        data: { status: 'SUPERSEDED', rowVersion: { increment: 1 } },
      });
      if (!count) throw conflict();
      // Same preparer: returning or correcting doesn't make the approver its author (signatures.ts).
      const next = await copyVersion(tx, v, v.scenarioId, v.number + 1, v.createdById);
      await tx.quoteVersion.update({ where: { id: next.id }, data: { status: 'RETURNED' } });
      for (const versionId of [id, next.id])
        await tx.quoteReview.create({
          data: {
            versionId,
            reviewerId: user.id,
            decision: 'RETURNED',
            comment,
            calculationHash: snapshotHash(versionId === id ? v : next),
          },
        });
      await audit(tx, {
        actorUserId: user.id,
        action,
        entityType: 'QuoteVersion',
        entityId: id,
        correlationId: req.correlationId,
        diff: { to: next.id, status: { from: v.status, to: 'SUPERSEDED' }, number: next.number, comment },
      });
      return toDto(await tx.quoteVersion.findUniqueOrThrow({ where: { id: next.id }, include: full }));
    });
  }

  /**
   * The quoter takes back a version still waiting for authorization so it can be edited again
   * (Will, 2026-11-18). Only before full approval; any first signature is dropped with the round.
   */
  @Post('quotes/:id/withdraw')
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReviewQuote)) body: z.infer<typeof ReviewQuote>,
  ) {
    return this.review(user, req, id, body.rowVersion, 'quote.approval_withdrawn', (v, r) => {
      this.assertWork(user, r);
      if (v.status !== 'IN_REVIEW')
        throw new ForbiddenException('Solo se retira una versión que espera autorización');
      const comment = body.comment ? `${WITHDRAWN_COMMENT}: ${body.comment}` : WITHDRAWN_COMMENT;
      return { status: 'RETURNED', decision: 'RETURNED', comment };
    });
  }

  /** Whoever requested the quote accepts it once approved; then it can go to the school (Will, 2026-12-01). */
  @Post('quotes/:id/accept')
  async accept(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReviewQuote)) body: z.infer<typeof ReviewQuote>,
  ) {
    const dto = await this.review(
      user,
      req,
      id,
      body.rowVersion,
      'quote.requester_accepted',
      (v, r) => {
        this.assertRequester(user, v, r);
        if (v.requesterAcceptedAt) throw new ConflictException('Ya está aceptada');
        return { status: 'APPROVED', accept: true };
      },
      canView,
    );
    return requesterView(dto);
  }

  /** Or sends it back to the approvers with a reason; signatures start over and he accepts again after. */
  @Post('quotes/:id/request-review')
  async requestReview(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(RevokeApproval)) body: z.infer<typeof RevokeApproval>,
  ) {
    const dto = await this.review(
      user,
      req,
      id,
      body.rowVersion,
      'quote.requester_review_requested',
      (v, r) => {
        this.assertRequester(user, v, r);
        return { status: 'IN_REVIEW', decision: 'RETURNED', comment: `${REVISION_PREFIX}${body.comment}` };
      },
      canView,
    );
    void this.notifier.notify({ kind: 'REVIEW_REQUESTED', versionId: id }, user.id);
    return requesterView(dto);
  }

  private assertRequester(user: AuthUser, v: { status: string }, r: RequestRef) {
    if (r.requesterId !== user.id)
      throw new ForbiddenException('Solo quien solicitó la cotización puede aceptarla o pedir revisión');
    if (v.status !== 'APPROVED' || r.status !== 'QUOTING')
      throw new ForbiddenException('Solo una cotización aprobada y aún no enviada');
  }

  /** Branded email with a fresh 30-day school link; inside the send transaction, so a failed send records nothing. */
  private async emailProposal(
    tx: Tx,
    user: AuthUser,
    v: FullVersion,
    r: RequestRef & { id: string },
    to: string[],
    message: string | undefined,
    correlationId: string,
  ) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    const share = await tx.proposalShare.create({
      data: { versionId: v.id, tokenHash: tokenHash(token), expiresAt, createdById: user.id },
    });
    const request = await tx.travelRequest.findUniqueOrThrow({ where: { id: r.id } });
    const brand = clientMailBrand(await agencyOfOffice(tx, request.officeId), this.env.WEB_ORIGIN);
    try {
      await this.mailer!.send(
        proposalMail({
          to,
          folio: request.folio,
          groupName: request.groupName,
          url: `${brand.origin}/p/${token}`,
          brand,
          message,
          sender: user.name,
        }),
      );
    } catch (err) {
      // No addresses in logs: SMTP errors can echo recipients.
      this.logger.warn({ mail: 'proposal', code: (err as { code?: string }).code ?? 'UNKNOWN' });
      throw new BadGatewayException(
        'No se pudo enviar el correo; no se registró el envío. Intenta de nuevo.',
      );
    }
    // Count only: addresses are already in the delivery record.
    await audit(tx, {
      actorUserId: user.id,
      action: 'quote.emailed',
      entityType: 'QuoteVersion',
      entityId: v.id,
      correlationId,
      diff: { recipients: to.length, shareId: share.id, expiresAt: expiresAt.toISOString() },
    });
  }

  /** US-074, US-075: records the manual send; refused unless the approved calculation is unchanged. */
  @Post('quotes/:id/send')
  send(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(SendQuote)) body: z.infer<typeof SendQuote>,
  ) {
    return this.review(user, req, id, body.rowVersion, 'quote.sent', (v, r, tx) => {
      if (!(r.assigneeId === user.id || hasOfficeRole(user, r.officeId, ['OFFICE_ADMIN'])))
        throw new ForbiddenException('Solo el cotizador asignado o el coordinador');
      const approval = v.reviews.findLast((x) => x.decision === 'APPROVED');
      if (v.status !== 'APPROVED' || !approval)
        throw new ForbiddenException('No se puede enviar un viaje sin autorización');
      if (approval.calculationHash !== snapshotHash(v))
        throw new ConflictException({
          code: 'APPROVAL_STALE',
          message: 'La cotización cambió después de autorizarse; vuelve a enviarla a autorización',
        });
      if (!v.requesterAcceptedAt)
        throw new ConflictException({
          code: 'NOT_ACCEPTED',
          message: 'Falta que quien solicitó la cotización la acepte',
        });
      const to = body.emailClient ? parseEmails(body.recipients) : null;
      if (body.emailClient) {
        if (!this.mailer)
          throw new ServiceUnavailableException('El correo del cotizador no está configurado');
        if (body.channel !== 'EMAIL' || !to)
          throw new BadRequestException({
            code: 'BAD_RECIPIENTS',
            message: 'Para enviar por correo escribe hasta 10 correos separados por coma',
          });
      }
      return {
        status: 'SENT',
        after: async () => {
          if (to) await this.emailProposal(tx, user, v, r, to, body.message, req.correlationId);
          await tx.proposalDelivery.create({
            data: {
              versionId: v.id,
              sentById: user.id,
              recipients: body.recipients,
              channel: body.channel,
              sentOn: toDate(body.sentOn),
              notes: to
                ? [body.notes, 'Enviada por correo desde el cotizador'].filter(Boolean).join(' · ')
                : body.notes,
            },
          });
          await tx.travelRequest.updateMany({
            where: { id: r.id, status: 'QUOTING' },
            data: { status: 'SENT', version: { increment: 1 } },
          });
        },
      };
    });
  }

  /**
   * Publishes the winning proposal as a WeTravel payment link (price and payment plan per participant).
   * One link per request: a second call returns 409 with the existing URL.
   */
  /**
   * Price, paid and balance per student of the sold proposal's WeTravel trip, read live (Will,
   * 2026-11-23: "de WeTravel solo quiero el saldo del estudiante"). Nothing about families is stored.
   */
  @Get('requests/:id/wetravel/balances')
  async wetravelBalances(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    await this.request(this.prisma, id, user);
    const r = await this.prisma.travelRequest.findUniqueOrThrow({ where: { id } });
    const won = r.wonVersionId
      ? await this.prisma.quoteVersion.findUnique({ where: { id: r.wonVersionId } })
      : null;
    const linked =
      (won?.wetravelTrip ? WeTravelTripLink.safeParse(won.wetravelTrip).data?.uuid : undefined) ??
      r.wetravelTripUuid ??
      undefined;
    if (!linked && !r.wetravelLinkId)
      throw new NotFoundException(
        'Liga el viaje de WeTravel en la propuesta vendida (pestaña Propuesta › Itinerario)',
      );
    return this.weTravelCall(user, async (wt) => {
      const tripUuid = linked ?? (await wt.linkTrip(r.wetravelLinkId!));
      return { tripUuid, ...(await wt.tripBalances(tripUuid)) };
    });
  }

  /** Trips of EE's WeTravel account to link to a proposal; `q` (3+ letters) searches the title. */
  @Get('wetravel/trips')
  async wetravelTrips(@CurrentUser() user: AuthUser, @Query('q') q?: string) {
    return this.weTravelCall(user, (wt) =>
      wt.listTrips(typeof q === 'string' ? q.trim().slice(0, 100) : undefined),
    );
  }

  /** A trip's itinerary as proposal days, to copy into the editor (the quoter can still change it). */
  @Get('wetravel/trips/:uuid/itinerary')
  async wetravelItinerary(@CurrentUser() user: AuthUser, @Param('uuid') tripUuid: string) {
    if (!/^[\w-]{1,64}$/.test(tripUuid)) throw new NotFoundException('Viaje no encontrado');
    return this.weTravelCall(user, (wt) => wt.tripItinerary(tripUuid));
  }

  private async weTravelCall<T>(user: AuthUser, run: (wt: WeTravel) => Promise<T>): Promise<T> {
    // shortcut: the server's WeTravel key is EE's account; other agencies need their own key first (multi-agency step 5).
    if (!this.wetravel || user.agencyId !== EE_AGENCY_ID)
      throw new ServiceUnavailableException('WeTravel no está configurado en el servidor');
    try {
      return await run(this.wetravel);
    } catch (e) {
      if (!(e instanceof WeTravelError)) throw e;
      throw new BadGatewayException(e.message);
    }
  }

  @Post('quotes/:id/wetravel')
  async wetravelLink(@CurrentUser() user: AuthUser, @Req() req: Request, @Param('id', uuid) id: string) {
    const v = await this.prisma.quoteVersion.findUnique({ where: { id }, include: full });
    if (!v) throw new NotFoundException('Cotización no encontrada');
    const ref = await this.request(this.prisma, v.scenario.requestId, user);
    const r = await this.prisma.travelRequest.findUniqueOrThrow({ where: { id: ref.id } });
    if (!(r.assigneeId === user.id || hasOfficeRole(user, r.officeId, ['OFFICE_ADMIN'])))
      throw new ForbiddenException('Solo el cotizador asignado o el coordinador');
    if (r.status !== 'WON' || r.wonVersionId !== v.id)
      throw new ForbiddenException('Solo la propuesta vendida se publica en WeTravel');
    if (r.wetravelUrl)
      throw new ConflictException({
        code: 'WETRAVEL_EXISTS',
        message: `Ya existe la liga: ${r.wetravelUrl}`,
      });
    // shortcut: the server's WeTravel key is EE's account; other agencies need their own key first (multi-agency step 5).
    if (!this.wetravel || user.agencyId !== EE_AGENCY_ID)
      throw new ServiceUnavailableException('WeTravel no está configurado en el servidor');
    const dto = toDto(v);
    if (!dto.totals || dto.warnings.length)
      throw new BadRequestException('La cotización tiene avisos pendientes (tipo de cambio o plan de pagos)');
    let link;
    try {
      link = await this.wetravel.createPaymentLink(
        paymentLinkBody({
          folio: r.folio,
          groupName: r.groupName,
          departureDate: day(r.departureDate)!,
          returnDate: day(r.returnDate)!,
          currency: v.saleCurrency,
          price: dto.totals.pricePerParticipant,
          schedule: dto.paymentSchedule,
        }),
      );
    } catch (e) {
      if (!(e instanceof WeTravelError)) throw e;
      if (e.status === 400) throw new BadRequestException(e.message);
      throw new BadGatewayException(e.message);
    }
    return this.prisma.$transaction(async (tx) => {
      // shortcut: two simultaneous clicks can each create a link in WeTravel; only the first is kept here.
      const { count } = await tx.travelRequest.updateMany({
        where: { id: r.id, wetravelLinkId: null },
        data: { wetravelLinkId: link.uuid, wetravelUrl: link.checkoutUrl },
      });
      if (!count) throw new ConflictException({ code: 'WETRAVEL_EXISTS', message: 'Ya existe la liga' });
      await audit(tx, {
        actorUserId: user.id,
        action: 'request.wetravel_link',
        entityType: 'TravelRequest',
        entityId: r.id,
        correlationId: req.correlationId,
        diff: { versionId: v.id, wetravelLinkId: link.uuid },
      });
      return { wetravelUrl: link.checkoutUrl };
    });
  }

  /**
   * Will (2026-12-01): once a quote is authorized, the super admin or an authorizer creates the trip in
   * WeTravel. One trip per request: a later approved version updates it instead of creating another.
   */
  private async tripTarget(user: AuthUser, id: string) {
    const v = await this.prisma.quoteVersion.findUnique({ where: { id }, include: full });
    if (!v) throw new NotFoundException('Cotización no encontrada');
    const ref = await this.request(this.prisma, v.scenario.requestId, user);
    const r = await this.prisma.travelRequest.findUniqueOrThrow({ where: { id: ref.id } });
    if (!(isPlatformAdmin(user) || hasOfficeRole(user, r.officeId, ['APPROVER'])))
      throw new ForbiddenException('Solo el súper admin o quien autoriza viajes');
    if (!['APPROVED', 'SENT'].includes(v.status) || ['LOST', 'CANCELLED'].includes(r.status))
      throw new ForbiddenException('Solo una cotización autorizada se publica en WeTravel');
    const dto = toDto(v);
    if (!dto.totals || dto.warnings.length)
      throw new BadRequestException('La cotización tiene avisos pendientes (tipo de cambio o plan de pagos)');
    const p = clientProposal(v, r, toBrand(await agencyOfOffice(this.prisma, r.officeId)));
    const source: Omit<TripSource, 'photoUrls'> = {
      folio: r.folio,
      groupName: r.groupName,
      city: r.city,
      countryCode: r.countryCode,
      departureDate: day(r.departureDate)!,
      returnDate: day(r.returnDate)!,
      currency: v.saleCurrency,
      price: dto.totals.pricePerParticipant,
      schedule: dto.paymentSchedule,
      participants: v.participants,
      itinerary: p.itinerary,
      includes: p.includes,
      exclusions: p.exclusions,
      includesNote: p.includesNote,
      exclusionsNote: p.exclusionsNote,
    };
    return { v, r, source, photoIds: photoList(v) };
  }

  /** What "Crear viaje en WeTravel" will send, to confirm first (client-safe fields only). */
  @Get('quotes/:id/wetravel/trip')
  async wetravelTripPreview(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    const { r, source, photoIds } = await this.tripTarget(user, id);
    const body = this.tripBodyOr400({ ...source, photoUrls: [] });
    const option = body.trip_options[0];
    return {
      mode: r.wetravelTripUuid ? 'update' : 'create',
      title: body.title,
      startDate: body.start_date,
      endDate: body.end_date,
      destination: `${source.city}, ${source.countryCode}`,
      currency: body.currency,
      price: option.price / 100,
      deposit: option.deposit === undefined ? null : option.deposit / 100,
      installments: option.payment_plan?.installments.length ?? 0,
      maxPeople: body.max_people,
      photos: photoIds.length,
      days: source.itinerary.length,
      includes: body.included_items.length,
      excludes: body.excluded_items.length,
    };
  }

  @Post('quotes/:id/wetravel/trip')
  async wetravelTrip(@CurrentUser() user: AuthUser, @Req() req: Request, @Param('id', uuid) id: string) {
    const { v, r, source, photoIds } = await this.tripTarget(user, id);
    this.tripBodyOr400({ ...source, photoUrls: [] });
    // shortcut: the server's WeTravel key is EE's account; other agencies need their own key first (multi-agency step 5).
    if (!this.wetravel || user.agencyId !== EE_AGENCY_ID)
      throw new ServiceUnavailableException('WeTravel no está configurado en el servidor');
    const wt = this.wetravel;
    const photos = photoIds.length
      ? await this.prisma.requestAttachment.findMany({
          where: { id: { in: photoIds }, requestId: r.id, mimeType: { startsWith: 'image/' } },
          select: { id: true, fileName: true, mimeType: true, content: true },
        })
      : [];
    let trip;
    let warning: string | null = null;
    try {
      const photoUrls: string[] = [];
      for (const id of photoIds) {
        const a = photos.find((x) => x.id === id);
        if (!a) continue;
        try {
          photoUrls.push(
            await wt.uploadImage({ bytes: a.content, mimeType: a.mimeType, fileName: a.fileName }),
          );
        } catch (e) {
          if (!(e instanceof WeTravelError)) throw e;
          // Will (2026-12-03): WeTravel refused a photo (403); the trip still goes, without photos, and says so.
          photoUrls.length = 0;
          warning = `${e.message}. El viaje se ${r.wetravelTripUuid ? 'actualizó' : 'creó'} sin fotos; agrégalas en WeTravel.`;
          break;
        }
      }
      trip = await wt.saveTrip(tripBody({ ...source, photoUrls }), r.wetravelTripUuid ?? undefined);
    } catch (e) {
      if (!(e instanceof WeTravelError)) throw e;
      if (e.status === 400) throw new BadRequestException(e.message);
      throw new BadGatewayException(e.message);
    }
    return this.prisma.$transaction(async (tx) => {
      // shortcut: two simultaneous first clicks can each create a trip in WeTravel; only the first is kept here.
      const { count } = await tx.travelRequest.updateMany({
        where: { id: r.id, wetravelTripUuid: r.wetravelTripUuid },
        data: {
          wetravelTripUuid: trip.uuid,
          wetravelTripUrl: trip.url,
          wetravelTripVersionId: v.id,
          // The trip's checkout is the payment link when none was made before.
          ...(!r.wetravelUrl && trip.checkoutUrl ? { wetravelUrl: trip.checkoutUrl } : {}),
        },
      });
      if (!count) throw new ConflictException({ code: 'WETRAVEL_EXISTS', message: 'Ya existe el viaje' });
      await audit(tx, {
        actorUserId: user.id,
        action: r.wetravelTripUuid ? 'request.wetravel_trip_update' : 'request.wetravel_trip',
        entityType: 'TravelRequest',
        entityId: r.id,
        correlationId: req.correlationId,
        diff: { versionId: v.id, wetravelTripUuid: trip.uuid },
      });
      return { wetravelTripUrl: trip.url, wetravelTripVersionId: v.id, warning };
    });
  }

  private tripBodyOr400(s: TripSource) {
    try {
      return tripBody(s);
    } catch (e) {
      if (e instanceof WeTravelError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Role policy "tope de autorización": compared on the group price in pesos. */
  private assertWithinLimit(user: AuthUser, v: FullVersion) {
    const limit = approvalLimitMxn(user);
    if (limit === null) return;
    const { groupPrice } = engine(v);
    const rate = v.saleCurrency === 'MXN' ? new D(1) : v.mxnRate && new D(v.mxnRate.toString());
    if (!rate)
      throw new ForbiddenException(
        'Tu autorización tiene tope en pesos: captura el tipo de cambio a MXN de la cotización',
      );
    if (groupPrice.mul(rate).gt(limit))
      throw new ForbiddenException(
        `El total del grupo supera tu tope de autorización (${limit} MXN); debe autorizarlo alguien con un tope mayor`,
      );
  }

  private assertReviewer(user: AuthUser, v: FullVersion, r: RequestRef) {
    if (!hasOfficeRole(user, r.officeId, ['APPROVER']))
      throw new ForbiddenException('Necesitas el privilegio "Autorizar viaje"');
    if (v.status !== 'IN_REVIEW') throw new ForbiddenException('La versión no está en revisión');
  }

  private review(
    user: AuthUser,
    req: Request,
    id: string,
    rowVersion: number,
    action: string,
    decide: (
      v: FullVersion,
      r: RequestRef & { id: string },
      tx: Tx,
    ) => MaybePromise<{
      status: 'IN_REVIEW' | 'APPROVED' | 'RETURNED' | 'SENT';
      decision?: 'APPROVED' | 'RETURNED';
      comment?: string;
      /** null = approved by an Administración rule, not by the acting user. */
      reviewer?: null;
      /** The requester accepts the approved quote. */
      accept?: true;
      after?: () => Promise<unknown>;
    }>,
    canSee?: (u: AuthUser, r: RequestRef) => boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const v = await tx.quoteVersion.findUnique({ where: { id }, include: full });
      if (!v) throw new NotFoundException('Cotización no encontrada');
      const r = await this.request(tx, v.scenario.requestId, user, canSee);
      const next = await decide(v, r, tx);
      if (v.rowVersion !== rowVersion) throw conflict();
      const accepted = acceptanceAfter(v, next, r.requesterId, user.id);
      const { count } = await tx.quoteVersion.updateMany({
        where: { id, rowVersion },
        data: {
          status: next.status,
          rowVersion: { increment: 1 },
          ...(next.status === 'APPROVED' ? { teamEdits: Prisma.DbNull } : {}),
          ...(accepted === undefined
            ? {}
            : accepted
              ? { requesterAcceptedAt: new Date(), requesterAcceptedById: accepted.by }
              : { requesterAcceptedAt: null, requesterAcceptedById: null }),
        },
      });
      if (!count) throw conflict();
      if (next.decision)
        await tx.quoteReview.create({
          data: {
            versionId: id,
            reviewerId: next.reviewer === null ? null : user.id,
            decision: next.decision,
            comment: next.comment,
            calculationHash: snapshotHash(v),
          },
        });
      await next.after?.();
      await audit(tx, {
        actorUserId: user.id,
        action,
        entityType: 'QuoteVersion',
        entityId: id,
        correlationId: req.correlationId,
        diff: {
          status: { from: v.status, to: next.status },
          ...(next.comment ? { comment: next.comment } : {}),
          ...(next.reviewer === null ? { approvedBy: 'rule' } : {}),
        },
      });
      return toDto(await tx.quoteVersion.findUniqueOrThrow({ where: { id }, include: full }));
    });
  }
}
