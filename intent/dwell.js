export class DwellIntent {
  #timer = null;
  #epoch = 0;
  #current = null;
  #delay;
  #schedule;
  #clear;
  #fire;
  #note;
  #now;

  constructor({ delay, schedule, clear, now, fire, note }) {
    this.#schedule = schedule;
    this.#clear = clear;
    this.#now = now;
    this.#fire = fire;
    this.#note = note;
    this.setDelay(delay);
  }

  setDelay(ms) {
    if (!Number.isInteger(ms) || ms < 0 || ms > 5000) {
      throw new RangeError('Dwell must be between 0 and 5000 ms');
    }
    this.#delay = ms;
    if (this.#current && !this.#current.fired) {
      this.#arm();
    }
  }

  enter(selection, source) {
    if (!['pointer', 'focus'].includes(source)) {
      throw new TypeError('Unsupported intent source');
    }
    if (this.#current?.selection.key === selection.key) {
      this.#current.sources.add(source);
      return;
    }
    this.cancel('replaced');
    this.#current = {
      selection,
      sources: new Set([source]),
      since: this.#now(),
      fired: false,
    };
    this.#note('entered', this.snapshot());
    this.#arm();
  }

  #arm() {
    const epoch = ++this.#epoch;
    if (this.#timer !== null) {
      this.#clear(this.#timer);
    }
    const left = Math.max(0, this.#current.since + this.#delay - this.#now());
    this.#timer = this.#schedule(() => {
      if (this.#epoch !== epoch || !this.#current) {
        return;
      }
      this.#timer = null;
      this.#current.fired = true;
      this.#note('qualified', this.snapshot());
      this.#fire(this.#current.selection, {
        sources: [...this.#current.sources],
        heldMs: this.#now() - this.#current.since,
      });
    }, left);
  }

  leave(key, source) {
    if (this.#current?.selection.key !== key) {
      return;
    }
    this.#current.sources.delete(source);
    if (!this.#current.sources.size) {
      this.cancel('departed');
    }
  }

  cancel(reason) {
    this.#epoch++;
    if (this.#timer !== null) {
      this.#clear(this.#timer);
      this.#timer = null;
    }
    if (this.#current) {
      const previous = this.snapshot();
      this.#current = null;
      this.#note(reason, previous);
    }
  }

  snapshot() {
    if (!this.#current) {
      return null;
    }
    return {
      key: this.#current.selection.key,
      sources: [...this.#current.sources],
      since: this.#current.since,
      fired: this.#current.fired,
      dwell: this.#delay,
    };
  }
}
