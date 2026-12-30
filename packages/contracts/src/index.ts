import { z } from 'zod';
import es from 'zod/v4/locales/es.js';

// Users read these messages (Will, 2026-12-01: "Too small: expected string…"): Spanish wherever a schema has no own text.
z.config(es());

/** Money travels as a decimal string in JSON (API_SPEC.md), never as a number. */
export const DecimalString = z.string().regex(/^-?\d+(\.\d{1,6})?$/, 'Importe decimal inválido');

export const CurrencyCode = z.enum(['MXN', 'USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD']);
export type CurrencyCode = z.infer<typeof CurrencyCode>;

export const Money = z.object({ amount: DecimalString, currency: CurrencyCode });
export type Money = z.infer<typeof Money>;

export const ApiError = z.object({
  code: z.string(),
  message: z.string(),
  correlationId: z.string(),
  details: z.array(z.unknown()),
});
export type ApiError = z.infer<typeof ApiError>;

export const HealthResponse = z.object({ status: z.literal('ok') });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const RoleName = z.enum(['ADVISOR', 'QUOTER', 'APPROVER', 'OFFICE_ADMIN', 'SYSTEM_ADMIN', 'AUDITOR']);
export type RoleName = z.infer<typeof RoleName>;

const Email = z
  .email()
  .max(254)
  .transform((e) => e.toLowerCase());
const Name = z.string().trim().min(1).max(120);

export const CreateOffice = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9-]{2,20}$/, 'Código: 2–20 mayúsculas, dígitos o guiones'),
  name: Name,
});
export type CreateOffice = z.infer<typeof CreateOffice>;
/** Rename, recode or (de)activate; deactivating keeps the office's history. */
export const UpdateOffice = CreateOffice.partial()
  .extend({ active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0, { message: 'Nada que cambiar' });
export type UpdateOffice = z.infer<typeof UpdateOffice>;

export const OfficeRoleInput = z.strictObject({ officeId: z.uuid(), role: RoleName });
export type OfficeRoleInput = z.infer<typeof OfficeRoleInput>;

export const InviteUser = z.strictObject({ email: Email, name: Name, officeId: z.uuid(), role: RoleName });
export type InviteUser = z.infer<typeof InviteUser>;
/** Offices a user works in (V2 "oficinas con acceso"); the user's privileges apply in each one. */
export const UserOffices = z.strictObject({ officeIds: z.array(z.uuid()).min(1).max(200) });
export type UserOffices = z.infer<typeof UserOffices>;

/** What each role may do beyond its fixed workflow steps; SYSTEM_ADMIN always has everything. */
export const RolePolicyInput = z
  .strictObject({
    /** Acts in every office, not only where it was granted (e.g. a national auditor). */
    allOffices: z.boolean(),
    /** "Ver": sees the office's requests at all; without it the office is invisible to this role. */
    canView: z.boolean(),
    /** "Crear": opens new requests. */
    canCreate: z.boolean(),
    /** "Editar": edits requests and quotes it takes part in (requester, quoter or coordinator). */
    canEdit: z.boolean(),
    /** "Borrar": cancels requests and retires other people's templates (nothing is hard-deleted). */
    canDelete: z.boolean(),
    /** Sees quotes with internal costs, margins and commissions. */
    viewInternalCosts: z.boolean(),
    /** Downloads the internal Excel; requires viewInternalCosts. */
    exportInternalXlsx: z.boolean(),
    /** Highest group price in MXN this role may approve; null = no limit. */
    approvalLimitMxn: z
      .string()
      .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Monto en pesos, hasta 2 decimales')
      .nullable(),
  })
  .refine((p) => p.viewInternalCosts || !p.exportInternalXlsx, {
    message: 'Para exportar el Excel interno hay que poder ver costos internos',
    path: ['exportInternalXlsx'],
  });
export type RolePolicyInput = z.infer<typeof RolePolicyInput>;
export const EditableRole = RoleName.exclude(['SYSTEM_ADMIN']);
export type EditableRole = z.infer<typeof EditableRole>;

export const Me = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  roles: z.array(z.object({ officeId: z.uuid(), role: RoleName })),
  policies: z.partialRecord(EditableRole, RolePolicyInput).optional(),
  /** System admin of Estudiantes Embajadores: registers other agencies. */
  platformAdmin: z.boolean().optional(),
  /** Set while a system admin views the app as this user (read only). */
  simulatedBy: z.object({ id: z.uuid(), name: z.string(), email: z.string() }).optional(),
});

export const StartSimulation = z.strictObject({ userId: z.uuid() });
export type StartSimulation = z.infer<typeof StartSimulation>;
export type Me = z.infer<typeof Me>;

// ---- Travel requests (PRD §6) ----

/** Sanity cap so a typo can't create a 10 000-person group; tune with EE. */
export const MAX_GROUP_SIZE = 1000;

const IsoDate = z.iso.date();
const ShortText = (max: number) => z.string().trim().min(1, 'No puede quedar vacío').max(max);
const OptionalText = (max: number) => z.string().trim().max(max).optional();

