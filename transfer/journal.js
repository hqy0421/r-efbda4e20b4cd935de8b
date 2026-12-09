function numeric(value) {
  return Number.isFinite(value) ? value : null;
}

function resourceRecord(entry) {
  return {
    url: entry.name,
    initiator: entry.initiatorType,
    start: numeric(entry.startTime),
    duration: numeric(entry.duration),
    requestStart: numeric(entry.requestStart),
    responseStart: numeric(entry.responseStart),
    responseEnd: numeric(entry.responseEnd),
    encoded: numeric(entry.encodedBodySize),
    decoded: numeric(entry.decodedBodySize),
    transfer: numeric(entry.transferSize),
    protocol: entry.nextHopProtocol || null,
  };
}

export class TransferJournal {
  #run;
  #rows = new Map();
  #sequence = 0;
  #now;
  #clock;
  #origin;
  #limit;

  constructor({ run, origin, now, clock = performance, limit = 300 }) {
    this.#run = run;
    this.#origin = origin;
    this.#now = now;
    this.#clock = clock;
    this.#limit = limit;
  }

  begin(selection, purpose, profile) {
    for (const [key, row] of this.#rows) {
      if (this.#rows.size < this.#limit) {
        break;
      }
      if (row.end !== null) {
        this.#rows.delete(key);
      }
    }
    const id = this.#run + '.' + (++this.#sequence);
    const url = new URL('/api/brief/' + selection.key, this.#origin);
    url.searchParams.set('id', id);
    url.searchParams.set('purpose', purpose);
    url.searchParams.set('profile', profile);
    this.#rows.set(id, {
      id,
      key: selection.key,
      revision: selection.revision,
      purpose,
      profile,
      url: url.href,
      start: this.#now(),
      headersAt: null,
      firstBody: null,
      lastBody: null,
      read: 0,
      chunks: 0,
      expected: null,
      status: null,
      end: null,
      outcome: 'connecting',
      resource: null,
      error: null,
      cancelReason: null,
    });
    return { id, url: url.href };
  }

  markCancel(id, reason) {
    const row = this.#rows.get(id);
    if (row && reason !== null && reason !== undefined && reason !== '') {
      row.cancelReason = String(reason);
    }
  }

  headers(id, response) {
    const row = this.#rows.get(id);
    row.headersAt = this.#now();
    row.status = response.status;
    const length = response.headers.get('content-length');
    row.expected = length === null ? null : Number(length);
    row.outcome = 'reading';
  }

  chunk(id, size) {
    const row = this.#rows.get(id);
    const at = this.#now();
    row.firstBody ??= at;
    row.lastBody = at;
    row.chunks++;
    row.read += size;
    return row.read;
  }

  end(id, outcome, error = null) {
    const row = this.#rows.get(id);
    row.end = this.#now();
    row.outcome = outcome;
    row.error = error ? String(error.message || error) : null;
    this.collect();
  }

  accept(entries) {
    for (const entry of entries) {
      if (entry.initiatorType !== 'fetch') {
        continue;
      }
      const url = new URL(entry.name);
      if (url.origin !== this.#origin || !url.pathname.startsWith('/api/brief/')) {
        continue;
      }
      const row = this.#rows.get(url.searchParams.get('id'));
      if (row && row.url === url.href) {
        row.resource = resourceRecord(entry);
      }
    }
  }

  collect() {
    for (const row of this.#rows.values()) {
      if (!row.resource && row.end !== null) {
        this.accept(this.#clock.getEntriesByName(row.url, 'resource'));
      }
    }
  }

  watch(Observer) {
    if (!Observer || !Observer.supportedEntryTypes.includes('resource')) {
      return () => {};
    }
    const observer = new Observer(list => this.accept(list.getEntries()));
    observer.observe({ type: 'resource', buffered: true });
    return () => observer.disconnect();
  }

  snapshot() {
    this.collect();
    return Array.from(this.#rows.values(), row => ({
      ...row,
      resource: row.resource ? { ...row.resource } : null,
    }));
  }
}
