import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../origin/server.js';

test('built release serves manifest, document stream, and an independent origin receipt', async () => {
  const server = await startServer();
  try {
    const shell = await fetch(server.url);
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /\/station\/main\.js/);
    const asset = await fetch(server.url + '/station/main.js', { method: 'HEAD' });
    assert.equal(asset.status, 200);
    assert(asset.headers.get('etag'));
    const conditional = await fetch(server.url + '/station/main.js', {
      headers: { 'if-none-match': asset.headers.get('etag') },
    });
    assert.equal(conditional.status, 304);
    const directory = await fetch(server.url + '/api/directory').then(res => res.json());
    const sample = directory.stations[0];
    const url = server.url + '/api/brief/' + sample.id + '/day?id=origin-test.1&purpose=warm&profile=local';
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-warmroute-transfer'), 'origin-test.1');
    const body = await response.arrayBuffer();
    assert.equal(body.byteLength, sample.editions.day.bytes);
    const receipts = await fetch(server.url + '/api/receipts?run=origin-test').then(res => res.json());
    assert.equal(receipts.rows.length, 1);
    assert.equal(receipts.rows[0].outcome, 'finished');
    assert.equal(receipts.rows[0].written, body.byteLength);
    assert.equal(receipts.rows[0].profile, 'local');
    assert.equal((await fetch(url)).status, 409);
  } finally {
    await server.close();
  }
});
