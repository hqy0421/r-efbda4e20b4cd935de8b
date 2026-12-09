export class Departures {
  #active = new Map();
  #meter;
  #shelf;
  #conditions;
  #transport;
  #emit;

  constructor({ meter, shelf, conditions, transport, emit }) {
    this.#meter = meter;
    this.#shelf = shelf;
    this.#conditions = conditions;
    this.#transport = transport;
    this.#emit = emit;
  }

  inspect(selection) {
    const conditions = this.#conditions.snapshot();
    const base = { profile: conditions.profile, key: selection.key };
    if (!conditions.allowsWarm) {
      return { ...base, allowed: false, reason: conditions.reason };
    }
    if (this.#shelf.has(selection)) {
      return { ...base, allowed: false, reason: 'retained' };
    }
    if (this.#active.has(selection.key)) {
      return { ...base, allowed: false, reason: 'in-flight' };
    }
    return { ...base, ...this.#meter.quote(selection.bytes) };
  }

  async attempt(selection, trigger = { kind: 'manual' }) {
    const decision = this.inspect(selection);
    if (!decision.allowed) {
      this.#emit('warm-skipped', { ...decision, trigger });
      return decision;
    }
    const reservation = this.#meter.reserve(selection.key, selection.bytes);
    if (!reservation.allowed) {
      this.#emit('warm-skipped', { ...decision, ...reservation, trigger });
      return reservation;
    }
    let flight;
    try {
      flight = this.#transport.start(selection, 'warm', decision.profile, bytes => {
        this.#meter.progress(reservation.ticket, bytes);
        this.#emit('warm-progress', {
          key: selection.key,
          bytes,
          ticket: reservation.ticket,
        });
      });
      this.#active.set(selection.key, {
        flight,
        ticket: reservation.ticket,
        profile: decision.profile,
        estimate: selection.bytes,
      });
      this.#emit('warm-start', {
        key: selection.key,
        receipt: flight.id,
        profile: decision.profile,
        trigger,
      });
      const { brief, id } = await flight.done;
      this.#shelf.put(selection, brief, id);
      this.#emit('warm-ready', {
        key: selection.key,
        receipt: id,
        bytes: brief.bytes,
      });
      return { allowed: true, ready: true, receipt: id };
    } catch (error) {
      this.#emit('warm-lost', {
        key: selection.key,
        receipt: flight?.id,
        reason: error.message,
      });
      return { allowed: true, ready: false, reason: error.message };
    } finally {
      this.#active.delete(selection.key);
      const settlement = this.#meter.finish(reservation.ticket);
      this.#emit('warm-settled', settlement);
    }
  }

  isActive(key) {
    return this.#active.has(key);
  }

  stop(key, reason = null) {
    const row = this.#active.get(key);
    if (!row) {
      return false;
    }
    row.flight.cancel(reason ?? undefined);
    this.#emit('warm-stop', { key, receipt: row.flight.id, reason: reason ?? null });
    return true;
  }

  snapshot() {
    return Array.from(this.#active, ([key, row]) => ({
      key,
      ticket: row.ticket,
      profile: row.profile,
      receipt: row.flight.id,
      estimate: row.estimate,
    }));
  }
}
