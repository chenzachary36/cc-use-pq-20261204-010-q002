import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assign, at, caseReady, confirmRelationInput, enroll, finishInput, opinion,
  receiptInput, relationInput, recheck, roundInput,
} from '../samples/workflow.mjs';
import { environment, panel, reject } from './support.mjs';

const writeRelation = (overrides = {}) => relationInput({
  schools: ['north', 'east'], topic: 'writing', starts: at(0), ends: at(60), ...overrides,
});

test('共用关系登记须有两校、方向和时期，登记与独立确认分权且拒绝重叠', (t) => {
  const { book } = environment(t);
  reject(book, 'registrar', 'bad-pair', 1, writeRelation({ schools: ['north'] }), 'relation_pair');
  reject(book, 'registrar', 'same-school', 1, writeRelation({ schools: ['north', 'north'] }), 'relation_pair');
  reject(book, 'registrar', 'unknown-school', 1, writeRelation({ schools: ['north', 'nowhere'] }), 'missing');
  reject(book, 'registrar', 'bad-topic', 1, writeRelation({ topic: 'astrology' }), 'choice');
  reject(book, 'registrar', 'bad-window', 1, writeRelation({ starts: at(20), ends: at(10) }), 'interval');
  reject(book, 'intake', 'wrong-role', 1, writeRelation({ schools: ['south', 'west'] }), 'operator_scope');
  const first = book.put('rel-one', 'registrar', 1, writeRelation({ reason: '写作共用办公室登记' }));
  assert.equal(first.status, 'registered');
  assert.deepEqual(first.schools, ['east', 'north']);
  reject(book, 'registrar', 'self-confirm', 2,
    { kind: 'confirm-relation', relation: 'rel-one', decision: 'confirmed', reason: '自己确认' },
    'operator_scope');
  reject(book, 'approver', 'missing-relation', 2,
    confirmRelationInput('rel-missing'), 'missing');
  reject(book, 'registrar', 'overlap', 2,
    writeRelation({ schools: ['east', 'north'], starts: at(10), ends: at(50) }),
    'relation_overlap');
  const listed = book.query('relations', { topic: 'writing' }, 2, 'auditor');
  assert.equal(listed.relations.length, 1);
  assert.equal(listed.relations[0].id, 'rel-one');
  assert.equal(book.audit().consistent, true);
});

test('待发结论在关系核实后不得把共用两校计为两个独立机构，补入其他机构后可出具', (t) => {
  const { book, anna, bai } = panel(t, { members: [['anna', 'north'], ['bai', 'east']] });
  caseReady(book, 'case-b', 5, undefined, { participant: 'participant-b' });
  const a = assign(book, 'w-seat-a', anna, 6);
  const b = assign(book, 'w-seat-b', bai, 6);
  opinion(book, a, 7);
  opinion(book, b, 8);
  book.put('rel-register', 'registrar', 9, writeRelation());
  const confirmed = book.put('rel-confirm', 'approver', 10, confirmRelationInput('rel-register'));
  assert.equal(confirmed.status, 'confirmed');
  assert.deepEqual(confirmed.limited, []);
  const docket = book.query('docket', { round: 'review' }, 11, 'chair');
  const entry = docket.entries.find((row) => row.case === 'case-a');
  assert.equal(entry.action, 'assign');
  assert.equal(entry.opinions, 2);
  assert.equal(entry.independentGroups, 1);
  assert.equal(entry.relationMerged, true);
  const roster = book.query('availability', { case: 'case-a' }, 12, 'chair');
  const baiEntry = roster.candidates.find((row) => row.reviewer === 'bai');
  assert.equal(baiEntry.assignable, false);
  assert.equal(baiEntry.reason, 'shared-office');
  const review = book.query('relation-review', { case: 'case-a' }, 12, 'chair');
  assert.equal(review.judgment.independentGroups, 1);
  assert.equal(review.judgment.missingGroups, 1);
  assert.ok(review.judgment.blockers.includes('independent-quorum'));
  // 收件区间结束后，待发结论仍因独立组数不足被拒。
  reject(book, 'chair', 'premature-publish', 15, finishInput(), 'review_quorum');
  // 新的独立机构评阅人补位后，独立组数达到 quorum。
  const cai = enroll(book, 'cai', 'south', 16);
  const c = assign(book, 'w-seat-c', cai, 17);
  opinion(book, c, 18);
  const bundle = book.put('w-published', 'chair', 20, finishInput());
  assert.deepEqual(bundle.body.tally, { ready: 3, revise: 0, verdict: 'ready' });
  const proof = recheck(book, bundle, 20);
  assert.equal(proof.authentic, true);
  assert.equal(proof.independentGroups, 2);
  assert.equal(book.audit().consistent, true);
});

