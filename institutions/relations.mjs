import { code, enumValue, iso, need, present, shape, utc, words } from '../storage/shape.mjs';
import { topics } from '../reviewers/credentials.mjs';
import { liveAssignment } from '../panels/seats.mjs';
import { qualifiedOpinions, statusOf } from '../results/releases.mjs';
import { restrictReleases } from '../results/incidents.mjs';
import { schoolGrouping, topicLabel } from './independence.mjs';

const tenYears = 3650 * 86_400_000;
const registerFields = ['kind', 'topic', 'reason'];
const registerOptional = ['schools', 'schoolIds', 'schoolA', 'schoolB', 'school1', 'school2',
  'a', 'b', 'starts', 'ends', 'start', 'end', 'note', 'confirm'];

export function relationSummary(row) {
  return {
    id: row.id, schools: [row.school_a, row.school_b], topic: row.topic,
    topicLabel: topicLabel(row.topic), starts: iso(row.starts), ends: iso(row.ends),
    status: row.status, reason: row.reason, note: row.note ?? '',
    registrar: row.registrar, confirmer: row.confirmer,
    registeredAt: iso(row.registered_at),
    confirmedAt: row.confirmed_at === null ? null : iso(row.confirmed_at),
    decisionReason: row.decision_reason,
  };
}

function readPair(raw) {
  let schools;
  if (Array.isArray(raw.schools)) schools = raw.schools;
  else if (Array.isArray(raw.schoolIds)) schools = raw.schoolIds;
  else if (raw.schoolA !== undefined || raw.schoolB !== undefined) schools = [raw.schoolA, raw.schoolB];
  else if (raw.school1 !== undefined || raw.school2 !== undefined) schools = [raw.school1, raw.school2];
  else if (raw.a !== undefined || raw.b !== undefined) schools = [raw.a, raw.b];
  need(Array.isArray(schools) && schools.length === 2, 'relation_pair', '共用关系须明确列出两所学校');
  const ids = schools.map((value) => code(value));
  return ids.sort();
}

function readWindow(raw) {
  const startsText = raw.starts ?? raw.start;
  const endsText = raw.ends ?? raw.end;
  need(typeof startsText === 'string' && typeof endsText === 'string',
    'interval', '须提供共用关系适用时期的起止时间');
  const starts = utc(startsText);
  const ends = utc(endsText);
  need(starts < ends, 'interval', '共用关系适用时期的开始须早于结束');
  need(ends - starts <= tenYears, 'interval', '共用关系适用时期超出允许长度');
  return { starts, ends, startsText, endsText };
}

export function relationRestrictionReason(rel) {
  return `经独立核实：${rel.school_a} 与 ${rel.school_b} 在${topicLabel(rel.topic)}方向共用同一评阅办公室` +
    `（适用时期 ${iso(rel.starts)} 至 ${iso(rel.ends)}），该方向的独立判断按一个机构范围计算；` +
    '原结论按学校编号把两校意见计为两个独立席位，缺少所需独立依据';
}

// 找出在关系适用时期内，同时把两所学校的意见作为独立依据签发、方向匹配且仍是
// 当前版本的结论；其他方向的结论不受该关系影响。
export function affectedReleases(s, rel) {
  const editions = s.all(`SELECT r.* FROM release r
    JOIN case_file f ON f.id = r.case_id
    JOIN round rd ON rd.id = f.round_id
    WHERE r.superseded_at IS NULL AND rd.topic = ? ORDER BY r.id`, rel.topic);
  const affected = [];
  for (const release of editions) {
    const endorsed = s.all(`SELECT o.school_id, o.filed_at
      FROM endorsement e JOIN opinion o ON o.id = e.opinion_id WHERE e.release_id=?`, release.id);
    const inWindowPair = endorsed.filter((opinion) =>
      (opinion.school_id === rel.school_a || opinion.school_id === rel.school_b) &&
      opinion.filed_at >= rel.starts && opinion.filed_at < rel.ends);
    const schools = new Set(inWindowPair.map((opinion) => opinion.school_id));
    if (schools.has(rel.school_a) && schools.has(rel.school_b)) affected.push(release);
  }
  return affected;
}

