import { active, code, iso, need, pageInput, shape } from '../storage/shape.mjs';
import { liveAssignment, liveSeats } from './seats.mjs';
import { schoolGrouping } from '../institutions/independence.mjs';

function countLoad(s, round, now) {
  const byReviewer = new Map();
  const rows = s.all(`SELECT reviewer,phase,accept_ends,due_at FROM assignment
    WHERE round_id=? AND phase IN ('offered','opened')`, round.id);
  for (const row of rows) {
    if (liveAssignment(row, now)) byReviewer.set(row.reviewer, (byReviewer.get(row.reviewer) ?? 0) + 1);
  }
  return byReviewer;
}

function fit(s, row, file, round, seats, loads, now, deniedSchools) {
  const due = Math.min(round.review_ends, file.consent_until ?? now, now + round.lease_ms, row.ends);
  if (file.status !== 'consented' || !active(file.consent_at, file.consent_until, now)) return 'awaiting-consent';
  if (!active(round.starts, round.review_ends, now)) return 'outside-round';
  if (round.school_id === row.school_id || file.participant === row.reviewer || deniedSchools.includes(row.school_id)) {
    return 'conflict';
  }
  if (row.closed_at !== null || !active(row.starts, row.ends, now)) return 'inactive-credential';
  if (!JSON.parse(row.topics).includes(round.topic)) return 'outside-topic';
  const grouping = schoolGrouping(s,
    [row.school_id, ...seats.map((item) => item.school_id)], round.topic, now);
  const candidateGroup = grouping.get(row.school_id).key;
  const occupied = seats.find((item) => item.reviewer === row.reviewer ||
    grouping.get(item.school_id)?.key === candidateGroup);
  if (occupied) {
    return grouping.get(occupied.school_id)?.relationIds.length > 0 && occupied.school_id !== row.school_id
      ? 'shared-office' : 'represented';
  }
  if (seats.length >= round.seat_cap) return 'panel-full';
  if ((loads.get(row.reviewer) ?? 0) >= round.reviewer_cap) return 'reviewer-at-capacity';
  if (due - now < 2) return 'no-acceptance-window';
  return null;
}

export function openRoster(s, raw, ctx) {
  shape(raw, ['case'], ['after', 'limit']);
  const file = s.file(code(raw.case));
  const round = s.round(file.round_id);
  s.operator(ctx.actor, ['chair'], round.school_id);
  const { after, limit } = pageInput(raw);
  const currentRelease = s.get(`SELECT id FROM release WHERE case_id=? AND restricted_at IS NULL AND superseded_at IS NULL`, file.id);
  need(!currentRelease, 'already_released', '当前结论有效，无需继续分派');
  const seats = liveSeats(s, file.id, ctx.now);
  const loads = countLoad(s, round, ctx.now);
  const conflicts = JSON.parse(file.conflicts);
  const reviewers = s.all(`SELECT r.* FROM reviewer_key r
    WHERE r.reviewer>? AND NOT EXISTS (
      SELECT 1 FROM reviewer_key newer WHERE newer.reviewer=r.reviewer AND newer.revision>r.revision)
    ORDER BY r.reviewer LIMIT ?`, after ?? '', limit + 1);
  const page = reviewers.slice(0, limit);
  const grouping = schoolGrouping(s,
    [...page.map((row) => row.school_id), ...seats.map((seat) => seat.school_id)],
    round.topic, ctx.now);
  return { case: file.id, label: file.label, remaining: round.seat_cap - seats.length,
    candidates: page.map((row) => {
      const reason = fit(s, row, file, round, seats, loads, ctx.now, conflicts);
      const group = grouping.get(row.school_id) ?? { key: `indep:${row.school_id}`, relationIds: [] };
      return { reviewer: row.reviewer, school: row.school_id, credential: row.id, assignable: reason === null,
        reason, group: group.key, sharedRelations: group.relationIds,
        inProgress: loads.get(row.reviewer) ?? 0, credentialEnds: iso(row.ends) };
    }), next: reviewers.length > limit ? reviewers[limit - 1].reviewer : null };
}
