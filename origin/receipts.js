import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

export class OriginReceipts {
  #rows = new Map();
  #limit;

  constructor(limit = 1000) {
    this.#limit = limit;
  }

  start({ id, key, purpose, profile, length }) {
    if (this.#rows.has(id)) {
      return null;
    }
    for (const [key, row] of this.#rows) {
      if (this.#rows.size < this.#limit) {
        break;
      }
      if (row.end !== null) {
        this.#rows.delete(key);
      }
    }
    const row = {
      id,
      key,
      purpose,
      profile,
      length,
      start: performance.now(),
      firstWrite: null,
      end: null,
      written: 0,
      writes: 0,
      outcome: 'pending',
    };
    this.#rows.set(id, row);
    return row;
  }

  list(run) {
    const prefix = run + '.';
    return Array.from(this.#rows.values())
      .filter(row => row.id.startsWith(prefix))
      .map(row => ({
        ...row,
        elapsed: row.end === null ? null : row.end - row.start,
      }));
  }
}

export async function deliver(response, document, wire, row) {
  const controller = new AbortController();
  const signal = controller.signal;
  const finish = outcome => {
    if (row.end === null) {
      row.end = performance.now();
      row.outcome = outcome;
    }
  };
  const closed = () => {
    if (!response.writableFinished) {
      finish('closed');
      controller.abort();
    }
  };
  response.once('close', closed);
  response.once('finish', () => finish('finished'));
  try {
    await wait(wire.latency, undefined, { signal });
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': document.body.length,
      'X-WarmRoute-Transfer': row.id,
      'X-WarmRoute-Revision': document.revision,
      'Server-Timing': 'dispatch;dur=' + (performance.now() - row.start).toFixed(2),
    });
    let offset = 0;
    while (offset < document.body.length) {
      const end = Math.min(offset + wire.chunk, document.body.length);
      const part = document.body.subarray(offset, end);
      const available = response.write(part);
      row.firstWrite ??= performance.now();
      row.written += part.length;
      row.writes++;
      row.outcome = 'sending';
      offset = end;
      if (!available) {
        await once(response, 'drain', { signal });
      }
      if (offset < document.body.length) {
        await wait(wire.interval, undefined, { signal });
      }
    }
    response.end();
  } catch (error) {
    if (!signal.aborted) {
      finish('failed');
      response.destroy(error);
    }
  }
}