test('关系确认限制旧结论并送达经办人待办，继续分派与重新出具全链路真实办理', (t) => {
  const { book, anna, bai, cai } = panel(t);
  const a = assign(book, 'r-seat-a', anna, 6);
  const b = assign(book, 'r-seat-b', bai, 6);
  opinion(book, a, 7);
  opinion(book, b, 8);
  const old = book.put('r-old-release', 'chair', 16, finishInput());
  book.put('r-old-receipt', 'intake', 17, receiptInput(old.release, old.seal));
  book.put('r-register', 'registrar', 18, writeRelation());
  const confirmed = book.put('r-confirm', 'approver', 19, confirmRelationInput('r-register'));
  assert.deepEqual(confirmed.limited, [old.release]);
  assert.equal(confirmed.pendingReceipts[0].representative, 'intake');
  const inbox = book.query('receipt-inbox', { round: 'review' }, 19, 'intake');
  assert.equal(inbox.receipts[0].needsAction, true);
  assert.match(inbox.receipts[0].reason, /共用/);
  assert.equal(recheck(book, old, 19).status, 'restricted');
  assert.equal(book.query('opinion-proof', { opinion: 'opinion-r-seat-a' }, 19).state, 'accepted');
  // 历史台账仍按生产时所属学校留证。
  const history = book.query('case-history', { case: 'case-a' }, 19, 'auditor');
  assert.equal(history.assignments.length, 2);
  assert.deepEqual(history.assignments.map((row) => row.credential).sort(),
    [anna.credential, bai.credential].sort());
  const panelNow = book.query('panel', { case: 'case-a' }, 19, 'chair');
  const ga = panelNow.seats.find((row) => row.assignment === 'r-seat-a').group;
  const gb = panelNow.seats.find((row) => row.assignment === 'r-seat-b').group;
  assert.equal(ga, gb);
  assert.deepEqual(panelNow.seats.find((row) => row.assignment === 'r-seat-b').sharedRelations, ['r-register']);
  reject(book, 'chair', 'r-dup-seat', 20, {
    kind: 'add-seat', case: 'case-a', credential: bai.credential,
    fields: ['goal', 'student-work'], acceptUntil: at(24),
  }, 'seat_independence');
  const c = assign(book, 'r-seat-c', cai, 20);
  opinion(book, c, 21);
  const review = book.query('relation-review', { case: 'case-a' }, 22, 'chair');
  assert.equal(review.judgment.independentGroups, 2);
  assert.equal(review.judgment.reissuePossible, true);
  assert.deepEqual(review.judgment.redoReviewers.sort(), ['anna', 'bai', 'cai']);
  const corrected = book.put('r-new-release', 'chair', 23, finishInput('case-a', old.release));
  assert.equal(corrected.body.predecessor, old.release);
  assert.equal(corrected.body.tally.ready, 3);
  const correctedProof = recheck(book, corrected, 23);
  assert.equal(correctedProof.current, true);
  assert.equal(correctedProof.independentGroups, 2);
  book.put('r-new-receipt', 'intake', 24, receiptInput(corrected.release, corrected.seal));
  const responded = book.put('r-respond', 'intake', 25, {
    kind: 'respond-to-restriction', receipt: 'r-old-receipt', resolution: 'replaced',
    successor: corrected.release, note: '补入南站学校意见后重新出具',
  });
  assert.equal(responded.successor, corrected.release);
  const inboxAfter = book.query('receipt-inbox', { round: 'review' }, 25, 'intake');
  const handled = inboxAfter.receipts.find((row) => row.receipt === 'r-old-receipt');
  assert.equal(handled.needsAction, false);
  assert.equal(handled.response.successor, corrected.release);
  assert.equal(recheck(book, old, 25).status, 'superseded');
  assert.equal(book.audit({ sequence: 0, hash: '0'.repeat(64) }).consistent, true);
});

