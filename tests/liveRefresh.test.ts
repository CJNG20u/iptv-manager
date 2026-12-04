import assert from 'node:assert/strict';
import test from 'node:test';
import { createRefreshQueue, reconcileCollection, reconcileRows } from '../src/services/liveRefresh.ts';

test('refreshes are serialized and coalesced', async () => {
  const values: number[] = [];
  const pending: ((value: number) => void)[] = [];
  const queue = createRefreshQueue<number>(() => new Promise(resolve => pending.push(resolve)),
    value => values.push(value), error => assert.fail(String(error)));
  const first = queue.refresh();
  await Promise.resolve();
  assert.equal(queue.refresh(), first);
  assert.equal(queue.refresh(), first);
  assert.equal(pending.length, 1);
  pending[0](1);
  await Promise.resolve();
  assert.equal(pending.length, 2);
  pending[1](2);
  await first;
  assert.deepEqual(values, [1, 2]);
});

test('an obsolete request cannot commit even if the transport ignores abort', async () => {
  const pending: { signal: AbortSignal; resolve: (value: string) => void }[] = [];
  const values: string[] = [];
  const queue = createRefreshQueue<string>(signal => new Promise(resolve => pending.push({ signal, resolve })),
    value => values.push(value), error => assert.fail(String(error)));
  const first = queue.refresh();
  await Promise.resolve();
  queue.cancel();
  assert.equal(pending[0].signal.aborted, true);
  queue.refresh();
  pending[0].resolve('obsolete');
  await Promise.resolve();
  assert.deepEqual(values, []);
  pending[1].resolve('current');
  await first;
  assert.deepEqual(values, ['current']);
});

test('failed refreshes retain the last successful snapshot; new feeds reuse unchanged rows', async () => {
  let rows: { id: string; verified: boolean }[] = [];
  const original = { id: 'feed@HD', verified: true };
  const additional = { id: 'other@SD', verified: true };
  let next = [original];
  let failing = false;
  const errors: unknown[] = [];
  const queue = createRefreshQueue(async () => {
    if (failing) throw new Error('offline');
    return next;
  }, value => { rows = reconcileRows(rows, value); }, error => errors.push(error));
  await queue.refresh();
  const first = rows;
  failing = true;
  await queue.refresh();
  assert.equal(rows, first);
  assert.equal(errors.length, 1);
  failing = false;
  next = [{ ...original }, additional];
  await queue.refresh();
  assert.equal(rows[0], original);
  assert.deepEqual(rows, next);
  const second = rows;
  await queue.refresh();
  assert.equal(rows, second);
});

test('playlist refresh retains the order and identities of unrelated playlists', () => {
  const first = { id: 'first', items: ['feed-a'] };
  const second = { id: 'second', items: ['feed-b'] };
  const updated = { ...first, items: ['feed-a', 'feed-c'] };
  const previous = [first, second];
  assert.equal(reconcileCollection(previous, [{ ...second }, { ...first }]), previous);
  const result = reconcileCollection(previous, [{ ...second }, updated]);
  assert.deepEqual(result, [updated, second]);
  assert.equal(result[1], second);
});