const regionNames = new Intl.DisplayNames(['es'], { type: 'region' });
// Non-country ICU regions (EU, UN, pseudo-locales…); XK (Kosovo) is kept on purpose.
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);

/** ISO 3166-1 alpha-2 country in ICU, excluding aliases like UK→GB (unknown codes echo back from DisplayNames). */
export const isCountryCode = (c: string): boolean =>
  /^[A-Z]{2}$/.test(c) &&
  !NOT_COUNTRIES.has(c) &&
  regionNames.of(c) !== c &&
  new Intl.Locale(`und-${c}`).region === c;

/** Countries with Spanish names, sorted; computed once. */
export const COUNTRIES: readonly { code: string; name: string }[] = Array.from({ length: 26 * 26 }, (_, i) =>
  String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)),
)
  .filter(isCountryCode)
  .map((code) => ({ code, name: regionNames.of(code)! }))
  .sort((a, b) => a.name.localeCompare(b.name, 'es'));

export const CountryCode = z.string().refine(isCountryCode, 'País no reconocido');

export const BudgetBasis = z.enum(['TOTAL', 'PER_PARTICIPANT']);
export const Budget = z.strictObject({
  amount: DecimalString.refine((a) => !a.startsWith('-'), 'El presupuesto no puede ser negativo'),
  currency: CurrencyCode,
  basis: BudgetBasis,
});
export type Budget = z.infer<typeof Budget>;

export const Priority = z.enum(['LOW', 'NORMAL', 'HIGH']);
export const RequestStatus = z.enum(['DRAFT', 'SUBMITTED', 'QUOTING', 'SENT', 'WON', 'LOST', 'CANCELLED']);
export type RequestStatus = z.infer<typeof RequestStatus>;

/** Structured trip details (V2 "Especificaciones"); each block is free text. */
export const TripSpecs = z.strictObject({
  accommodation: OptionalText(2000),
  receivingSchool: OptionalText(2000),
  courses: OptionalText(2000),
  transfersMeals: OptionalText(2000),
  flightsExcursions: OptionalText(2000),
  insuranceAccessibility: OptionalText(2000),
  notIncluded: OptionalText(2000),
  meals: OptionalText(2000),
  /** One included service per line. */
  included: OptionalText(4000),
  /** Configurable extra fields, one "Nombre: valor" per line. */
  extra: OptionalText(4000),
});
export type TripSpecs = z.infer<typeof TripSpecs>;

const requestFields = {
  groupName: ShortText(150),
  clientName: OptionalText(150),
  program: OptionalText(150),
  contactName: OptionalText(150),
  contactEmail: z.email().max(200).optional(),
  city: ShortText(150),
  countryCode: CountryCode,
  departureDate: IsoDate,
  returnDate: IsoDate,
  participants: z.number().int().min(1).max(MAX_GROUP_SIZE),
  chaperones: z.number().int().min(0).max(MAX_GROUP_SIZE),
  staff: z.number().int().min(0).max(MAX_GROUP_SIZE),
  budget: Budget.nullable().optional(),
  requirements: OptionalText(4000),
  commercialNotes: OptionalText(4000),
  priority: Priority,
  dueDate: IsoDate.optional(),
  specifications: TripSpecs.nullable().optional(),
};

/** Every request field, each optional: what a sheet importer may propose for the form. */
export const RequestDraft = z.object(requestFields).partial();
export type RequestDraft = z.infer<typeof RequestDraft>;

const datesInOrder = (r: { departureDate?: string; returnDate?: string }) =>
  !r.departureDate || !r.returnDate || r.returnDate >= r.departureDate;
const datesMessage = { message: 'El regreso no puede ser anterior a la salida', path: ['returnDate'] };

export const CreateRequest = z
  .strictObject({
    officeId: z.uuid(),
    ...requestFields,
    // Defaults only on create: in a partial update they would silently reset stored values.
    chaperones: requestFields.chaperones.default(0),
    staff: requestFields.staff.default(0),
    priority: Priority.default('NORMAL'),
  })
  .refine(datesInOrder, datesMessage);
export type CreateRequest = z.infer<typeof CreateRequest>;

/** Partial edit; `version` is the optimistic-lock token the client last read (US-142). */
export const UpdateRequest = z
  .strictObject({ ...z.object(requestFields).partial().shape, version: z.number().int().min(1) })
  .refine(datesInOrder, datesMessage);
export type UpdateRequest = z.infer<typeof UpdateRequest>;

/** 3 MB file as base64 (4/3 overhead), sniffed server-side against an allowlist. */
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
export const UploadAttachment = z.strictObject({
  fileName: ShortText(200),
  fileBase64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4),
  /** Files it into that proposal's expediente; the version must belong to the request. */
  versionId: z.uuid().optional(),
});
/** Request team (V2): one commercial executive and up to 20 support people, all from the request's office. */
export const SetRequestTeam = z
  .strictObject({
    commercialExecutiveId: z.uuid().nullable(),
    supportIds: z.array(z.uuid()).max(20),
  })
  .refine(
    (t) =>
      new Set(t.supportIds).size === t.supportIds.length &&
      !t.supportIds.includes(t.commercialExecutiveId ?? ''),
    {
      message: 'Cada persona aparece una sola vez en el equipo',
      path: ['supportIds'],
    },
  );

