import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ImportSheet, ReadLink } from '@ee/contracts';
import type { PrismaClient } from '@ee/db';
import { audit } from '../audit.js';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/session.guard.js';
import { PRISMA } from '../prisma.service.js';
import { canCreateIn, canViewQuotes, canWorkQuotes } from '../requests/request-policy.js';
import { ZodPipe } from '../zod.pipe.js';
import {
  fetchGoogleSheet,
  MAX_SHEET_BYTES,
  normalizeProposal,
  normalizeRequestDraft,
  SHEET_READER,
  SheetImportError,
  type SheetKind,
  type SheetReader,
  sheetToText,
} from './sheet-import.js';
import { fetchPublicPage, htmlToText, normalizePage, pageImages } from './link-read.js';

const uuid = new ParseUUIDPipe({ version: '4' });

const sourceOf = (body: ImportSheet) =>
  body.sheetUrl ? 'google_sheet' : body.fileName?.toLowerCase().endsWith('.csv') ? 'csv' : 'xlsx';

/** File or Google Sheet → text → model answer; user-facing problems surface as 400. */
async function readSheet(reader: SheetReader, body: ImportSheet, kind: SheetKind, logger: Logger) {
  try {
    const file = body.fileBase64
      ? Buffer.from(body.fileBase64, 'base64')
      : await fetchGoogleSheet(body.sheetUrl!);
    if (file.length > MAX_SHEET_BYTES) throw new SheetImportError('El archivo pesa más de 3 MB');
    const text = await sheetToText(file, body.fileName ?? 'hoja.xlsx');
    return await reader.read(text, kind).catch((err: unknown) => {
      if (err instanceof SheetImportError) throw err;
      // Provider errors may echo the prompt; log only the type.
      logger.warn(`Vertex AI falló: ${err instanceof Error ? err.name : 'error'}`);
      throw new BadGatewayException('No se pudo consultar la IA; intenta de nuevo en un momento');
    });
  } catch (e) {
    if (e instanceof SheetImportError)
      throw new BadRequestException({ code: 'SHEET_IMPORT', message: e.message });
    throw e;
  }
}

/**
 * Reads a cost sheet with AI and returns proposed lines for the editor. Nothing is saved here: the
 * quoter reviews the proposal and saves it with the normal, audited edit.
 */
@Controller('quotes')
export class SheetImportController {
  private readonly logger = new Logger(SheetImportController.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(SHEET_READER) private readonly reader: SheetReader | null,
  ) {}

  // Each call is a paid model request.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/import')
  async preview(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ImportSheet)) body: ImportSheet,
  ) {
    const v = await this.editable(user, id);
    const proposal = normalizeProposal(await readSheet(this.reader!, body, 'quote', this.logger));
    await audit(this.prisma, {
      actorUserId: user.id,
      action: 'quote.import_previewed',
      entityType: 'QuoteVersion',
      entityId: v.id,
      correlationId: req.correlationId,
      // Counts only: the sheet itself may hold personal data and is never stored.
      diff: { source: sourceOf(body), lines: proposal.lines.length, warnings: proposal.warnings.length },
    });
    return proposal;
  }

  /** "✨ Leer liga" (Will, 2026-12-01): a public web page → proposed photos, Incluye, No incluye, párrafo, itinerario. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/read-link')
  async readLink(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(ReadLink)) body: ReadLink,
  ) {
    const v = await this.editable(user, id);
    let page: string;
    let images: string[];
    try {
      const { url, html } = await fetchPublicPage(body.url);
      page = htmlToText(html);
      images = pageImages(html, url);
    } catch (e) {
      if (e instanceof SheetImportError)
        throw new BadRequestException({ code: 'LINK_READ', message: e.message });
      throw e;
    }
    if (!page) throw new BadRequestException({ code: 'LINK_READ', message: 'La página no tiene texto' });
    const raw = await this.reader!.read(page, 'page').catch((err: unknown) => {
      // Provider errors may echo the prompt; log only the type.
      this.logger.warn(`Vertex AI falló: ${err instanceof Error ? err.name : 'error'}`);
      throw new BadGatewayException('No se pudo consultar la IA; intenta de nuevo en un momento');
    });
    const info = normalizePage(raw);
    await audit(this.prisma, {
      actorUserId: user.id,
      action: 'quote.link_read',
      entityType: 'QuoteVersion',
      entityId: v.id,
      correlationId: req.correlationId,
      // The host and counts only, never the page text.
      diff: {
        host: new URL(body.url).hostname,
        includes: info.includes.length,
        itinerary: info.itinerary.length,
        images: images.length,
      },
    });
    return { ...info, images };
  }

  /** Draft or returned version the user may work on, with the AI configured. */
  private async editable(user: AuthUser, id: string) {
    const v = await this.prisma.quoteVersion.findUnique({
      where: { id },
      select: { id: true, status: true, scenario: { select: { request: true } } },
    });
    const r = v?.scenario.request;
    if (!v || !r || !canViewQuotes(user, r)) throw new NotFoundException('Cotización no encontrada');
    if (!canWorkQuotes(user, r))
      throw new ForbiddenException(
        'Solo el cotizador asignado o el coordinador, con la solicitud en cotización',
      );
    if (v.status !== 'DRAFT' && v.status !== 'RETURNED')
      throw new ForbiddenException('Solo se edita en versiones en borrador o devueltas');
    if (!this.reader) throw new ServiceUnavailableException('El importador con IA no está configurado');
    return v;
  }
}

/**
 * New request from a sheet (V2 importer): proposes the form fields, nothing is saved. The advisor
 * reviews them and creates the request with the normal, audited POST /requests.
 */
@Controller('requests')
export class RequestImportController {
  private readonly logger = new Logger(RequestImportController.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(SHEET_READER) private readonly reader: SheetReader | null,
  ) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('import')
  async preview(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Body(new ZodPipe(ImportSheet)) body: ImportSheet,
  ) {
    if (!user.roles.some((r) => canCreateIn(user, r.officeId)))
      throw new ForbiddenException('Tu rol no puede crear solicitudes');
    if (!this.reader) throw new ServiceUnavailableException('El importador con IA no está configurado');
    const result = normalizeRequestDraft(await readSheet(this.reader, body, 'request', this.logger));
    await audit(this.prisma, {
      actorUserId: user.id,
      action: 'request.import_previewed',
      entityType: 'User',
      entityId: user.id,
      correlationId: req.correlationId,
      // Which fields were found, never their values.
      diff: { source: sourceOf(body), fields: Object.keys(result.draft), warnings: result.warnings.length },
    });
    return result;
  }
}
