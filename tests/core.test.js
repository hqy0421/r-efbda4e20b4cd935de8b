import test from 'node:test';
import assert from 'node:assert/strict';
import { ByteMeter } from '../budget/meter.js';
import { BriefShelf } from '../budget/shelf.js';
import { decodeBrief } from '../catalog/brief.js';
import { loadSchedule } from '../origin/schedule.js';
import { Conditions } from '../intent/conditions.js';
import { DwellIntent } from '../intent/dwell.js';
import { PassageSamples } from '../navigation/comparison.js';
import { warmOwnership } from '../transfer/ownership.js';
import { occupancy } from '../transfer/phases.js';

test('reservations cover estimates, reconcile actual bytes, and hold seats through cancellation', () => {
  const meter = new ByteMeter(100, 2);
  const a = meter.reserve('a/day', 60);
  const b = meter.reserve('b/day', 20);
  assert.equal(meter.quote(10).reason, 'lanes');
  meter.progress(a.ticket, 64);
  meter.progress(b.ticket, 6);
  assert.equal(meter.snapshot().reserved, 84);
  assert.deepEqual(meter.finish(b.ticket), { key: 'b/day', paid: 6, released: 14 });
  assert.equal(meter.finish(b.ticket), null);
  assert.equal(meter.quote(31).reason, 'allowance');
  meter.configure(50, 0);
  assert.equal(meter.snapshot().overage, 20);
  meter.finish(a.ticket);
  assert.equal(meter.snapshot().paid, 70);
});

test('directory estimates are measured UTF-8 bytes, and wrong edition is rejected', async () => {
  const { documents, directory } = await loadSchedule();
  for (const station of directory.list()) {
    const day = directory.select(station.id, 'day');
    const night = directory.select(station.id, 'night');
    const { body } = documents.get(night.key);
    assert.equal(body.length, night.bytes);
    assert.equal(decodeBrief(body, night).calls.length, night.stops);
    assert.throws(() => decodeBrief(body, day), /different issue/);
  }
});

test('retained brief allows repeated consumption up to the exact expiry boundary', () => {
  let now = 0;
  const shelf = new BriefShelf({ capacity: 1, now: () => now });
  const a = { key: 'a/day', revision: '1', ttlMs: 100 };
  const b = { key: 'b/day', revision: '1', ttlMs: 100 };
  shelf.put(a, { ...a, bytes: 10 }, 'a');
  now = 10;
  assert.equal(shelf.consume(a).ageMs, 10);
  assert.equal(shelf.consume(a).ordinal, 2);
  shelf.put(b, { ...b, bytes: 20 }, 'b');
  assert.equal(shelf.snapshot().evicted, 1);
  now = 110;
  assert.equal(shelf.consume(b), null);
  assert.equal(shelf.snapshot().expired, 1);
});

test('obsolete dwell timer cannot fire, and leaving one of two sources preserves the other', () => {
  const timers = [];
  const fired = [];
  let now = 5;
  const dwell = new DwellIntent({
    delay: 100,
    now: () => now,
    schedule(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clear() {},
    fire: row => fired.push(row.key),
    note() {},
  });
  dwell.enter({ key: 'a/day' }, 'pointer');
  now = 50;
  dwell.enter({ key: 'b/day' }, 'focus');
  dwell.enter({ key: 'b/day' }, 'pointer');
  dwell.leave('b/day', 'pointer');
  timers[0].fn();
  assert.equal(fired.length, 0);
  timers[1].fn();
  assert.deepEqual(fired, ['b/day']);
});

test('simulated and observed background states require both to clear', () => {
  const conditions = new Conditions();
  conditions.background(true);
  conditions.observeBrowser(true, false);
  assert.equal(conditions.snapshot().reason, 'offline');
  conditions.observeBrowser(true, true);
  conditions.background(false);
  assert.equal(conditions.snapshot().reason, 'background');
  conditions.observeBrowser(false, true);
  assert.equal(conditions.snapshot().allowsWarm, true);
});

test('passage cohort rejects cross-profile and cross-revision comparisons', () => {
  const samples = new PassageSamples();
  const base = { key: 'a/day', start: 1, commit: 11, finish: 21, bytes: 100 };
  samples.add({ ...base, mode: 'cold', revision: '1', profile: 'feeder', receipt: 'r.1' });
  samples.add({ ...base, mode: 'reuse', revision: '1', profile: 'local', receipt: 'r.2' });
  samples.add({ ...base, mode: 'cold', revision: '2', profile: 'local', receipt: 'r.3' });
  assert.equal(samples.compare().length, 3);
  assert(samples.compare().every(row => row.gainMs === null));
  samples.add({ ...base, finish: 51, mode: 'cold', revision: '1', profile: 'local', receipt: 'r.4' });
  assert.equal(samples.compare().find(row => row.reuseCount).gainMs, 30);
});

test('ownership does not credit a receipt for a different selected brief', () => {
  const row = { id: 'r.2', purpose: 'warm', key: 'a/day', revision: '1', end: 30, outcome: 'complete', read: 100 };
  const sample = { mode: 'reuse', key: 'b/day', revision: '1', receipt: 'r.2', bytes: 100 };
  const report = warmOwnership([row], { entries: [] }, { rows: [sample], dropped: 0 }, { paid: 100 });
  assert.equal(report.totals.unused, 100);
  assert.equal(report.totals.avoided, 0);
});

test('occupancy accounts for both ends of adjacent requests without phantom overlap', () => {
  const overlap = occupancy([
    { start: 5, end: 10, purpose: 'warm' },
    { start: 10, end: 12, purpose: 'open' },
    { start: 11, end: 13, purpose: 'warm' },
  ], 14);
  assert.deepEqual(overlap, { peak: 2, warmOnly: 6, openOnly: 1, overlapping: 1, idle: 0, span: 8 });
});