/** School link (V2 portal): days until it stops working. */
/** A person at a school, for the "ficha por colegio"; the school is the request's client name. */
export const CreateSchoolContact = z.strictObject({
  officeId: z.uuid(),
  schoolName: ShortText(200),
  /** The ficha's key, so a renamed client keeps its contacts. */
  key: z.string().min(1).max(200).optional(),
  name: ShortText(150),
  role: OptionalText(150),
  email: z.email().max(200).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d][\d\s()-]{6,24}$/, 'Teléfono no válido')
    .optional(),
});

/** The school's acceptance on the shared link: who signs and with what position. */
export const AcceptProposal = z.strictObject({
  signerName: ShortText(150),
  signerRole: ShortText(150),
  accepted: z.literal(true),
});

export const CreateProposalShare = z.strictObject({ days: z.number().int().min(1).max(90).default(30) });

export const VersionOnly = z.strictObject({ version: z.number().int().min(1) });
export const AssignRequest = z.strictObject({ assigneeId: z.uuid(), version: z.number().int().min(1) });
export const CancelRequest = z.strictObject({ reason: ShortText(1000), version: z.number().int().min(1) });
/** Permanent delete of an archived request: the user retypes its folio to confirm. */
export const PurgeRequest = z.strictObject({ folio: z.string().trim().toUpperCase().max(40) });
export const CreateComment = z.strictObject({ body: ShortText(2000) });
/** Client's answer to a sent request (PRD F-06): the one winning sent version, or why it was lost. */
export const RecordOutcome = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('WON'), versionId: z.uuid(), version: z.number().int().min(1) }),
  z.strictObject({ outcome: z.literal('LOST'), reason: ShortText(1000), version: z.number().int().min(1) }),
]);

