import { decodeBrief } from '../catalog/brief.js';

function verifyResponse(response, selection, id) {
  if (!response.ok) {
    throw new Error('Origin returned HTTP ' + response.status);
  }
  if (response.headers.get('x-warmroute-transfer') !== id) {
    throw new Error('Response receipt mismatch');
  }
  if (response.headers.get('x-warmroute-revision') !== selection.revision) {
    throw new Error('Response no longer matches this issue');
  }
  if (!response.body) {
    throw new Error('Browser did not expose response stream');
  }
}

async function readBody(response, selection, onChunk) {
  const reader = response.body.getReader();
  const parts = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      onChunk(value.byteLength);
      if (total > 1048576) {
        throw new RangeError('Brief exceeds the maximum scheduled body size');
      }
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) !== total) {
    throw new Error('Received incomplete body');
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return decodeBrief(body, selection);
}

export class BriefTransport {
  constructor({ journal, request = (url, options) => globalThis.fetch(url, options) }) {
    this.journal = journal;
    this.request = request;
  }

  start(selection, purpose, profile, progress = () => {}) {
    const { id, url } = this.journal.begin(selection, purpose, profile);
    const controller = new AbortController();
    const done = this.#receive({
      id,
      url,
      purpose,
      selection,
      signal: controller.signal,
      progress,
    });
    return {
      id,
      done,
      cancel: reason => {
        if (reason !== undefined && reason !== null && reason !== '') {
          this.journal.markCancel(id, reason);
        }
        controller.abort();
      },
    };
  }

  async #receive({ id, url, purpose, selection, signal, progress }) {
    try {
      const response = await this.request(url, {
        signal,
        cache: 'no-store',
        credentials: 'same-origin',
        priority: purpose === 'warm' ? 'low' : 'high',
      });
      this.journal.headers(id, response);
      verifyResponse(response, selection, id);
      const brief = await readBody(response, selection, size => {
        const total = this.journal.chunk(id, size);
        progress(total);
      });
      this.journal.end(id, 'complete');
      return { id, brief };
    } catch (error) {
      this.journal.end(id, signal.aborted ? 'aborted' : 'failed', error);
      throw error;
    }
  }
}
