import test from 'node:test';
import assert from 'node:assert/strict';
import { ByteMeter } from '../budget/meter.js';
import { BriefShelf } from '../budget/shelf.js';
import { Conditions } from '../intent/conditions.js';
import { Departures } from '../navigation/departures.js';
import { DepartureGrace, DEPARTURE_GRACE_MS, GRACE_CANCEL_REASON } from '../intent/grace.js';
import { TransferJournal } from '../transfer/journal.js';
import { BriefTransport } from '../transfer/reader.js';

function makeRig({ graceMs = DEPARTURE_GRACE_MS } = {}) {
  let time = 0;
  const now = () => time;
  const timers = [];
  const notes = [];
  const expires = [];
  const events = [];
  const cancelReasons = [];
  const meter = new ByteMeter(100000, 2);
  const shelf = new BriefShelf({ capacity: 4, now });
  const conditions = new Conditions();
  const flights = [];
  const transport = {
    start(selection, purpose, profile, progress = () => {}) {
      const pending = Promise.withResolvers();
      const id = 'run.' + (flights.length + 1);
      const flight = {
        id,
        purpose,
        profile,
        done: pending.promise,
        progress,
        cancel: reason => {
          cancelReasons.push(reason ?? null);
          pending.reject(new Error('aborted'));
        },
        complete: () => {
          progress(selection.bytes);
          pending.resolve({ id, brief: { ...selection } });
        },
      };
      flights.push(flight);
      return flight;
    },
  };
  const departures = new Departures({
    meter,
    shelf,
    conditions,
    transport,
    emit: (type, data) => events.push({ type, data }),
  });
  const grace = new DepartureGrace({
    graceMs,
    now,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clear: () => {},
    expire: (key, meta) => {
      expires.push({ key, ...meta });
      departures.stop(key, meta.reason);
    },
    note: (type, detail) => notes.push({ type, detail }),
  });
  return {
    setTime: value => { time = value; },
    timers, notes, expires, events, cancelReasons,
    meter, shelf, conditions, flights, departures, grace,
  };
}

const ridge = Object.freeze({ key: 'ridge/day', station: 'ridge', edition: 'day', revision: 'service-1.1.day', bytes: 8926, ttlMs: 30000 });
const pass = Object.freeze({ key: 'pass/day', station: 'pass', edition: 'day', revision: 'service-1.4.day', bytes: 4494, ttlMs: 30000 });

test('the reattachment window is the spec 300 ms and carries a stable cancel reason', () => {
  assert.equal(DEPARTURE_GRACE_MS, 300);
  assert.equal(GRACE_CANCEL_REASON, 'departure-grace');
});

test('grace arms a 300 ms deadline, reports remaining time, and return disarms a stale timer', () => {
  const rig = makeRig();
  assert.equal(rig.grace.arm('ridge/day'), true);
  assert.equal(rig.timers[0].ms, 300);
  assert.equal(rig.grace.snapshot()[0].remainingMs, 300);
  rig.setTime(120);
  assert.equal(rig.grace.snapshot()[0].remainingMs, 180);

  assert.equal(rig.grace.return('ridge/day'), true);
  assert.equal(rig.notes.at(-1).type, 'grace-return');
  assert.equal(rig.notes.at(-1).detail.heldMs, 120);
  assert.equal(rig.grace.has('ridge/day'), false);

  // The scheduler fake did not clear the job; its callback must be obsolete.
  rig.timers[0].fn();
  assert.equal(rig.notes.some(note => note.type === 'grace-expired'), false);
  assert.equal(rig.expires.length, 0);
  assert.equal(rig.grace.return('ridge/day'), false);
});

test('expiry fires once with the reason, and windows are independent per station/edition', () => {
  const rig = makeRig();
  rig.grace.arm('ridge/day');
  rig.grace.arm('pass/day');
  assert.equal(rig.timers.length, 2);
  assert.equal(rig.grace.arm('ridge/day'), false);

  rig.timers[0].fn();
  assert.deepEqual(rig.expires, [{ key: 'ridge/day', reason: 'departure-grace', graceMs: 300 }]);
  assert.equal(rig.notes.some(note => note.type === 'grace-expired'), true);
  assert.equal(rig.grace.has('ridge/day'), false);
  assert.equal(rig.grace.has('pass/day'), true);

  // Re-invoking the fired job must not expire twice.
  rig.timers[0].fn();
  assert.equal(rig.expires.length, 1);

  rig.grace.clear('pass/day');
  assert.equal(rig.grace.snapshot().length, 0);
  rig.grace.arm('works/day');
  rig.grace.clearAll();
  assert.equal(rig.grace.snapshot().length, 0);
  rig.timers[1].fn();
  assert.equal(rig.expires.length, 1);
});