export const ListRequestsQuery = z.strictObject({
  officeId: z.uuid().optional(),
  status: RequestStatus.optional(),
  assignedToMe: z.enum(['true', 'false']).optional(),
  /** V2 tabs: En cotización, Por aprobar, Aprobadas, Enviadas / negociación, Vendidas. */
  stage: z.enum(['QUOTING', 'APPROVAL', 'APPROVED', 'SENT', 'WON']).optional(),
  /** "true" lists only archived requests; by default they are hidden. */
  archived: z.enum(['true', 'false']).optional(),
  /** Folio (exact), or group, school or city (contains). */
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListRequestsQuery = z.infer<typeof ListRequestsQuery>;

export const QuoteVersionStatus = z.enum([
  'DRAFT',
  'IN_REVIEW',
  'RETURNED',
  'APPROVED',
  'SENT',
  'SUPERSEDED',
]);
export type QuoteVersionStatus = z.infer<typeof QuoteVersionStatus>;

/** Per student, per client chaperone, per EE staff, fixed for the group, emergency fund. */
export const LineCategory = z.enum([
  'PER_PARTICIPANT',
  'PER_CHAPERONE',
  'PER_STAFF',
  'PER_GROUP',
  'CONTINGENCY',
]);
export type LineCategory = z.infer<typeof LineCategory>;

const NonNegative = DecimalString.refine((a) => !a.startsWith('-'), 'No puede ser negativo');
const groupCounts = {
  participants: requestFields.participants,
  chaperones: requestFields.chaperones,
  staff: requestFields.staff,
};

/** Counts default to the request's on the server, so they are optional here. */
export const CreateScenario = z.strictObject({
  name: ShortText(150),
  saleCurrency: CurrencyCode,
  /** Start from an office template instead of the catalog's base concepts. */
  templateId: z.uuid().optional(),
  ...z.object(groupCounts).partial().shape,
});
export type CreateScenario = z.infer<typeof CreateScenario>;

export const DuplicateScenario = z.strictObject({ name: ShortText(150) });

export const QuoteLineInput = z.strictObject({
  category: LineCategory,
  description: ShortText(300),
  quantity: NonNegative,
  unitCost: NonNegative,
  currency: CurrencyCode,
  internalOnly: z.boolean().default(false),
  costSource: OptionalText(300),
  note: OptionalText(300),
});
export type QuoteLineInput = z.infer<typeof QuoteLineInput>;

/**
 * A concept the request's commercial team changed, added or removed (Will, 2026-12-03): shown in
 * orange with the value before, until the quoter accepts it or the scenario is approved.
 */
export const TeamEdit = z.object({
  kind: z.enum(['ADDED', 'CHANGED', 'REMOVED']),
  /** null once the line is gone (REMOVED). */
  lineId: z.uuid().nullable(),
  description: z.string(),
  /** Values before the team's edit, only for the fields that still differ. */
  from: z
    .object({ description: z.string(), quantity: z.string(), unitCost: z.string(), currency: z.string() })
    .partial(),
  byId: z.uuid(),
  byName: z.string(),
  at: z.string(),
});
export type TeamEdit = z.infer<typeof TeamEdit>;

/** Units of the sale currency per 1 `fromCurrency`, frozen with its date and source (FORMULAS.md §11). */
export const FxRateInput = z.strictObject({
  fromCurrency: CurrencyCode,
  rate: DecimalString.refine((r) => Number(r) > 0, 'El tipo de cambio debe ser mayor que cero'),
  rateDate: IsoDate,
  source: z.string().trim().min(1, 'Indica la fuente del tipo de cambio (p. ej. Banxico)').max(150),
});
export type FxRateInput = z.infer<typeof FxRateInput>;

/** Official EE rate (V2 "Tipos de cambio oficiales"): units of `toCurrency` per 1 `fromCurrency`. */
export const OfficialRateInput = z
  .strictObject({
    fromCurrency: CurrencyCode,
    toCurrency: CurrencyCode,
    rate: DecimalString.refine((r) => Number(r) > 0, 'El tipo de cambio debe ser mayor que cero'),
    rateDate: IsoDate,
    source: ShortText(150),
  })
  .refine((r) => r.fromCurrency !== r.toCurrency, {
    message: 'Las monedas deben ser distintas',
    path: ['toCurrency'],
  });
export type OfficialRateInput = z.infer<typeof OfficialRateInput>;

/** Days before each overdue alert fires (Administración → Alertas); 0 turns that alert off. */
export const AlertSettings = z.strictObject({
  unquotedDays: z.number().int().min(0).max(90),
  reviewDays: z.number().int().min(0).max(90),
  sentNoAnswerDays: z.number().int().min(0).max(180),
  paymentReminderDays: z.number().int().min(0).max(60),
});
export type AlertSettings = z.infer<typeof AlertSettings>;
export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  unquotedDays: 3,
  reviewDays: 2,
  sentNoAnswerDays: 7,
  paymentReminderDays: 5,
};

const Rate01 = DecimalString.refine((r) => Number(r) >= 0 && Number(r) < 1, 'Entre 0 y 100%');
/**
 * Authorization rules (Administración): auto-approve inside the limits. Everything else needs one
 * approver's signature, or two when a signer prepared or corrected the quote (QuotesController.approve).
 */
export const ApprovalRules = z.strictObject({
  autoApprove: z.boolean(),
  /** Effective margin over price (group margin ÷ group price), e.g. "0.18". */
  autoMinMarginRate: Rate01,
  /** Group total in MXN; versions in other currencies need their MXN rate to qualify. */
  autoMaxGroupMxn: DecimalString,
  /** Retired 2026-11-23 (two signatures now depend on who prepared the quote); kept so stored rules still parse. */
  twoLevelBelowMarginRate: Rate01.nullable().optional(),
});
export type ApprovalRules = z.infer<typeof ApprovalRules>;
/** Annual sales goal per office (V2 "Meta anual"), in MXN; key = office id. Offices without one have no goal. */
export const OfficeGoals = z.record(z.uuid(), NonNegative);
export type OfficeGoals = z.infer<typeof OfficeGoals>;
export const DEFAULT_APPROVAL_RULES: ApprovalRules = {
  autoApprove: false,
  autoMinMarginRate: '0.18',
  autoMaxGroupMxn: '500000',
};

/** Registration + installments, per student; the schedule itself is computed by the engine. */
export const PaymentPlanInput = z
  .strictObject({
    depositRate: DecimalString.refine((r) => Number(r) > 0 && Number(r) < 1, 'Entre 0 y 100%').optional(),
    depositAmount: DecimalString.refine((a) => Number(a) > 0, 'Debe ser mayor que cero').optional(),
    depositDueDate: IsoDate.optional(),
    installments: z.number().int().min(1).max(15),
    frequency: z.enum(['MONTHLY', 'BIWEEKLY', 'WEEKLY']),
    firstDueDate: IsoDate,
    /** Installments edited by hand; the engine splits the rest of the price among the others. */
    overrides: z
      .array(
        z.strictObject({
          number: z.number().int().min(1).max(15),
          amount: DecimalString.refine((a) => Number(a) > 0, 'Debe ser mayor que cero').optional(),
          dueDate: IsoDate.optional(),
        }),
      )
      .max(15)
      .optional(),
  })
  .refine((p) => (p.overrides ?? []).every((o) => o.number <= p.installments), {
    message: 'Hay pagos editados fuera del número de pagos',
    path: ['overrides'],
  })
  .refine((p) => new Set((p.overrides ?? []).map((o) => o.number)).size === (p.overrides ?? []).length, {
    message: 'Pago editado repetido',
    path: ['overrides'],
  })
  .refine((p) => !(p.depositRate && p.depositAmount), {
    message: 'Inscripción en % o en monto, no ambas',
    path: ['depositAmount'],
  })
  .refine((p) => !(p.depositRate || p.depositAmount) || !!p.depositDueDate, {
    message: 'Falta la fecha de inscripción',
    path: ['depositDueDate'],
  })
  .refine((p) => !p.depositDueDate || p.depositDueDate <= p.firstDueDate, {
    message: 'La inscripción va antes del primer pago',
    path: ['firstDueDate'],
  });
export type PaymentPlanInput = z.infer<typeof PaymentPlanInput>;

export const ItineraryDay = z.strictObject({
  day: z.number().int().min(1).max(366),
  title: ShortText(200),
  details: OptionalText(2000),
});
export type ItineraryDay = z.infer<typeof ItineraryDay>;

export const FreePlaceBenefit = z.enum(['CHAPERONE', 'STUDENT']);

/** "Avión" (Will, 2026-11-11): net ticket and final price per student, in the ticket's currency. */
export const FlightInput = z.strictObject({
  netCost: DecimalString.refine((x) => Number(x) >= 0, 'El precio neto no puede ser negativo'),
  finalPrice: DecimalString.refine((x) => Number(x) >= 0, 'El precio final no puede ser negativo'),
  currency: CurrencyCode,
  /** Sí = the chaperones' tickets are shared among students; No = not charged to the group. */
  shareChaperones: z.boolean(),
  shareStaff: z.boolean(),
  /** Sumar al curso: No keeps it in its own currency, presented apart from the course price. */
  addToCourse: z.boolean().default(true),
  /** Airline or agency (Will, 2026-11-13): from the supplier catalog or typed; internal, never on the proposal. */
  supplier: OptionalText(200),
});
export type FlightInput = z.infer<typeof FlightInput>;

/** WeTravel trip linked to a proposal (Will, 2026-11-13): chosen from the account or pasted. */
export const WeTravelTripLink = z.strictObject({
  uuid: z.string().trim().max(64).optional(),
  title: ShortText(255),
  url: z
    .url()
    .max(500)
    .refine((u) => {
      const { protocol, hostname } = new URL(u);
      return protocol === 'https:' && (hostname === 'wetravel.com' || hostname.endsWith('.wetravel.com'));
    }, 'La liga debe ser de wetravel.com'),
});
export type WeTravelTripLink = z.infer<typeof WeTravelTripLink>;

/** YouTube video or web page shown as a card on the proposal (Will, 2026-12-01); https only. */
export const ProposalLink = z.strictObject({
  /** Empty: the proposal shows the site's name. */
  title: z.string().trim().max(200),
  url: z
    .url()
    .max(500)
    .refine((u) => new URL(u).protocol === 'https:', 'La liga debe empezar con https://'),
});
export type ProposalLink = z.infer<typeof ProposalLink>;

/** "Leer liga": the page the AI reads to propose Incluye, No incluye, párrafo and itinerario. */
export const ReadLink = z.strictObject({ url: ProposalLink.shape.url });
export type ReadLink = z.infer<typeof ReadLink>;

/** Proposal content shared by versions and templates. */
const proposalContent = {
  studentsPerFreePlace: z.number().int().min(1).max(100).nullable().optional(),
  freePlaceBenefit: FreePlaceBenefit.nullable().optional(),
  itinerary: z.array(ItineraryDay).max(120).nullable().optional(),
  exclusions: z.array(ShortText(300)).max(50).optional(),
  /** "Incluye" lines picked from the catalog, besides the ones derived from priced concepts. */
  extraIncludes: z.array(ShortText(300)).max(50).optional(),
  /** Image attachment (JPG/PNG) of the same request shown as the proposal's cover. */
  coverAttachmentId: z.uuid().nullable().optional(),
};

/** Draft edit. `lines` and `fxRates`, when present, replace the whole set (order = position). */
export const UpdateQuote = z
  .strictObject({
    ...z.object(groupCounts).partial().shape,
    saleCurrency: CurrencyCode.optional(),
    /** Margin over sale price, 0 ≤ rate < 1 (Finance's "% Comisión"). */
    targetMarginRate: DecimalString.refine(
      (r) => Number(r) >= 0 && Number(r) < 1,
      'El margen debe estar entre 0 y 1',
    ).optional(),
    /** MXN per 1 sale currency for the approximate peso price; null clears it. */
    mxnRate: DecimalString.refine((r) => Number(r) > 0, 'El tipo de cambio debe ser mayor que cero')
      .nullable()
      .optional(),
    /** Typed final price per participant (whole units); the server derives the margin from it. */
    targetPricePerParticipant: z
      .string()
      .regex(/^[1-9]\d{0,11}$/, 'El precio final debe ser un número entero mayor que cero')
      .optional(),
    validUntil: IsoDate.nullable().optional(),
    assumptions: OptionalText(4000).nullable(),
    /** `id` of a saved line keeps it the same line, so the team's marks follow it. */
    lines: z
      .array(QuoteLineInput.extend({ id: z.uuid().optional() }))
      .max(500)
      .optional(),
    fxRates: z.array(FxRateInput).max(10).optional(),
    paymentPlan: PaymentPlanInput.nullable().optional(),
    /** null removes the plane ticket. */
    flight: FlightInput.nullable().optional(),
    /** null unlinks the WeTravel trip. */
    wetravelTrip: WeTravelTripLink.nullable().optional(),
    links: z.array(ProposalLink).max(6, 'Máximo 6 ligas').optional(),
    includesNote: OptionalText(2000).nullable(),
    exclusionsNote: OptionalText(2000).nullable(),
    ...proposalContent,
    /** Up to 5 destination photos (image attachments of the request), in order; the first becomes the cover. */
    photoIds: z
      .array(z.uuid())
      .max(5, 'Máximo 5 fotos')
      .refine((ids) => new Set(ids).size === ids.length, 'Foto repetida')
      .optional(),
    /** Price per group size on the client's proposal (prices only). */
    showVolumePrices: z.boolean().optional(),
    rowVersion: z.number().int().min(1),
  })
  .refine((q) => !(q.targetMarginRate && q.targetPricePerParticipant), {
    message: 'Captura el % de comisión o el precio final, no ambos',
    path: ['targetPricePerParticipant'],
  })
  .refine((q) => new Set(q.fxRates?.map((f) => f.fromCurrency)).size === (q.fxRates?.length ?? 0), {
    message: 'Un solo tipo de cambio por moneda',
    path: ['fxRates'],
  });
export type UpdateQuote = z.infer<typeof UpdateQuote>;

export const CreateQuoteTemplate = z.strictObject({ name: ShortText(150) });

/** Admin-maintained concept ("rubro") of the EE sheet. */
export const ConceptTemplateInput = z.strictObject({
  label: ShortText(300),
  category: LineCategory,
  internalOnly: z.boolean().default(false),
  isBase: z.boolean().default(false),
  perTripDay: z.boolean().default(false),
  position: z.number().int().min(0).max(10_000).default(0),
});
export type ConceptTemplateInput = z.infer<typeof ConceptTemplateInput>;

export const UpdateConceptTemplate = z
  .strictObject({
    label: ShortText(300),
    category: LineCategory,
    internalOnly: z.boolean(),
    isBase: z.boolean(),
    perTripDay: z.boolean(),
    position: z.number().int().min(0).max(10_000),
    active: z.boolean(),
  })
  .partial();
export type UpdateConceptTemplate = z.infer<typeof UpdateConceptTemplate>;

/** A Pixabay photo to copy into the request's files (proposal photos). */
export const PickStockPhoto = z.strictObject({ photoId: z.number().int().positive() });
export const StockPhotoSearch = z.strictObject({
  q: ShortText(100),
  page: z.coerce.number().int().min(1).max(50).default(1),
});

/** Agency catalog phrase for the proposal's Incluye (excluded false) or No incluye (excluded true). */
export const ProposalItemInput = z.strictObject({
  label: ShortText(300),
  excluded: z.boolean().default(false),
  isDefault: z.boolean().default(false),
  position: z.number().int().min(0).max(10_000).default(0),
});
export type ProposalItemInput = z.infer<typeof ProposalItemInput>;

export const UpdateProposalItem = z
  .strictObject({
    label: ShortText(300),
    excluded: z.boolean(),
    isDefault: z.boolean(),
    position: z.number().int().min(0).max(10_000),
    active: z.boolean(),
  })
  .partial();
export type UpdateProposalItem = z.infer<typeof UpdateProposalItem>;

/** Supplier / DMC catalog (internal): rates pre-fill quote lines, the quote keeps its own copy. */
/** Optional text field of a ficha; an empty box clears it. */
const Field = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .optional();
/** Mexican RFC (12 or 13 characters) or a foreign tax id; free text but short and without spaces. */
const TaxId = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^$|^[A-Z0-9&Ñ-]{6,20}$/, 'RFC no válido')
  .transform((v) => v || null)
  .optional();
