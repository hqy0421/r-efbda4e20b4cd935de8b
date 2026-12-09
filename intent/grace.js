export const DEPARTURE_GRACE_MS = 300;
export const GRACE_CANCEL_REASON = 'departure-grace';

function positiveKey(key) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new TypeError('Grace window needs a station/edition key');
  }
  return key;
}

/**
 * Short reattachment window after the last dwell source (pointer or focus)
 * leaves a station card while its warm prefetch is still in flight.
 *
 * The network request itself is never paused or replaced: the seat stays
 * occupied for the whole window. Re-entering the same station/edition before
 * the deadline cancels the window and the original request keeps running.
 * When the deadline passes without a return, `expire` asks the departure
 * desk to end the unread part with {@link GRACE_CANCEL_REASON}.
 */
export class DepartureGrace {
  #graceMs;
  #schedule;
  #clear;
  #now;
  #expire;
  #note;
  #timers = new Map();
  #armedAt = new Map();
  #generations = new Map();

  constructor({
    graceMs = DEPARTURE_GRACE_MS,
    schedule,
    clear,
    now,
    expire,
    note = () => {},
  }) {
    if (!Number.isInteger(graceMs) || graceMs < 0 || graceMs > 5000) {
      throw new RangeError('Departure grace must be between 0 and 5000 ms');
    }
    if (typeof schedule !== 'function' || typeof clear !== 'function') {
      throw new TypeError('Grace scheduler and clearer are required');
    }
    if (typeof now !== 'function') {
      throw new TypeError('Grace clock is required');
    }
    if (typeof expire !== 'function') {
      throw new TypeError('Grace expire handler is required');
    }
    this.#graceMs = graceMs;
    this.#schedule = schedule;
    this.#clear = clear;
    this.#now = now;
    this.#expire = expire;
    this.#note = note;
  }

  get graceMs() {
    return this.#graceMs;
  }

  /** Start the window for a key. Returns false when one is already pending. */
  arm(key) {
    positiveKey(key);
    if (this.#timers.has(key)) {
      return false;
    }
    const generation = (this.#generations.get(key) ?? 0) + 1;
    this.#generations.set(key, generation);
    const armedAt = this.#now();
    const timer = this.#schedule(() => {
      const entry = this.#timers.get(key);
      if (!entry || entry.generation !== generation) {
        return;
      }
      this.#timers.delete(key);
      this.#armedAt.delete(key);
      this.#note('grace-expired', {
        key,
        graceMs: this.#graceMs,
        reason: GRACE_CANCEL_REASON,
      });
      this.#expire(key, { reason: GRACE_CANCEL_REASON, graceMs: this.#graceMs });
    }, this.#graceMs);
    this.#timers.set(key, { timer, generation });
    this.#armedAt.set(key, armedAt);
    this.#note('grace-armed', { key, graceMs: this.#graceMs });
    return true;
  }

  /**
   * Same station/edition came back inside the window. Disarm the deadline so
   * the existing request is left alone. Returns whether a window was open.
   */
  return(key) {
    positiveKey(key);
    const entry = this.#timers.get(key);
    if (!entry) {
      return false;
    }
    this.#clear(entry.timer);
    this.#timers.delete(key);
    const armedAt = this.#armedAt.get(key);
    this.#armedAt.delete(key);
    this.#note('grace-return', {
      key,
      graceMs: this.#graceMs,
      heldMs: Math.max(0, this.#now() - (armedAt ?? this.#now())),
    });
    return true;
  }

  /** Disarm a window without recording a return (flight settled, manual stop…). */
  clear(key) {
    positiveKey(key);
    const entry = this.#timers.get(key);
    if (!entry) {
      return false;
    }
    this.#clear(entry.timer);
    this.#timers.delete(key);
    this.#armedAt.delete(key);
    return true;
  }

  clearAll() {
    for (const key of [...this.#timers.keys()]) {
      this.clear(key);
    }
  }

  has(key) {
    return this.#timers.has(key);
  }

  snapshot() {
    const now = this.#now();
    return [...this.#timers.entries()].map(([key, entry]) => {
      const armedAt = this.#armedAt.get(key) ?? now;
      const deadline = armedAt + this.#graceMs;
      return {
        key,
        armedAt,
        deadline,
        remainingMs: Math.max(0, deadline - now),
        graceMs: this.#graceMs,
        timer: entry.timer,
      };
    }).map(({ timer, ...row }) => row);
  }
}
