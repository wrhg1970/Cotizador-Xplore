import type { TeamEdit } from '@ee/contracts';

const FIELDS = ['description', 'quantity', 'unitCost', 'currency'] as const;
export type LineValues = Record<(typeof FIELDS)[number], string> & { id: string };

/**
 * Orange marks of the sheet (Will, 2026-12-03): what the commercial team changed against the
 * quoter's values. `actor` is the team member saving; null when the quoter saves, which only
 * keeps the existing marks up to date (a value put back clears its mark). Numbers come normalized.
 */
export function trackTeamEdits(
  previous: TeamEdit[],
  before: LineValues[],
  after: LineValues[],
  actor: { id: string; name: string } | null,
  at: string,
): TeamEdit[] {
  const prevBy = new Map(previous.filter((e) => e.lineId).map((e) => [e.lineId!, e]));
  const beforeBy = new Map(before.map((l) => [l.id, l]));
  const me = actor && { byId: actor.id, byName: actor.name, at };
  const stamp = (e: TeamEdit) => ({ byId: e.byId, byName: e.byName, at: e.at });
  const out: TeamEdit[] = previous.filter((e) => e.kind === 'REMOVED');

  for (const l of after) {
    const old = beforeBy.get(l.id);
    const prev = prevBy.get(l.id);
    if (!old || prev?.kind === 'ADDED') {
      const who = prev ? stamp(prev) : me;
      if (who) out.push({ kind: 'ADDED', lineId: l.id, description: l.description, from: {}, ...who });
      continue;
    }
    const base = { ...old, ...prev?.from };
    const changed = FIELDS.filter((f) => l[f] !== base[f]);
    const touched = FIELDS.some((f) => l[f] !== old[f]);
    const who = me && touched ? me : prev && stamp(prev);
    if (!changed.length || !who) continue;
    const from = Object.fromEntries(changed.map((f) => [f, base[f]]));
    out.push({ kind: 'CHANGED', lineId: l.id, description: l.description, from, ...who });
  }

  const kept = new Set(after.map((l) => l.id));
  for (const old of before) {
    if (kept.has(old.id) || !me) continue;
    const prev = prevBy.get(old.id);
    if (prev?.kind === 'ADDED') continue; // added and removed by the team: nothing left to review
    const description = prev?.from.description ?? old.description;
    out.push({ kind: 'REMOVED', lineId: null, description, from: {}, ...me });
  }
  return out;
}