const Website = z
  .string()
  .trim()
  .max(300)
  .regex(/^$|^https?:\/\/\S+$/, 'El sitio web debe empezar con http:// o https://')
  .transform((v) => v || null)
  .optional();

export const SupplierInput = z.strictObject({
  name: ShortText(200),
  kind: Field(100),
  country: Field(100),
  email: z
    .email()
    .max(320)
    .or(z.literal('').transform(() => null))
    .optional(),
  phone: Field(50),
  notes: Field(2000),
  legalName: Field(200),
  taxId: TaxId,
  website: Website,
});
export type SupplierInput = z.infer<typeof SupplierInput>;
export const UpdateSupplier = SupplierInput.extend({ active: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Nada que actualizar');
export type UpdateSupplier = z.infer<typeof UpdateSupplier>;

/** A person at a supplier or client (Contactos tab). */
export const ContactInput = z.strictObject({
  name: ShortText(150),
  role: OptionalText(150),
  email: z.email().max(200).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d][\d\s()-]{6,24}$/, 'Teléfono no válido')
    .optional(),
});
export type ContactInput = z.infer<typeof ContactInput>;

/** Client ficha "Datos". `key` names a school that so far only exists in requests; omitted on "Nuevo cliente". */
export const ClientInput = z.strictObject({
  officeId: z.uuid(),
  key: z.string().min(1).max(200).optional(),
  name: ShortText(200),
  kind: Field(60),
  legalName: Field(200),
  taxId: TaxId,
  levels: Field(150),
  website: Website,
  address: Field(300),
  postalCode: Field(10),
  city: Field(100),
  state: Field(100),
  country: Field(100),
  notes: Field(2000),
  active: z.boolean().optional(),
});
export type ClientInput = z.infer<typeof ClientInput>;