test('材料已含足够其他机构意见时无需补评，重办直接采用现有意见并可核对使用了谁', (t) => {
  const { book, anna, bai, cai } = panel(t);
  const a = assign(book, 'c-seat-a', anna, 6);
  const b = assign(book, 'c-seat-b', bai, 6);
  const c = assign(book, 'c-seat-c', cai, 6);
  opinion(book, a, 7);
  opinion(book, b, 8);
  opinion(book, c, 9);
  const old = book.put('c-old', 'chair', 16, finishInput());
  book.put('c-receipt', 'intake', 17, receiptInput(old.release, old.seal));
  book.put('c-register', 'registrar', 18, writeRelation());
  book.put('c-confirm', 'approver', 19, confirmRelationInput('c-register'));
  const review = book.query('relation-review', { case: 'case-a' }, 20, 'chair');
  assert.equal(review.judgment.reissueRequired, true);
  assert.equal(review.judgment.reissuePossible, true);
  assert.equal(review.judgment.missingGroups, 0);
  assert.deepEqual(review.judgment.redoReviewers.sort(), ['anna', 'bai', 'cai']);
  const oldView = review.releases.find((row) => row.release === old.release);
  assert.equal(oldView.independentGroups, 2);
  assert.deepEqual(oldView.endorsed.map((row) => row.reviewer).sort(), ['anna', 'bai', 'cai']);
  const corrected = book.put('c-new', 'chair', 21, finishInput('case-a', old.release));
  assert.deepEqual(corrected.body.tally, { ready: 3, revise: 0, verdict: 'ready' });
  assert.equal(recheck(book, corrected, 21).independentGroups, 2);
  book.put('c-new-receipt', 'intake', 22, receiptInput(corrected.release, corrected.seal));
  book.put('c-respond', 'intake', 23, {
    kind: 'respond-to-restriction', receipt: 'c-receipt', resolution: 'replaced',
    successor: corrected.release, note: '现有南站意见已满足独立组数',
  });
  assert.equal(book.audit().consistent, true);
});

test('登记被拒绝后仍按学校编号独立；批准人一次性登记可直接核实并限制', (t) => {
  const { book, anna, bai } = panel(t, { members: [['anna', 'north'], ['bai', 'east']] });
  const a = assign(book, 'd-seat-a', anna, 6);
  const b = assign(book, 'd-seat-b', bai, 6);
  opinion(book, a, 7);
  opinion(book, b, 8);
  book.put('d-pending', 'registrar', 9, writeRelation());
  book.put('d-decline', 'approver', 10,
    confirmRelationInput('d-pending', 'declined', '共用范围证据不足'));
  const published = book.put('d-published', 'chair', 16, finishInput());
  assert.deepEqual(published.body.tally, { ready: 2, revise: 0, verdict: 'ready' });
  const proof = recheck(book, published, 16);
  assert.equal(proof.authentic, true);
  assert.equal(proof.independentGroups, 2);
  // 批准人以完整要素一次性登记，登记即核实，处置立即生效。
  const direct = book.put('d-direct', 'approver', 18, writeRelation());
  assert.equal(direct.status, 'confirmed');
  assert.deepEqual(direct.limited, [published.release]);
  assert.equal(recheck(book, published, 18).status, 'restricted');
  assert.equal(book.audit().consistent, true);
});

