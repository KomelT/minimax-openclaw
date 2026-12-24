import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteApprovals } from '../lib/approvals.mjs';

const actor = { sessionKey: 's1', sessionId: 'generation', runId: 'r1' };
const name = 'minimax_si_add_inbox_item';
const args = { organisationId: 7, file: 'verified.pdf' };
const change = { method: 'POST', path: 'orgs/7/inbox', body: { exact: 'value' } };

for (const decision of ['deny', 'timeout', 'allow-always', 'cancelled']) {
  test(`does not execute without allow-once (${decision})`, () => {
    const gate = createWriteApprovals();
    const approval = gate.reserve(actor, name, 'call', args, change, 'Add invoice PDF');
    assert.equal(gate.take(actor, name, 'call', args), null);
    approval.onResolution(decision);
    assert.equal(gate.take(actor, name, 'call', args), null);
  });
}

test('approved snapshot is immutable, session-bound and may be consumed only once', () => {
  const gate = createWriteApprovals();
  const supplied = structuredClone(change);
  const a = gate.reserve(actor, name, 'call', args, supplied, 'Add invoice PDF', { filename: 'verified.pdf' });
  supplied.body.exact = 'substitute';
  assert.match(a.description, /orgs\/7\/inbox/);
  assert.match(a.description, /verified.pdf/);
  assert.deepEqual(a.allowedDecisions, ['allow-once', 'deny']);
  a.onResolution('allow-once');
  for (const wrong of [{ ...actor, sessionKey: 's2' }, { ...actor, sessionId: 'other' }, { ...actor, runId: 'r2' }]) {
    assert.equal(gate.take(wrong, name, 'call', args), null);
  }
  assert.deepEqual(gate.take(actor, name, 'call', args), change);
  a.onResolution('allow-once');
  assert.equal(gate.take(actor, name, 'call', args), null);
});

test('wrong arguments and expired decisions fail closed', () => {
  let time = 0;
  const gate = createWriteApprovals({ now: () => time });
  const a = gate.reserve(actor, name, 'one', args, change, 'preview');
  a.onResolution('allow-once');
  assert.equal(gate.take(actor, name, 'one', { ...args, organisationId: 8 }), null);
  assert.equal(gate.take(actor, name, 'one', args), null);
  const b = gate.reserve(actor, name, 'two', args, change, 'preview');
  time = b.timeoutMs + 1;
  b.onResolution('allow-once');
  assert.equal(gate.take(actor, name, 'two', args), null);
  assert.throws(() => gate.reserve({}, name, 'one', args, change, 'preview'), /INTERACTIVE_APPROVAL_REQUIRED/);
});
