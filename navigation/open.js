export class NavigationDesk {
  #serial = 0;
  #pending = null;
  #committed = null;
  #shelf;
  #transport;
  #conditions;
  #now;
  #publish;
  #paint;
  #samples;
  #emit;

  constructor({ shelf, transport, conditions, now, publish, paint, samples, emit }) {
    this.#shelf = shelf;
    this.#transport = transport;
    this.#conditions = conditions;
    this.#now = now;
    this.#publish = publish;
    this.#paint = paint;
    this.#samples = samples;
    this.#emit = emit;
  }

  async open(selection) {
    this.cancel('superseded');
    const token = ++this.#serial;
    const start = this.#now();
    const profile = this.#conditions.snapshot().profile;
    const step = {
      token,
      key: selection.key,
      start,
      profile,
      mode: 'cold',
      flight: null,
    };
    this.#pending = step;
    this.#emit('open-start', { key: selection.key, token, profile });
    try {
      const stored = this.#shelf.consume(selection);
      let brief;
      let receipt;
      if (stored) {
        brief = stored.brief;
        receipt = stored.receipt;
        step.mode = 'reuse';
      } else {
        step.flight = this.#transport.start(selection, 'open', profile);
        const fetched = await step.flight.done;
        brief = fetched.brief;
        receipt = fetched.id;
      }
      if (this.#pending !== step) {
        return { outcome: 'superseded' };
      }
      this.#publish(brief, {
        key: selection.key,
        mode: step.mode,
        receipt,
        token,
      });
      const visible = {
        token,
        key: selection.key,
        revision: brief.revision,
        bytes: brief.bytes,
        mode: step.mode,
        profile,
        receipt,
        ageMs: stored?.ageMs ?? null,
        start,
        commit: this.#now(),
      };
      this.#committed = visible;
      await this.#paint();
      if (this.#pending !== step) {
        return { outcome: 'superseded' };
      }
      const finish = this.#now();
      const sample = this.#samples.add({ ...visible, finish });
      this.#emit('open-visible', sample);
      return { outcome: 'visible', sample };
    } catch (error) {
      if (this.#pending !== step) {
        return { outcome: 'superseded' };
      }
      this.#emit('open-failed', {
        key: selection.key,
        token,
        reason: error.message,
      });
      return { outcome: 'failed', reason: error.message };
    } finally {
      if (this.#pending === step) {
        this.#pending = null;
      }
    }
  }

  cancel(reason) {
    const step = this.#pending;
    if (step) {
      this.#pending = null;
      step.flight?.cancel();
      this.#emit('open-cancel', { key: step.key, token: step.token, reason });
    }
  }

  snapshot() {
    const current = this.#pending;
    return {
      committed: this.#committed ? { ...this.#committed } : null,
      pending: current ? {
        key: current.key,
        token: current.token,
        mode: current.mode,
        start: current.start,
      } : null,
    };
  }
}