export const SupplierRateInput = z.strictObject({
  description: ShortText(300),
  category: LineCategory,
  unitCost: DecimalString.refine((a) => !a.startsWith('-'), 'No puede ser negativo'),
  currency: CurrencyCode,
  validUntil: IsoDate.optional(),
  notes: OptionalText(1000),
});
export type SupplierRateInput = z.infer<typeof SupplierRateInput>;
export const UpdateSupplierRate = SupplierRateInput.extend({
  active: z.boolean(),
  validUntil: IsoDate.nullable(),
})
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Nada que actualizar');
export type UpdateSupplierRate = z.infer<typeof UpdateSupplierRate>;

/** Approval actions carry the rowVersion the reviewer looked at (US-071, US-142). */
export const ReviewQuote = z.strictObject({
  rowVersion: z.number().int().min(1),
  comment: OptionalText(2000),
});
/** reject = the committee turns the option down ("Rechazar"); it still goes back to the quoter. */
export const ReturnQuote = z.strictObject({
  rowVersion: z.number().int().min(1),
  comment: ShortText(2000),
  reject: z.boolean().optional(),
});

/** Takes back an approval not yet sent; the reason is mandatory and goes to the version's reviews. */
export const RevokeApproval = z.strictObject({
  rowVersion: z.number().int().min(1),
  comment: ShortText(2000),
});

