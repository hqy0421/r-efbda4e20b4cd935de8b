import test from 'node:test';
import assert from 'node:assert/strict';
import { ByteMeter } from '../budget/meter.js';
import { BriefShelf } from '../budget/shelf.js';
import { Conditions } from '../intent/conditions.js';
import { Departures } from '../navigation/departures.js';
import { NavigationDesk } from '../navigation/open.js';
import { PassageSamples } from '../navigation/comparison.js';

function fixture() {
  let time = 0;
  const now = () => ++time;
  const conditions = new Conditions();
  const meter = new ByteMeter(180, 2);
  const shelf = new BriefShelf({ capacity: 2, now });
  const flights = [];
  const events = [];
  const shown = [];
  const samples = new PassageSamples();
  const emit = (type, data) => events.push({ type, data });
  const transport = {
    start(selection, purpose, profile, progress = () => {}) {
      const pending = Promise.withResolvers();
      const id = 'run.' + (flights.length + 1);
      const flight = {
        id,
        done: pending.promise,
        purpose,
        profile,
        progress,
        cancel: () => pending.reject(new Error('closed')),
        complete: () => {
          progress(selection.bytes);
          pending.resolve({ id, brief: { ...selection } });
        },
      };
      flights.push(flight);
      return flight;
    },
  };
  const departures = new Departures({ meter, shelf, conditions, transport, emit });
  const desk = new NavigationDesk({
    shelf, transport, conditions, now, samples, emit,
    publish: (_, view) => shown.push(view),
    paint: async () => {},
  });
  return { conditions, meter, shelf, flights, events, shown, departures, desk, samples };
}

const a = { key: 'a/day', bytes: 90, revision: '1', ttlMs: 1000 };
const b = { ...a, key: 'b/day' };

test('the normal navigation path consumes a finished warm receipt without starting a foreground flight', async () => {
  const f = fixture();
  const warm = f.departures.attempt(a);
  f.flights[0].complete();
  assert.equal((await warm).ready, true);
  const open = await f.desk.open(a);
  assert.equal(open.sample.receipt, f.flights[0].id);
  assert.equal(open.sample.mode, 'reuse');
  assert.equal(f.flights.length, 1);
  assert.equal(f.meter.snapshot().available, 90);
});

test('partially read abort is charged, and the original profile remains with the flight', async () => {
  const f = fixture();
  f.conditions.setProfile('hillside');
  const warm = f.departures.attempt(a);
  f.flights[0].progress(61);
  f.conditions.setProfile('local');
  f.conditions.background(true);
  assert.equal((await f.departures.attempt(b)).reason, 'background');
  assert.equal(f.departures.snapshot()[0].profile, 'hillside');
  f.departures.stop(a.key);
  assert.equal((await warm).ready, false);
  assert.equal(f.meter.snapshot().paid, 61);
  assert.equal(f.meter.snapshot().active, 0);
  assert.equal(f.shelf.has(a), false);
});

test('older open cannot present or contribute after replacement', async () => {
  const f = fixture();
  const previous = f.desk.open(a);
  const latest = f.desk.open(b);
  f.flights[1].complete();
  assert.equal((await latest).outcome, 'visible');
  assert.equal((await previous).outcome, 'superseded');
  assert.deepEqual(f.shown.map(entry => entry.key), [b.key]);
  assert.equal(f.samples.snapshot().rows.length, 1);
});
