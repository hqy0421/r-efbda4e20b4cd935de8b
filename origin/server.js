import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StaticRelease } from './assets.js';
import { loadSchedule } from './schedule.js';
import { deliver, OriginReceipts } from './receipts.js';
import { wireProfile } from '../intent/conditions.js';

const runPattern = /^[a-zA-Z0-9-]{1,64}$/;
const receiptPattern = /^[a-zA-Z0-9-]{1,64}\.[1-9][0-9]{0,11}$/;

function json(response, code, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  response.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
    'Cache-Control': 'no-store',
  });
  response.end(bytes);
}

async function routeBrief(url, response, schedule, receipts) {
  const key = url.pathname.slice('/api/brief/'.length);
  const document = schedule.documents.get(key);
  if (!document) {
    json(response, 404, { error: 'Unknown station or edition' });
    return;
  }
  const id = url.searchParams.get('id');
  const purpose = url.searchParams.get('purpose');
  if (!receiptPattern.test(id ?? '') || !['warm', 'open'].includes(purpose)) {
    json(response, 400, { error: 'Missing valid transfer identity' });
    return;
  }
  const profile = url.searchParams.get('profile');
  let wire;
  try {
    wire = wireProfile(profile);
  } catch {
    json(response, 400, { error: 'Unknown wire profile' });
    return;
  }
  const row = receipts.start({
    id,
    key,
    purpose,
    profile,
    length: document.body.length,
  });
  if (!row) {
    json(response, 409, { error: 'Transfer identity already used' });
    return;
  }
  await deliver(response, document, wire, row);
}

export async function startServer({ port = 0, folder } = {}) {
  const built = folder ?? fileURLToPath(new URL('../dist/', import.meta.url));
  const [release, schedule] = await Promise.all([
    StaticRelease.load(built),
    loadSchedule(),
  ]);
  const receipts = new OriginReceipts();
  const server = createServer((request, response) => {
    async function handle() {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        json(response, 405, { error: 'Read-only station' });
        return;
      }
      if (url.pathname === '/api/directory') {
        json(response, 200, { stations: schedule.manifest, release: release.describe() });
        return;
      }
      if (url.pathname === '/api/receipts') {
        const run = url.searchParams.get('run');
        if (!runPattern.test(run ?? '')) {
          json(response, 400, { error: 'Missing page run identifier' });
          return;
        }
        json(response, 200, { rows: receipts.list(run) });
        return;
      }
      if (url.pathname.startsWith('/api/brief/') && request.method === 'GET') {
        await routeBrief(url, response, schedule, receipts);
        return;
      }
      if (!release.serve(url.pathname, request, response)) {
        json(response, 404, { error: 'Not scheduled' });
      }
    }
    handle().catch(error => {
      if (response.headersSent) {
        response.destroy();
      } else {
        json(response, 500, { error: error.message });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4178);
  const running = await startServer({ port });
  console.log('WarmRoute ' + running.url);
}