export const DeliveryChannel = z.enum(['EMAIL', 'WHATSAPP', 'IN_PERSON', 'OTHER']);
export type DeliveryChannel = z.infer<typeof DeliveryChannel>;

/** Manual send of an authorized version: who got it, how and when (DATABASE.md ProposalDelivery). */
export const SendQuote = z.strictObject({
  rowVersion: z.number().int().min(1),
  recipients: ShortText(500),
  channel: DeliveryChannel,
  sentOn: IsoDate,
  notes: OptionalText(2000),
  /** Email the school a branded message with a 30-day proposal link, from the cotizador account. */
  emailClient: z.boolean().optional(),
  message: OptionalText(2000),
});

/** Sheet importer input: an uploaded .xlsx/.csv (base64, 3 MB max) or a public Google Sheets link. */
export const ImportSheet = z
  .strictObject({
    fileName: z.string().trim().max(200).optional(),
    fileBase64: z
      .string()
      .max(4_200_000, 'El archivo pesa más de 3 MB')
      .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Archivo inválido')
      .optional(),
    sheetUrl: z.url().max(500).optional(),
  })
  .refine((b) => (b.fileBase64 ? !b.sheetUrl && !!b.fileName : !!b.sheetUrl), {
    message: 'Sube un archivo o pega una liga de Google Sheets, no ambos',
  });
export type ImportSheet = z.infer<typeof ImportSheet>;

/** Audit log browser (admins and auditors); `action` matches a prefix such as "quote." or "quote.approved". */
export const ListAuditLogsQuery = z.strictObject({
  officeId: z.uuid().optional(),
  action: z
    .string()
    .trim()
    .regex(/^[a-z_.]{1,60}$/)
    .optional(),
  actorEmail: z.email().max(254).optional(),
  entityId: z.string().trim().max(64).optional(),
  /** A request and every quote version under it. */
  requestId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListAuditLogsQuery = z.infer<typeof ListAuditLogsQuery>;

/** Executive dashboard: requests created in [from, to], optionally one office. */
export const ExecutiveDashboardQuery = z
  .strictObject({
    officeId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'El inicio no puede ser posterior al fin' });
export type ExecutiveDashboardQuery = z.infer<typeof ExecutiveDashboardQuery>;

/** "Reportes": requests whose creation (CREATED) or departure (DEPARTURE) date falls in the period. */
export const ReportQuery = z
  .strictObject({
    officeId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    basis: z.enum(['CREATED', 'DEPARTURE']).default('CREATED'),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'El inicio no puede ser posterior al fin' });
export type ReportQuery = z.infer<typeof ReportQuery>;

/** Global lists (V2 "Aprobaciones" and "Propuestas enviadas"). */
/** No status = "Cotizaciones": every live version (working copies only where internal costs are visible). */
/** APPROVAL = the approvals tray: versions in review plus those already authorized and not yet sent. */
export const VersionListQuery = z.strictObject({
  status: z.enum(['IN_REVIEW', 'APPROVAL', 'SENT', 'WON']).optional(),
});
export type VersionListQuery = z.infer<typeof VersionListQuery>;

const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Usa un color #RRGGBB');
/** A hostname such as cotizador.agencia.com: no scheme, port or path. */
const Hostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'Escribe solo el dominio, p. ej. cotizador.agencia.com',
  );

/** Agency branding (Administración → Marca); null = the Xplore Together default. */
export const AgencyBrandingInput = z.strictObject({
  brandName: ShortText(80).nullable(),
  primaryColor: HexColor.nullable(),
  accentColor: HexColor.nullable(),
  proposalFooter: z.string().trim().max(1000).nullable(),
  mailFromName: ShortText(80)
    .regex(/^[^"<>\r\n]+$/, 'Sin comillas ni < >')
    .nullable(),
  customDomain: Hostname.nullable(),
});
export type AgencyBrandingInput = z.infer<typeof AgencyBrandingInput>;

/** What pages need to draw the brand; logoUrl is null when the agency uses the default logo. */
export interface AgencyBrand extends AgencyBrandingInput {
  name: string;
  logoUrl: string | null;
}

export const MAX_LOGO_BYTES = 512 * 1024;
export const UploadLogo = z.strictObject({
  fileName: ShortText(200),
  fileBase64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 4),
});

/** Google Workspace domains whose accounts may sign in to an agency (the login also checks the hd claim). */
export const AllowedDomains = z.array(Hostname).min(1).max(20);

/** A new agency with its first office and system admin (Administración → Agencias, Xplore only). */
export const CreateAgency = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9-]{2,20}$/, 'Código: 2–20 mayúsculas, dígitos o guiones'),
  name: Name,
  allowedDomains: AllowedDomains,
  officeCode: CreateOffice.shape.code,
  officeName: Name,
  adminEmail: Email,
  adminName: Name,
});
export type CreateAgency = z.infer<typeof CreateAgency>;

