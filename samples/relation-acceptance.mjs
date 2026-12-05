import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assign, at, caseReady, confirmRelation, desk, enroll, establish, finishInput,
  opinion, receiptInput, relationInput, registerRelation, recheck, roundInput,
} from './workflow.mjs';

// 场景：north 与 east 两所外校在 writing（写作）方向共用一个评阅办公室，
// 但在 presentation（展示）方向仍各自独立。旧台账按学校编号判独立性，
// 已把两校意见分别算进同一份写作结论。本脚本由各业务身份实际办理：
// 登记关系 → 独立确认并处置旧结论 → 经办人收到待处理 → 识别可否补位 →
// 继续分派其他机构 → 重新出具并签收替用 →  unaffected 方向照旧。
const path = mkdtempSync(join(tmpdir(), 'relation-review-'));
try {
  const book = desk(join(path, 'desk.sqlite'));
  book.put('initialize', 'registrar', 0, establish());
  const anna = enroll(book, 'anna', 'north', 1);
  const bob = enroll(book, 'bob', 'east', 1);
  const cai = enroll(book, 'cai', 'south', 1);
  book.put('review', 'chair', 2, roundInput());
  caseReady(book);

  // 旧流程：两校各占一个“独立”席位，两条真实签名意见被分别计数并签发。
  const seatA = assign(book, 'rel-seat-a', anna, 6);
  const seatB = assign(book, 'rel-seat-b', bob, 6);
  opinion(book, seatA, 7);
  opinion(book, seatB, 8);
  const oldRelease = book.put('rel-publish-old', 'chair', 16, finishInput());
  assert.equal(oldRelease.body.tally.ready, 2);
  book.put('rel-receipt', 'intake', 17,
    receiptInput(oldRelease.release, oldRelease.seal, 'teaching'));
  const oldPacketCheck = recheck(book, oldRelease, 17);
  assert.equal(oldPacketCheck.authentic, true);
  assert.equal(oldPacketCheck.current, true);

  // 有权人员登记经独立认可的共用关系：两校、方向、适用时期。
  const registered = registerRelation(book, 'rel-office', 18, 'registrar',
    relationInput({ starts: at(0), ends: at(60) }));
  assert.equal(registered.status, 'registered');
  assert.deepEqual(registered.schools, ['east', 'north']);

  // 登记员不能自行确认；批准人独立核实后确认，系统随即重新判断并限制旧结论。
  const forbidden = book.call(['submit', 'registrar', at(18), 'rel-self-confirm', '-'],
    { kind: 'confirm-relation', relation: 'rel-office', decision: 'confirmed', reason: '自行确认' });
  assert.equal(forbidden.exit, 1);
  assert.equal(forbidden.answer.code, 'operator_scope');
  const confirmed = confirmRelation(book, 'rel-confirm', 19, 'rel-office', 'approver');
  assert.equal(confirmed.status, 'confirmed');
  assert.deepEqual(confirmed.limited, [oldRelease.release]);
  assert.equal(confirmed.pendingReceipts.length, 1);
  assert.equal(confirmed.pendingReceipts[0].receipt, 'rel-receipt');
  assert.deepEqual(confirmed.rejudgedSeats.map((seat) => seat.assignment).sort(),
    ['rel-seat-a', 'rel-seat-b']);

  // 实际经办人在签收待办中收到缺少独立依据的结论。
  const inbox = book.query('receipt-inbox', { round: 'review' }, 19, 'intake');
  const pending = inbox.receipts.find((row) => row.receipt === 'rel-receipt');
  assert.equal(pending.needsAction, true);
  assert.match(pending.reason, /共用.*评阅办公室/);

  // 旧签名与历史意见仍可核验，但旧结论已被限制，不再是现行结论。
  const oldAfter = recheck(book, oldRelease, 19);
  assert.equal(oldAfter.authentic, true);
  assert.equal(oldAfter.status, 'restricted');
  assert.equal(oldAfter.relationBasisDeficient, true);
  const opinionProof = book.query('opinion-proof', { opinion: 'opinion-rel-seat-a' }, 19, 'auditor');
  assert.equal(opinionProof.verified, true);
  assert.equal(opinionProof.state, 'accepted');

  // 关系复核：两条意见同属一个独立组， quorum=2，缺一个独立机构。
  const reviewBefore = book.query('relation-review', { case: 'case-a' }, 19, 'chair');
  assert.equal(reviewBefore.judgment.independentGroups, 1);
  assert.equal(reviewBefore.judgment.missingGroups, 1);
  assert.equal(reviewBefore.judgment.reissueRequired, true);
  assert.equal(reviewBefore.judgment.reissuePossible, false);
  assert.deepEqual(reviewBefore.judgment.blockers, ['independent-quorum']);
  const panel = book.query('panel', { case: 'case-a' }, 19, 'chair');
  const groupA = panel.seats.find((seat) => seat.assignment === 'rel-seat-a').group;
  const groupB = panel.seats.find((seat) => seat.assignment === 'rel-seat-b').group;
  assert.equal(groupA, groupB);
  assert.deepEqual(panel.seats.find((seat) => seat.assignment === 'rel-seat-b').sharedRelations, ['rel-office']);

  // 分派名册识别：同组的 east 评阅人不能再作为第二个独立席位；south 仍可合法补位。
  const roster = book.query('availability', { case: 'case-a' }, 19, 'chair');
  const bobCandidate = roster.candidates.find((row) => row.reviewer === 'bob');
  const caiCandidate = roster.candidates.find((row) => row.reviewer === 'cai');
  assert.equal(bobCandidate.assignable, false);
  assert.equal(bobCandidate.reason, 'shared-office');
  assert.equal(caiCandidate.assignable, true);
  const dupSeat = book.call(['submit', 'chair', at(20), 'rel-bob-dup', '-'], {
    kind: 'add-seat', case: 'case-a', credential: bob.credential,
    fields: ['goal', 'student-work'], acceptUntil: at(24),
  });
  assert.equal(dupSeat.exit, 1);
  assert.equal(dupSeat.answer.code, 'seat_independence');

  // 负责人继续分派真正独立的第三机构，并完成其意见。
  const seatC = assign(book, 'rel-seat-c', cai, 20);
  opinion(book, seatC, 21);
  const reviewAfter = book.query('relation-review', { case: 'case-a' }, 22, 'chair');
  assert.equal(reviewAfter.judgment.independentGroups, 2);
  assert.equal(reviewAfter.judgment.reissuePossible, true);
  assert.deepEqual(reviewAfter.judgment.blockers, []);
  assert.deepEqual(reviewAfter.judgment.redoReviewers.sort(), ['anna', 'bob', 'cai']);

  // 重新出具：新结论把共用组计为一个独立范围，冻结三条真实意见的多数结果。
  const corrected = book.put('rel-publish-new', 'chair', 23, finishInput('case-a', oldRelease.release));
  assert.equal(corrected.body.predecessor, oldRelease.release);
  assert.deepEqual(corrected.body.tally, { ready: 3, revise: 0, verdict: 'ready' });
  const correctedCheck = recheck(book, corrected, 23);
  assert.equal(correctedCheck.authentic, true);
  assert.equal(correctedCheck.current, true);
  assert.equal(correctedCheck.considered, 3);
  assert.equal(correctedCheck.independentGroups, 2);

  // 实际经办人签收更正件，并对原签收登记替用处置。
  book.put('rel-receipt-new', 'intake', 24,
    receiptInput(corrected.release, corrected.seal, 'teaching'));
  const response = book.put('rel-respond', 'intake', 25, {
    kind: 'respond-to-restriction', receipt: 'rel-receipt', resolution: 'replaced',
    successor: corrected.release, note: '写作材料已按共用办公室关系补入南站学校意见后重新出具',
  });
  assert.equal(response.resolution, 'replaced');
  const inboxAfter = book.query('receipt-inbox', { round: 'review' }, 25, 'intake');
  const handled = inboxAfter.receipts.find((row) => row.receipt === 'rel-receipt');
  assert.equal(handled.needsAction, false);
  assert.equal(handled.response.successor, corrected.release);
  assert.equal(recheck(book, oldRelease, 25).status, 'superseded');
  assert.equal(recheck(book, corrected, 25).status, 'current');
  assert.equal(book.audit().consistent, true);

  // 不受影响的方向：同一对学校在 presentation 轮次仍可各占独立席位并正常出具。
  const pip = enroll(book, 'pip', 'north', 26, { topics: ['writing', 'presentation'] });
  const qia = enroll(book, 'qia', 'east', 26, { topics: ['writing', 'presentation'] });
  book.put('review-p', 'chair', 27, roundInput({
    topic: 'presentation', starts: at(27), intakeEnds: at(31), reviewEnds: at(60),
    quorum: 2, seatCap: 3,
  }));
  caseReady(book, 'case-p', 28, ['goal', 'student-work', 'checking'], { round: 'review-p', until: 58 });
  const pA = assign(book, 'p-seat-a', pip, 29, 'case-p', { acceptUntil: 33 });
  const pB = assign(book, 'p-seat-b', qia, 29, 'case-p', { acceptUntil: 33 });
  opinion(book, pA, 30);
  opinion(book, pB, 31);
  const presentation = book.put('p-publish', 'chair', 35, finishInput('case-p'));
  assert.deepEqual(presentation.body.tally, { ready: 2, revise: 0, verdict: 'ready' });
  const pCheck = recheck(book, presentation, 35);
  assert.equal(pCheck.authentic, true);
  assert.equal(pCheck.independentGroups, 2);
  assert.equal(book.query('relations', { topic: 'presentation' }, 35).relations.length, 0);
  assert.equal(book.query('relations', { topic: 'writing' }, 35).relations[0].status, 'confirmed');
  assert.equal(book.audit().consistent, true);

  console.log(JSON.stringify({
    relation: confirmed.relation,
    restrictedOld: confirmed.limited,
    pendingToHandler: confirmed.pendingReceipts.length,
    groupsBefore: reviewBefore.judgment.independentGroups,
    groupsAfter: reviewAfter.judgment.independentGroups,
    redoReviewers: reviewAfter.judgment.redoReviewers,
    correctedOpinions: corrected.body.tally.ready,
    presentationIndependentGroups: pCheck.independentGroups,
    journal: book.audit().sequence,
  }));
} finally {
  rmSync(path, { force: true, recursive: true });
}
