import { Directory } from '../catalog/selection.js';
import { Conditions } from '../intent/conditions.js';
import { DwellIntent } from '../intent/dwell.js';
import { DepartureGrace, GRACE_CANCEL_REASON } from '../intent/grace.js';
import { ByteMeter } from '../budget/meter.js';
import { BriefShelf } from '../budget/shelf.js';
import { Departures } from '../navigation/departures.js';
import { NavigationDesk } from '../navigation/open.js';
import { PassageSamples } from '../navigation/comparison.js';
import { PairedStudy } from '../navigation/study.js';
import { TransferJournal } from '../transfer/journal.js';
import { BriefTransport } from '../transfer/reader.js';
import { deliveryReport } from '../transfer/audit.js';
import { warmOwnership } from '../transfer/ownership.js';
import { occupancy } from '../transfer/phases.js';
import { departureBreakdown } from '../transfer/trigger-cost.js';
import { StationActivity } from './activity.js';

export class Experiment {
  #origin = [];
  #sync = null;
  #originAt = null;
  #originError = null;
  #publish;
  #change;
  #dispose = [];
  #refresh = null;
  #closed = false;

  static async load(callbacks) {
    const response = await fetch('/api/directory', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error('无法读取线路目录');
    }
    const data = await response.json();
    return new Experiment(data, callbacks);
  }

  constructor({ stations, release }, { change, paint, publish }) {
    this.directory = new Directory(stations);
    this.release = Object.freeze({ ...release });
    this.run = crypto.randomUUID();
    this.now = () => performance.now();
    this.dwellMs = 180;
    this.graceMs = 300;
    this.#change = change;
    this.#publish = publish;
    this.conditions = new Conditions();
    this.activity = new StationActivity(this.now);
    this.meter = new ByteMeter();
    this.shelf = new BriefShelf({ capacity: 5, now: this.now });
    this.passages = new PassageSamples();
    this.journal = new TransferJournal({ run: this.run, origin: location.origin, now: this.now });
    const transport = new BriefTransport({ journal: this.journal });
    this.grace = new DepartureGrace({
      graceMs: this.graceMs,
      schedule: (job, ms) => window.setTimeout(job, ms),
      clear: timer => window.clearTimeout(timer),
      now: this.now,
      expire: (key, meta) => {
        this.departures.stop(key, meta?.reason ?? GRACE_CANCEL_REASON);
      },
      note: (type, detail) => this.emit(type, detail),
    });
    this.departures = new Departures({
      meter: this.meter,
      shelf: this.shelf,
      conditions: this.conditions,
      transport,
      emit: (type, data) => {
        this.emit(type, data);
        if ((type === 'warm-stop' || type === 'warm-settled') && data?.key) {
          this.grace.clear(data.key);
        }
      },
    });
    this.desk = new NavigationDesk({
      shelf: this.shelf,
      transport,
      conditions: this.conditions,
      now: this.now,
      publish: (brief, receipt) => this.#publish(brief, receipt),
      paint,
      samples: this.passages,
      emit: this.emit,
    });
    this.study = new PairedStudy({
      desk: this.desk,
      departures: this.departures,
      shelf: this.shelf,
      conditions: this.conditions,
      now: this.now,
      onChange: () => this.refresh(),
    });
    this.dwell = new DwellIntent({
      delay: this.dwellMs,
      schedule: (job, ms) => window.setTimeout(job, ms),
      clear: timer => window.clearTimeout(timer),
      now: this.now,
      fire: (selection, intent) => this.departures.attempt(selection, { kind: 'dwell', ...intent }),
      note: (type, detail) => {
        this.emit(type, detail);
        this.#handleDwellNote(type, detail);
      },
    });
  }