export const UpdateAgency = z
  .strictObject({ name: Name, allowedDomains: AllowedDomains, active: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Nada que cambiar');
export type UpdateAgency = z.infer<typeof UpdateAgency>;
/** Past trip from an EE cost workbook (historic migration); prices only, no line detail. */
export const HistoryOption = z.strictObject({
  name: ShortText(100),
  saleCurrency: CurrencyCode,
  mxnRate: DecimalString.nullable(),
  participants: z.number().int().min(1).max(MAX_GROUP_SIZE),
  targetMarginRate: DecimalString.refine((r) => Number(r) >= 0 && Number(r) < 1, 'Comisión entre 0 y 1'),
  pricePerParticipant: DecimalString.refine((p) => Number(p) > 0, 'El precio debe ser mayor a cero'),
});
export const ImportHistory = z
  .strictObject({
    officeId: z.uuid(),
    sourceFile: ShortText(200),
    groupName: requestFields.groupName,
    clientName: requestFields.clientName,
    program: requestFields.program,
    city: requestFields.city,
    countryCode: requestFields.countryCode,
    departureDate: requestFields.departureDate,
    returnDate: requestFields.returnDate,
    chaperones: requestFields.chaperones.default(0),
    staff: requestFields.staff.default(0),
    options: z.array(HistoryOption).min(1).max(10),
    outcome: z.enum(['WON', 'LOST', 'SENT']),
    /** Index into options; required when WON. */
    wonOption: z.number().int().min(0).max(9).optional(),
    lostReason: OptionalText(500),
    sentOn: IsoDate,
  })
  .refine(datesInOrder, datesMessage)
  .refine((h) => h.outcome !== 'WON' || (h.wonOption !== undefined && h.wonOption < h.options.length), {
    message: 'Elige qué opción ganó',
    path: ['wonOption'],
  })
  .refine((h) => h.outcome !== 'LOST' || !!h.lostReason, {
    message: 'Escribe el motivo de la pérdida',
    path: ['lostReason'],
  });
export type ImportHistory = z.infer<typeof ImportHistory>;

const FIELD_GROUPS: Record<string, string> = {
  lines: 'Concepto',
  itinerary: 'Itinerario, día',
  exclusions: 'No incluye, renglón',
  extraIncludes: 'Incluye, renglón',
  fxRates: 'Tipo de cambio',
  paymentPlan: 'Plan de pagos',
  flight: 'Avión',
  wetravelTrip: 'Viaje de WeTravel',
  links: 'Liga',
};
const FIELD_NAMES: Record<string, string> = {
  description: 'nombre',
  title: 'título',
  source: 'fuente',
  quantity: 'cantidad',
  unitCost: 'costo',
  supplier: 'proveedor',
  note: 'nota',
  rate: 'tipo de cambio',
  netCost: 'precio neto',
  finalPrice: 'precio final',
};

/** Where a validation issue is, in words the user sees on the sheet: ['lines', 3, 'description'] → "Concepto 4 (nombre)". */
export function fieldLabel(path: readonly PropertyKey[]): string | undefined {
  const [group, ...rest] = path;
  const base = FIELD_GROUPS[String(group)];
  if (!base) return undefined;
  const index = typeof rest[0] === 'number' ? ` ${(rest.shift() as number) + 1}` : '';
  const field = rest.length ? FIELD_NAMES[String(rest[0])] : undefined;
  return `${base}${index}${field ? ` (${field})` : ''}`;
}
