import type { RequestStatus } from '@ee/contracts';
import type { AuthUser } from '../auth/auth.types.js';
import { canDo, canSeeInternalCosts, hasOfficeRole, officeScope } from '../auth/authz.js';

export interface RequestRef {
  officeId: string;
  requesterId: string;
  assigneeId: string | null;
  status: RequestStatus;
  /** Archived requests are read-only until unarchived. */
  archivedAt?: Date | null;
}

const EDITABLE: readonly RequestStatus[] = ['DRAFT', 'SUBMITTED', 'QUOTING'];
const CLOSED: readonly RequestStatus[] = ['WON', 'LOST', 'CANCELLED'];

const isOfficeAdmin = (u: AuthUser, r: RequestRef) => hasOfficeRole(u, r.officeId, ['OFFICE_ADMIN']);
const isMember = (u: AuthUser, r: RequestRef) => officeScope(u).includes(r.officeId);
const active = (r: RequestRef) => !r.archivedAt;

/** Drafts stay private to their author and office admins (US-010). */
export const canView = (u: AuthUser, r: RequestRef): boolean =>
  isMember(u, r) && (r.status !== 'DRAFT' || r.requesterId === u.id || isOfficeAdmin(u, r));

export const canCreateIn = (u: AuthUser, officeId: string): boolean => canDo(u, officeId, 'canCreate');

/** Edits after submission are allowed but audited with a diff (US-027). */
export const canEdit = (u: AuthUser, r: RequestRef): boolean =>
  active(r) &&
  EDITABLE.includes(r.status) &&
  isMember(u, r) &&
  canDo(u, r.officeId, 'canEdit') &&
  (r.requesterId === u.id || r.assigneeId === u.id || isOfficeAdmin(u, r));

export const canSubmit = (u: AuthUser, r: RequestRef): boolean =>
  active(r) && r.status === 'DRAFT' && (r.requesterId === u.id || isOfficeAdmin(u, r));

export const canAssign = (u: AuthUser, r: RequestRef): boolean =>
  active(r) && (r.status === 'SUBMITTED' || r.status === 'QUOTING') && isOfficeAdmin(u, r);

/** "Borrar" on an active request = cancel with a reason; hard delete only after archiving (canPurge). */
export const canCancel = (u: AuthUser, r: RequestRef): boolean =>
  active(r) && !CLOSED.includes(r.status) && isMember(u, r) && canDo(u, r.officeId, 'canDelete');

/** The client's answer is recorded by whoever sends proposals: the assignee or the office admin. */
export const canRecordOutcome = (u: AuthUser, r: RequestRef): boolean =>
  active(r) && r.status === 'SENT' && (r.assigneeId === u.id || isOfficeAdmin(u, r));

/** Quotes carry internal costs: only roles allowed by policy see them (US-070, PRD §PDF). */
export const canViewQuotes = (u: AuthUser, r: RequestRef): boolean =>
  r.status !== 'DRAFT' && canSeeInternalCosts(u, r.officeId);

/** Scenarios are built while the request is being quoted, by its assignee or the office admin. */
export const canWorkQuotes = (u: AuthUser, r: RequestRef): boolean =>
  active(r) &&
  r.status === 'QUOTING' &&
  isMember(u, r) &&
  canDo(u, r.officeId, 'canEdit') &&
  (r.assigneeId === u.id || isOfficeAdmin(u, r));

/** Will (2026-12-03): the request's commercial executive and support people also edit the quote's sheet. */
export const canEditQuoteAsTeam = (u: AuthUser, r: RequestRef, onTeam: boolean): boolean =>
  onTeam && active(r) && r.status === 'QUOTING' && isMember(u, r) && canDo(u, r.officeId, 'canEdit');

/** Archive / unarchive / purge: the "Borrar" permission of the role matrix, in any status (Will, 2026-11-05). */
export const canArchive = (u: AuthUser, r: RequestRef): boolean =>
  isMember(u, r) && canDo(u, r.officeId, 'canDelete');

/** Permanent delete only from the archive, never straight from an active list. */
export const canPurge = (u: AuthUser, r: RequestRef): boolean => !active(r) && canArchive(u, r);
