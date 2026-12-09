export class BriefShelf {
  #entries = new Map();
  #capacity;
  #now;
  #evicted = 0;
  #expired = 0;

  constructor({ capacity, now }) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 64) {
      throw new RangeError('Invalid shelf capacity');
    }
    this.#capacity = capacity;
    this.#now = now;
  }

  #find(selection) {
    const entry = this.#entries.get(selection.key);
    if (!entry) {
      return null;
    }
    if (entry.expires <= this.#now() || entry.brief.revision !== selection.revision) {
      this.#entries.delete(selection.key);
      this.#expired++;
      return null;
    }
    return entry;
  }

  put(selection, brief, receipt) {
    if (brief.key !== selection.key || brief.revision !== selection.revision) {
      throw new Error('Cannot retain a different selection');
    }
    const at = this.#now();
    this.sweep();
    this.#entries.delete(selection.key);
    if (this.#entries.size >= this.#capacity) {
      const first = this.#entries.keys().next().value;
      this.#entries.delete(first);
      this.#evicted++;
    }
    this.#entries.set(selection.key, {
      brief,
      receipt,
      stored: at,
      expires: at + selection.ttlMs,
      uses: 0,
      lastUsed: null,
    });
  }

  has(selection) {
    return Boolean(this.#find(selection));
  }

  consume(selection) {
    const entry = this.#find(selection);
    if (!entry) {
      return null;
    }
    entry.uses++;
    entry.lastUsed = this.#now();
    return {
      brief: entry.brief,
      receipt: entry.receipt,
      ageMs: entry.lastUsed - entry.stored,
      ordinal: entry.uses,
    };
  }

  sweep() {
    const now = this.#now();
    for (const [key, entry] of this.#entries) {
      if (entry.expires <= now) {
        this.#entries.delete(key);
        this.#expired++;
      }
    }
  }

  discard(key) {
    return this.#entries.delete(key);
  }

  snapshot() {
    this.sweep();
    const entries = [];
    let bytes = 0;
    for (const [key, entry] of this.#entries) {
      bytes += entry.brief.bytes;
      entries.push({
        key,
        revision: entry.brief.revision,
        bytes: entry.brief.bytes,
        receipt: entry.receipt,
        uses: entry.uses,
        stored: entry.stored,
        expires: entry.expires,
        lastUsed: entry.lastUsed,
      });
    }
    return {
      capacity: this.#capacity,
      evicted: this.#evicted,
      expired: this.#expired,
      bytes,
      entries,
    };
  }
}