function classifyScopeSeat(row, rel, now) {
  return {
    assignment: row.id, case: row.case_id, reviewer: row.reviewer, school: row.school_id,
    phase: row.phase, state: liveAssignment(row, now) ? row.phase : row.phase === 'filed' ? 'filed' : 'not-live',
    live: liveAssignment(row, now), filed: row.phase === 'filed',
    group: `shared-office:${rel.id}`, groupSchools: [rel.school_a, rel.school_b],
    due: iso(row.due_at),
  };
}

// 关系一经核实后的处置：限制依据不足的现行结论（实际经办人由此收到待处理事项），
// 并回传受影响范围内两校席位的重新判断清单。签名与原意见不改动、不争议。
export function applyRelationEffect(s, rel, now) {
  const affected = affectedReleases(s, rel);
  const limited = restrictReleases(s, affected.map((row) => row.id),
    relationRestrictionReason(rel), now);
  const pendingReceipts = limited.length === 0 ? [] : s.all(
    `SELECT id, release_id, representative, at FROM result_receipt
     WHERE release_id IN (${limited.map(() => '?').join(',')}) ORDER BY id`, ...limited)
    .map((row) => ({ receipt: row.id, release: row.release_id, representative: row.representative,
      at: iso(row.at), pending: true }));
  const scopeRows = s.all(`SELECT a.id,a.case_id,a.reviewer,a.school_id,a.phase,a.accept_ends,a.due_at
    FROM assignment a JOIN case_file f ON f.id=a.case_id JOIN round r ON r.id=f.round_id
    WHERE r.topic=? AND a.school_id IN (?,?) ORDER BY a.id`, rel.topic, rel.school_a, rel.school_b);
  return {
    limited,
    pendingReceipts,
    affectedCases: [...new Set(affected.map((row) => row.case_id))],
    rejudgedSeats: scopeRows.map((row) => classifyScopeSeat(row, rel, now)),
  };
}

