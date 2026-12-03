import { describe, expect, it } from 'vitest';
import { trackTeamEdits, type LineValues } from './team-edits.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const N = '00000000-0000-4000-8000-00000000000c';
const line = (id: string, unitCost: string, description = 'Curso'): LineValues => ({
  id,
  description,
  quantity: '1',
  unitCost,
  currency: 'EUR',
});
const dani = { id: '00000000-0000-4000-8000-0000000000d1', name: 'Daniela' };
const AT = '2026-12-03T20:00:00.000Z';

describe('trackTeamEdits', () => {
  it('marks a cost the team changed with the value before', () => {
    const out = trackTeamEdits([], [line(A, '1050')], [line(A, '1120')], dani, AT);
    expect(out).toEqual([
      expect.objectContaining({ kind: 'CHANGED', lineId: A, from: { unitCost: '1050' }, byName: 'Daniela' }),
    ]);
  });

  it('ignores the quoter’s own edits', () => {
    expect(trackTeamEdits([], [line(A, '1050')], [line(A, '1120')], null, AT)).toEqual([]);
  });

  it('keeps the original value across edits and clears it when put back', () => {
    const first = trackTeamEdits([], [line(A, '1050')], [line(A, '1120')], dani, AT);
    const again = trackTeamEdits(first, [line(A, '1120')], [line(A, '1200')], null, AT);
    expect(again[0]?.from).toEqual({ unitCost: '1050' });
    expect(trackTeamEdits(again, [line(A, '1200')], [line(A, '1050')], null, AT)).toEqual([]);
  });

  it('marks added and removed lines; an added line removed again leaves nothing', () => {
    const out = trackTeamEdits(
      [],
      [line(A, '1'), line(B, '2', 'Bus')],
      [line(A, '1'), line(N, '40', 'Otro')],
      dani,
      AT,
    );
    expect(out.map((e) => [e.kind, e.description])).toEqual([
      ['ADDED', 'Otro'],
      ['REMOVED', 'Bus'],
    ]);
    const after = trackTeamEdits(out, [line(A, '1'), line(N, '40', 'Otro')], [line(A, '1')], dani, AT);
    expect(after.map((e) => e.kind)).toEqual(['REMOVED']);
  });
});