  #handleDwellNote(type, detail) {
    if (!detail || typeof detail.key !== 'string') {
      return;
    }
    if (type === 'entered') {
      // Same station/edition came back (or a source was added to a live hold):
      // any departure window is cancelled and the in-flight request is reused.
      this.grace.return(detail.key);
      return;
    }
    if (type === 'departed') {
      // The last dwell source for this card left. Only a request that has
      // actually been dispatched needs the 300 ms reattachment window.
      if (detail.fired === true && this.departures.isActive(detail.key)) {
        this.grace.arm(detail.key);
      }
      return;
    }
    if (type === 'replaced') {
      // A replacement only happens while the replaced card still has a
      // registered source (a full leave already produced 'departed'), so the
      // "another dwell method is still present" rule forbids starting grace.
      // Any stale window for that key is cleared defensively.
      this.grace.clear(detail.key);
    }
  }

  attach() {
    if (this.#closed || this.#dispose.length) {
      throw new Error('Experiment already attached or closed');
    }
    this.#dispose.push(
      this.journal.watch(globalThis.PerformanceObserver),
      this.conditions.listen(state => this.emit('condition-change', state)),
      this.conditions.bind(document, window),
    );
    const clock = setInterval(() => {
      if (this.shelf.snapshot().entries.length || this.#hadEntries) {
        this.refresh();
      }
    }, 1000);
    this.#dispose.push(() => clearInterval(clock));
  }

  #hadEntries = false;

  emit = (type, data) => {
    this.activity.record(type, data);
    this.refresh();
  };

  refresh() {
    if (this.#refresh !== null || this.#closed) {
      return;
    }
    this.#refresh = requestAnimationFrame(() => {
      this.#refresh = null;
      this.#change(this.snapshot());
    });
  }

  discard(key) {
    if (this.study.busy) {
      return false;
    }
    const removed = this.shelf.discard(key);
    if (removed) {
      this.emit('shelf-discard', { key });
    }
    return removed;
  }

  stop(key) {
    return !this.study.busy && this.departures.stop(key);
  }

  async refreshOrigin() {
    if (this.#sync) {
      return this.#sync;
    }
    this.#sync = this.#readOrigin();
    try {
      return await this.#sync;
    } finally {
      this.#sync = null;
      this.refresh();
    }
  }

  async #readOrigin() {
    try {
      const response = await fetch('/api/receipts?run=' + this.run, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error('原站凭据暂不可用');
      }
      const { rows } = await response.json();
      if (!Array.isArray(rows) || rows.some(row => !row.id.startsWith(this.run + '.'))) {
        throw new Error('原站凭据与本页实验不符');
      }
      this.#origin = rows;
      this.#originAt = this.now();
      this.#originError = null;
      return rows.length;
    } catch (error) {
      this.#originError = error.message;
      throw error;
    }
  }

  snapshot() {
    const now = this.now();
    const shelf = this.shelf.snapshot();
    const meter = this.meter.snapshot();
    const requests = this.journal.snapshot();
    const origin = this.#origin.map(row => ({ ...row }));
    const passages = this.passages.snapshot();
    const activity = this.activity.snapshot();
    const ownership = warmOwnership(requests, shelf, passages, meter);
    this.#hadEntries = shelf.entries.length > 0;
    return {
      run: this.run,
      release: this.release,
      now,
      conditions: this.conditions.snapshot(),
      intent: this.dwell.snapshot(),
      grace: this.grace.snapshot(),
      activity,
      active: this.departures.snapshot(),
      shelf,
      meter,
      requests,
      origin,
      originAt: this.#originAt,
      originError: this.#originError,
      passages,
      study: this.study.snapshot(),
      navigation: this.desk.snapshot(),
      audit: deliveryReport(requests, origin),
      occupancy: occupancy(requests, now),
      ownership,
      breakdown: departureBreakdown(activity, ownership),
    };
  }

  dispose() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.grace.clearAll();
    this.dwell.cancel('page-close');
    this.desk.cancel('page-close');
    for (const row of this.departures.snapshot()) {
      this.departures.stop(row.key);
    }
    if (this.#refresh !== null) {
      cancelAnimationFrame(this.#refresh);
      this.#refresh = null;
    }
    for (const remove of this.#dispose.splice(0)) {
      remove();
    }
  }
}