export function registerRelation(s, raw, ctx) {
  shape(raw, registerFields, registerOptional);
  const operatorRow = s.operator(ctx.actor, ['registrar', 'approver']);
  const topic = enumValue(raw.topic, topics);
  const { starts, ends } = readWindow(raw);
  const [schoolA, schoolB] = readPair(raw);
  s.school(schoolA);
  s.school(schoolB);
  need(schoolA !== schoolB, 'relation_pair', '共用关系须涉及两所不同的注册学校');
  const reason = words(raw.reason, 600);
  const note = raw.note === undefined || raw.note === null ? '' : words(raw.note, 400);
  const overlap = s.get(`SELECT id FROM school_relation
    WHERE school_a=? AND school_b=? AND topic=? AND status IN ('registered','confirmed')
      AND starts<? AND ends>? LIMIT 1`, schoolA, schoolB, topic, ends, starts);
  need(!overlap, 'relation_overlap', '该校对在同一方向已有适用时期重叠的共用关系登记');
  // 批准人本人登记即视为经独立认可，直接生效；登记员登记则进入待确认状态。
  const immediate = operatorRow.role === 'approver' || raw.confirm === true;
  s.run(`INSERT INTO school_relation
    (id,school_a,school_b,topic,starts,ends,status,reason,note,registrar,confirmer,
     registered_at,confirmed_at,decision_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ctx.id, schoolA, schoolB, topic, starts, ends, immediate ? 'confirmed' : 'registered',
  reason, note, ctx.actor, immediate ? ctx.actor : null, ctx.now,
  immediate ? ctx.now : null, immediate ? reason : null);
  const rel = present(s.get('SELECT * FROM school_relation WHERE id=?', ctx.id), '共用关系登记回证缺失');
  return { ...relationSummary(rel), ...(immediate ? applyRelationEffect(s, rel, ctx.now) : {}) };
}

export function confirmRelation(s, raw, ctx) {
  const namesRelation = raw.relation !== undefined || raw.id !== undefined;
  const hasPair = Array.isArray(raw.schools) || Array.isArray(raw.schoolIds) ||
    raw.schoolA !== undefined || raw.schoolB !== undefined || raw.school1 !== undefined ||
    raw.school2 !== undefined || raw.a !== undefined || raw.b !== undefined;
  // 兼容一次性的“关系确认”请求：携带完整关系要素时由批准人直接登记并核实。
  if (!namesRelation && hasPair) return registerRelation(s, raw, ctx);
  shape(raw, ['kind', 'relation', 'decision', 'reason'], ['id']);
  s.operator(ctx.actor, ['approver']);
  const id = code(raw.relation ?? raw.id);
  const rel = present(s.get('SELECT * FROM school_relation WHERE id=?', id), '没有此共用关系登记');
  need(rel.status === 'registered', 'relation_state', '该共用关系已处置，不能重复确认');
  need(rel.registrar !== ctx.actor, 'relation_independence', '关系登记与独立确认须由不同有权人员办理');
  const decision = enumValue(raw.decision, ['confirmed', 'declined']);
  const reason = words(raw.reason, 600);
  if (decision === 'declined') {
    s.run(`UPDATE school_relation SET status='declined',confirmer=?,confirmed_at=?,decision_reason=?
      WHERE id=?`, ctx.actor, ctx.now, reason, id);
    return { ...relationSummary(s.get('SELECT * FROM school_relation WHERE id=?', id)) };
  }
  s.run(`UPDATE school_relation SET status='confirmed',confirmer=?,confirmed_at=?,decision_reason=?
    WHERE id=?`, ctx.actor, ctx.now, reason, id);
  const updated = present(s.get('SELECT * FROM school_relation WHERE id=?', id), '共用关系确认回证缺失');
  return { ...relationSummary(updated), ...applyRelationEffect(s, updated, ctx.now) };
}

export function revokeRelation(s, raw, ctx) {
  shape(raw, ['kind', 'relation', 'reason'], ['id']);
  s.operator(ctx.actor, ['approver']);
  const id = code(raw.relation ?? raw.id);
  const rel = present(s.get('SELECT * FROM school_relation WHERE id=?', id), '没有此共用关系登记');
  need(rel.status === 'confirmed', 'relation_state', '只有已确认的共用关系可以撤销');
  const reason = words(raw.reason, 600);
  s.run(`UPDATE school_relation SET status='revoked',decision_reason=? WHERE id=?`, reason, id);
  // 撤销只改变今后的分组判定；已经限制的结论仍须按更正流程重办，历史留证不变。
  return { ...relationSummary(s.get('SELECT * FROM school_relation WHERE id=?', id)), revoked: true };
}

export function listRelations(s, raw, ctx) {
  shape(raw, [], ['topic', 'school', 'status']);
  s.operator(ctx.actor, ['registrar', 'approver', 'intake', 'chair', 'auditor']);
  const clauses = [];
  const args = [];
  if (raw.topic !== undefined) {
    clauses.push('topic=?');
    args.push(enumValue(raw.topic, topics));
  }
  if (raw.status !== undefined) {
    clauses.push('status=?');
    args.push(enumValue(raw.status, ['registered', 'confirmed', 'declined', 'revoked']));
  }
  if (raw.school !== undefined) {
    const school = code(raw.school);
    clauses.push('(school_a=? OR school_b=?)');
    args.push(school, school);
  }
  const rows = s.all(`SELECT * FROM school_relation
    ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} ORDER BY registered_at,id`, ...args);
  return { relations: rows.map(relationSummary) };
}

function reviewerOfOpinion(s, opinion) {
  const assignment = s.get('SELECT reviewer FROM assignment WHERE id=?', opinion.assignment_id);
  return assignment?.reviewer ?? null;
}

// 单份材料的关系复核：把占用席位、已受理意见和各版结论按当前关系重新分组，
// 明确独立组数、是否需要重办，以及重办将实际采用哪些机构、哪些评阅人的意见。
export function relationReview(s, raw, ctx) {
  shape(raw, ['case']);
  const file = s.file(code(raw.case));
  const round = s.round(file.round_id);
  const who = s.operator(ctx.actor, ['chair', 'intake', 'auditor', 'approver', 'registrar']);
  need(['auditor', 'approver', 'registrar'].includes(who.role) || who.school_id === round.school_id,
    'operator_scope', '没有此轮材料的关系复核权限');
  const now = ctx.now;
  const relationRows = s.all('SELECT * FROM school_relation WHERE topic=? ORDER BY registered_at,id', round.topic);
  const relations = relationRows.map(relationSummary);
  const activeRelationIds = relationRows
    .filter((row) => row.status === 'confirmed' && row.starts <= now && now < row.ends)
    .map((row) => row.id);
  const grouping = schoolGrouping(s,
    s.all('SELECT DISTINCT school_id FROM assignment WHERE case_id=?', file.id).map((row) => row.school_id),
    round.topic, now);
  const assignmentRows = s.all(`SELECT a.*, o.id AS opinion_id, o.verdict AS opinion_verdict,
      o.disputed_at AS opinion_disputed, o.filed_at AS opinion_filed_at
    FROM assignment a LEFT JOIN opinion o ON o.assignment_id=a.id
    WHERE a.case_id=? ORDER BY a.id`, file.id);
  const groupSeatCounts = new Map();
  const groupFiledCounts = new Map();
  for (const row of assignmentRows) {
    const key = (grouping.get(row.school_id) ?? { key: `indep:${row.school_id}` }).key;
    groupSeatCounts.set(key, (groupSeatCounts.get(key) ?? 0) + 1);
    if (row.phase === 'filed' && row.opinion_disputed === null) {
      groupFiledCounts.set(key, (groupFiledCounts.get(key) ?? 0) + 1);
    }
  }
  const seats = assignmentRows.map((row) => {
    const group = grouping.get(row.school_id) ?? { key: `indep:${row.school_id}`, relationIds: [] };
    const live = liveAssignment(row, now);
    const ownFiled = row.phase === 'filed' && row.opinion_disputed === null;
    // 该组是否已有另一份被受理的意见代表其独立判断；若有，这个仍在途的同组席位
    // 即使由本人合法完成，也不能再增加一个独立机构，须另行安排其他机构。
    const groupRepresentedByOther = (groupFiledCounts.get(group.key) ?? 0) - (ownFiled ? 1 : 0) > 0;
    const completable = live && (row.phase === 'offered' || row.phase === 'opened');
    const needsRearrangement = !ownFiled && groupRepresentedByOther;
    return {
      assignment: row.id, reviewer: row.reviewer, school: row.school_id, credential: row.credential,
      state: row.opinion_disputed !== null ? 'challenged'
        : ['offered', 'opened'].includes(row.phase) && !live ? 'expired' : row.phase,
      phase: row.phase, live, group: group.key, sharedRelations: group.relationIds,
      groupSeats: groupSeatCounts.get(group.key) ?? 1,
      groupFiled: groupFiledCounts.get(group.key) ?? 0,
      completable, needsRearrangement,
      openedAt: row.opened_at === null ? null : iso(row.opened_at), due: iso(row.due_at),
      opinion: row.opinion_id === null ? null : {
        opinion: row.opinion_id, verdict: row.opinion_verdict, filedAt: iso(row.opinion_filed_at),
        disputed: row.opinion_disputed !== null,
      },
    };
  });
  const completion = {
    completableSeats: seats.filter((seat) => seat.completable).map((seat) => seat.assignment),
    rearrangementSeats: seats.filter((seat) => seat.needsRearrangement).map((seat) => seat.assignment),
  };
  const qualified = qualifiedOpinions(s, file.id);
  const opinionGrouping = schoolGrouping(s, qualified.map((row) => row.school_id), round.topic, now);
  const basis = qualified.map((opinion) => {
    const group = opinionGrouping.get(opinion.school_id) ?? { key: `indep:${opinion.school_id}`, relationIds: [] };
    return {
      opinion: opinion.id, assignment: opinion.assignment_id, reviewer: reviewerOfOpinion(s, opinion),
      school: opinion.school_id, group: group.key, sharedRelations: group.relationIds,
      verdict: opinion.verdict, filedAt: iso(opinion.filed_at),
    };
  });
  const groupKeys = [...new Set(basis.map((item) => item.group))];
  const ready = basis.filter((item) => item.verdict === 'ready').length;
  const revise = basis.length - ready;
  const majority = ready === revise ? null : ready > revise ? 'ready' : 'revise';

  const releaseRows = s.all('SELECT * FROM release WHERE case_id=? ORDER BY issued_at,id', file.id);
  const releases = releaseRows.map((release) => {
    const endorsed = s.all(`SELECT o.id,o.school_id,o.verdict,a.reviewer
      FROM endorsement e JOIN opinion o ON o.id=e.opinion_id JOIN assignment a ON a.id=o.assignment_id
      WHERE e.release_id=? ORDER BY o.id`, release.id);
    const endorsedGrouping = schoolGrouping(s, endorsed.map((row) => row.school_id), round.topic, now);
    const endorsedView = endorsed.map((row) => {
      const group = endorsedGrouping.get(row.school_id) ?? { key: `indep:${row.school_id}` };
      return { opinion: row.id, reviewer: row.reviewer, school: row.school_id, group: group.key, verdict: row.verdict };
    });
    return {
      release: release.id, predecessor: release.predecessor, chair: release.chair, seal: release.seal,
      issuedAt: iso(release.issued_at), status: statusOf(release, file, now),
      restrictedAt: release.restricted_at === null ? null : iso(release.restricted_at),
      restriction: release.restriction, supersededAt: release.superseded_at === null ? null : iso(release.superseded_at),
      endorsed: endorsedView, independentGroups: new Set(endorsedView.map((item) => item.group)).size,
    };
  });
  const current = releaseRows.find((row) => row.superseded_at === null) ?? null;
  const currentView = current ? releases.find((item) => item.release === current.id) : null;
  const openLiveSeats = seats.filter((seat) => seat.live && (seat.phase === 'offered' || seat.phase === 'opened'));
  const windowOk = round.intake_ends <= now && now < round.review_ends;
  const consentOk = file.status === 'consented' && file.consent_at !== null &&
    file.consent_at <= now && now < file.consent_until;
  const blockers = [];
  if (groupKeys.length < round.quorum) blockers.push('independent-quorum');
  if (majority === null) blockers.push('review-split');
  if (openLiveSeats.length) blockers.push('review-open');
  if (!windowOk) blockers.push('release-window');
  if (!consentOk) blockers.push('material-consent');
  const basisDeficient = currentView !== null && currentView.independentGroups < round.quorum;
  const reissueRequired = current !== null &&
    (current.restricted_at !== null || current.superseded_at !== null || basisDeficient);
  const reissuePossible = reissueRequired && blockers.length === 0 && current.restricted_at !== null;
  return {
    case: file.id, label: file.label, round: round.id, topic: round.topic,
    quorum: round.quorum, seatCap: round.seat_cap, at: iso(now),
    relations, activeRelations: activeRelationIds,
    seats, completion,
    opinions: basis,
    releases,
    judgment: {
      opinionCount: basis.length, independentGroups: groupKeys.length,
      ready, revise, majority,
      currentRelease: current?.id ?? null,
      currentRestricted: current?.restricted_at !== null,
      reissueRequired, reissuePossible, blockers,
      missingGroups: Math.max(0, round.quorum - groupKeys.length),
      basis,
      redoReviewers: [...new Set(basis.map((item) => item.reviewer).filter(Boolean))],
    },
  };
}
