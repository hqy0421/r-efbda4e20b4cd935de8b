function limitValue(value, name, max) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError('Out of range: ' + name);
  }
  return value;
}

export class ByteMeter {
  #limit;
  #lanes;
  #open = new Map();
  #paid = 0;
  #totals = new Map();
  #next = 0;

  constructor(limit = 32768, lanes = 2) {
    this.configure(limit, lanes);
  }

  configure(limit, lanes) {
    const bytes = limitValue(limit, 'page allowance', 16777216);
    const count = limitValue(lanes, 'parallel departures', 12);
    this.#limit = bytes;
    this.#lanes = count;
  }

  snapshot() {
    let reserved = 0;
    for (const row of this.#open.values()) {
      reserved += Math.max(row.estimate, row.read);
    }
    const balance = this.#limit - reserved - this.#paid;
    return {
      limit: this.#limit,
      lanes: this.#lanes,
      paid: this.#paid,
      reserved,
      available: Math.max(0, balance),
      overage: Math.max(0, -balance),
      freeLanes: Math.max(0, this.#lanes - this.#open.size),
      active: this.#open.size,
      byKey: Object.fromEntries(this.#totals),
    };
  }

  quote(estimate) {
    limitValue(estimate, 'estimate', 1048576);
    const state = this.snapshot();
    if (!state.freeLanes) {
      return { allowed: false, reason: 'lanes' };
    }
    if (estimate > state.available) {
      return { allowed: false, reason: 'allowance' };
    }
    return { allowed: true, reason: null };
  }

  reserve(key, estimate) {
    const decision = this.quote(estimate);
    if (!decision.allowed) {
      return decision;
    }
    const ticket = ++this.#next;
    this.#open.set(ticket, {
      key,
      estimate,
      read: 0,
    });
    return { ...decision, ticket };
  }

  progress(ticket, cumulative) {
    const row = this.#open.get(ticket);
    if (!row) {
      return false;
    }
    limitValue(cumulative, 'body bytes', 16777216);
    if (cumulative < row.read) {
      throw new RangeError('Body byte count moved backwards');
    }
    row.read = cumulative;
    return true;
  }

  finish(ticket) {
    const row = this.#open.get(ticket);
    if (!row) {
      return null;
    }
    this.#open.delete(ticket);
    this.#paid += row.read;
    const prior = this.#totals.get(row.key) ?? 0;
    this.#totals.set(row.key, prior + row.read);
    return {
      key: row.key,
      paid: row.read,
      released: Math.max(0, row.estimate - row.read),
    };
  }
}