test('同一对学校在不受影响的方向仍可各占独立席位并正常出具', (t) => {
  const { book, anna, bai } = panel(t, {
    members: [['anna', 'north', { topics: ['writing', 'presentation'] }],
      ['bai', 'east', { topics: ['writing', 'presentation'] }]],
  });
  book.put('p-register', 'registrar', 6, writeRelation());
  const confirmed = book.put('p-confirm', 'approver', 7, confirmRelationInput('p-register'));
  assert.deepEqual(confirmed.limited, []);
  // 写作方向同组第二席被拒。
  const wA = assign(book, 'w-only-a', anna, 8);
  reject(book, 'chair', 'w-only-b', 8, {
    kind: 'add-seat', case: 'case-a', credential: bai.credential,
    fields: ['goal', 'student-work'], acceptUntil: at(12),
  }, 'seat_independence');
  assert.ok(wA.handoff.assignment);
  // 展示方向是另一方向：关系不参与分组。
  book.put('review-p', 'chair', 9, roundInput({
    topic: 'presentation', starts: at(9), intakeEnds: at(13), reviewEnds: at(55),
    quorum: 2, seatCap: 3,
  }));
  caseReady(book, 'case-p', 10, ['goal', 'student-work', 'checking'], { round: 'review-p', until: 53 });
  const pA = assign(book, 'p-seat-a', anna, 11, 'case-p', { acceptUntil: 15 });
  const pB = assign(book, 'p-seat-b', bai, 11, 'case-p', { acceptUntil: 15 });
  opinion(book, pA, 12);
  opinion(book, pB, 13);
  const presentation = book.put('p-published', 'chair', 16, finishInput('case-p'));
  assert.deepEqual(presentation.body.tally, { ready: 2, revise: 0, verdict: 'ready' });
  const pProof = recheck(book, presentation, 16);
  assert.equal(pProof.authentic, true);
  assert.equal(pProof.independentGroups, 2);
  assert.equal(book.query('relations', { topic: 'presentation' }, 16).relations.length, 0);
  assert.equal(book.query('relations', { topic: 'writing' }, 16).relations[0].status, 'confirmed');
  const pPanel = book.query('panel', { case: 'case-p' }, 16, 'chair');
  const groups = pPanel.seats.map((row) => row.group).sort();
  assert.deepEqual(groups, ['indep:east', 'indep:north']);
  assert.deepEqual(pPanel.seats.map((row) => row.sharedRelations), [[], []]);
  assert.equal(book.audit().consistent, true);
});

test('关系确认时同组在途席位仍可由本人合法完成，重复组席位被识别为需另行安排', (t) => {
  const { book, anna, bai } = panel(t, { members: [['anna', 'north'], ['bai', 'east']] });
  // bai 的席位已完成意见；anna 的席位仍处于待受理（延长接单窗口）。
  const filedB = assign(book, 'live-filed-b', bai, 6);
  const liveA = assign(book, 'live-open-a', anna, 6, 'case-a', { acceptUntil: 20 });
  opinion(book, filedB, 7);
  book.put('live-register', 'registrar', 9, writeRelation());
  book.put('live-confirm', 'approver', 10, confirmRelationInput('live-register'));
  const review = book.query('relation-review', { case: 'case-a' }, 11, 'chair');
  const seatA = review.seats.find((row) => row.assignment === 'live-open-a');
  const seatB = review.seats.find((row) => row.assignment === 'live-filed-b');
  assert.equal(seatA.group, seatB.group);
  assert.equal(seatA.completable, true);
  assert.equal(seatA.needsRearrangement, true);
  assert.equal(seatB.completable, false);
  assert.equal(seatB.needsRearrangement, false);
  assert.deepEqual(review.completion.completableSeats, ['live-open-a']);
  assert.deepEqual(review.completion.rearrangementSeats, ['live-open-a']);
  // 评阅人本人与原签名真实，关系确认不阻止其完成本席位；但它不增加独立组数。
  opinion(book, liveA, 12);
  const proof = book.query('opinion-proof', { opinion: 'opinion-live-open-a' }, 13);
  assert.equal(proof.verified, true);
  assert.equal(proof.state, 'accepted');
  const after = book.query('relation-review', { case: 'case-a' }, 13, 'chair');
  assert.equal(after.judgment.independentGroups, 1);
  assert.deepEqual(after.completion.completableSeats, []);
  reject(book, 'chair', 'live-publish', 17, finishInput(), 'review_quorum');
  assert.equal(book.audit().consistent, true);
});
