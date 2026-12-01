import { describe, expect, it } from 'vitest';
import { acceptanceAfter } from '../src/quotes/quotes.controller.js';

/** Will (2026-12-01): the requester accepts an approved quote; signing it himself already counts. */
describe('requester acceptance after a status change', () => {
  const review = (reviewerId: string | null, decision: 'APPROVED' | 'RETURNED') => ({
    reviewerId,
    decision,
    comment: null,
    calculationHash: 'h',
  });
  const v = (status: string, reviews = [] as ReturnType<typeof review>[], at: Date | null = null) =>
    ({ status, reviews, requesterAcceptedAt: at }) as Parameters<typeof acceptanceAfter>[0];

  it('approved by someone else: waits for the requester', () => {
    expect(acceptanceAfter(v('IN_REVIEW'), { status: 'APPROVED', decision: 'APPROVED' }, 'req', 'boss')).toBe(
      undefined,
    );
  });
  it('the requester signed it (now or earlier this round): accepted', () => {
    expect(
      acceptanceAfter(v('IN_REVIEW'), { status: 'APPROVED', decision: 'APPROVED' }, 'req', 'req'),
    ).toEqual({
      by: 'req',
    });
    const signed = v('IN_REVIEW', [review('req', 'APPROVED')]);
    expect(acceptanceAfter(signed, { status: 'APPROVED', decision: 'APPROVED' }, 'req', 'boss')).toEqual({
      by: 'req',
    });
    // A signature before the last return does not count.
    const old = v('IN_REVIEW', [review('req', 'APPROVED'), review('boss', 'RETURNED')]);
    expect(acceptanceAfter(old, { status: 'APPROVED', decision: 'APPROVED' }, 'req', 'boss')).toBe(undefined);
  });
  it('an Administración rule approval waits for the requester', () => {
    expect(
      acceptanceAfter(v('DRAFT'), { status: 'APPROVED', decision: 'APPROVED', reviewer: null }, 'req', 'req'),
    ).toBe(undefined);
  });
  it('back to review or returned clears it; sending keeps it', () => {
    const accepted = v('APPROVED', [], new Date());
    expect(acceptanceAfter(accepted, { status: 'IN_REVIEW' }, 'req', 'req')).toBe(false);
    expect(acceptanceAfter(accepted, { status: 'RETURNED' }, 'req', 'boss')).toBe(false);
    expect(acceptanceAfter(accepted, { status: 'SENT' }, 'req', 'quoter')).toBe(undefined);
  });
});