test('grace validates its window and key', () => {
  const base = { schedule: () => 1, clear: () => {}, now: () => 0, expire: () => {} };
  assert.throws(() => new DepartureGrace({ ...base, graceMs: -1 }), /RangeError/);
  assert.throws(() => new DepartureGrace({ ...base, graceMs: 5001 }), /RangeError/);
  assert.throws(() => new DepartureGrace({ schedule: () => 1, clear: () => {}, expire: () => {} }), /TypeError/);
  const rig = makeRig();
  assert.throws(() => rig.grace.arm(''), /TypeError/);
});

test('return inside the window keeps the single request; expiry charges the read half, frees the seat, and the next station dispatches on real balance', async () => {
  const rig = makeRig();
  const warm = rig.departures.attempt(ridge, { kind: 'dwell', sources: ['pointer', 'focus'] });
  assert.equal(rig.flights.length, 1);
  rig.flights[0].progress(1536);
  assert.equal(rig.meter.snapshot().active, 1);
  assert.equal(rig.meter.snapshot().reserved, 8926);

  // Final departure of both sources starts the window.
  rig.grace.arm(ridge.key);
  rig.setTime(200);
  assert.equal(rig.grace.snapshot()[0].remainingMs, 100);

  // Same station/edition returns within 300 ms: the original request survives.
  assert.equal(rig.grace.return(ridge.key), true);
  rig.timers[0].fn();
  assert.equal(rig.flights.length, 1);
  assert.equal(rig.cancelReasons.length, 0);

  // Final departure again; this time nobody returns.
  rig.grace.arm(ridge.key);
  rig.timers[1].fn();
  assert.deepEqual(rig.cancelReasons, ['departure-grace']);
  assert.equal(rig.events.some(event => event.type === 'warm-stop' && event.data.reason === 'departure-grace'), true);

  const result = await warm;
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'aborted');
  assert.equal(rig.meter.snapshot().paid, 1536);
  assert.equal(rig.meter.snapshot().active, 0);
  assert.equal(rig.meter.snapshot().reserved, 0);
  assert.equal(rig.meter.snapshot().freeLanes, 2);
  assert.equal(rig.shelf.has(ridge), false);

  // The next station gets the freed seat and dispatches against the real balance.
  const next = rig.departures.attempt(pass);
  assert.equal(rig.flights.length, 2);
  assert.equal(rig.departures.snapshot()[0]?.key, 'pass/day');
  rig.flights[1].complete();
  assert.deepEqual(await next, { allowed: true, ready: true, receipt: 'run.2' });
  assert.equal(rig.shelf.has(pass), true);
  assert.equal(rig.meter.snapshot().paid, 1536 + 4494);
});

test('BriefTransport stamps the cancel reason on the journal row when the stream is aborted', async () => {
  const journal = new TransferJournal({ run: 'grace-run', origin: 'http://127.0.0.1:1', now: () => 0 });
  const transport = new BriefTransport({
    journal,
    request: (url, options) => {
      const id = new URL(url).searchParams.get('id');
      let controller;
      const stream = new ReadableStream({
        start(inner) {
          controller = inner;
          inner.enqueue(new Uint8Array([1, 2, 3]));
        },
        cancel() {},
      });
      options.signal.addEventListener('abort', () => {
        controller?.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: {
          'x-warmroute-transfer': id,
          'x-warmroute-revision': ridge.revision,
        },
      }));
    },
  });
  const flight = transport.start(ridge, 'warm', 'hillside');
  // Let the first chunk be read and the next read hang.
  await new Promise(resolve => setTimeout(resolve, 20));
  flight.cancel(GRACE_CANCEL_REASON);
  await assert.rejects(flight.done);
  const rows = journal.snapshot();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome, 'aborted');
  assert.equal(rows[0].cancelReason, 'departure-grace');
  assert.equal(rows[0].read, 3);
});
