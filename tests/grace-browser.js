import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { startServer } from '../origin/server.js';
import { chromium, saveEvidence, until } from './chromium.js';

// End-to-end acceptance for the Songling (ridge/day) departure-grace policy:
//  1. pointer + keyboard focus both leave while the slow prefetch is reading;
//     the network request keeps running and still holds a prefetch seat;
//  2. pointer alone leaving (focus remains) must NOT start the 300 ms grace;
//  3. same station/edition returning inside 300 ms continues the SAME request;
//  4. after 300 ms with no return the unread part is cancelled with a reason,
//     the read bytes are charged and the seat frees for the next station, which
//     dispatches against the real balance;
//  5. the cancelled half body never enters the retained library; reopening
//     Songling produces a fresh complete brief, while cost + cancel reason +
//     the origin-side close remain in the downloadable evidence capture.

const running = await startServer();
let chrome;
try {
  chrome = await chromium();
  const { call, evaluate } = chrome;
  await call('Page.enable');
  await call('Network.enable');
  await call('Runtime.enable');
  await call('Page.navigate', { url: running.url });
  await until(async () => (await evaluate("document.body?.dataset.ready")) === 'yes', 'station ready');

  const snapshot = () => evaluate("import('/station/main.js').then(m => m.ready).then(x => x.capture())");
  const use = async (selector, value) => evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (e.type === 'checkbox') e.checked = ${JSON.stringify(value)};
    else e.value = ${JSON.stringify(value)};
    e.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const click = async selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const move = async (x, y) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const cardBox = station => evaluate(`(() => {
    const box = document.querySelector('[data-station="${station}"]').getBoundingClientRect();
    return { x: box.left + 16, y: box.top + box.height / 2 };
  })()`);
  const hover = async station => {
    const { x, y } = await cardBox(station);
    await move(x, y);
  };
  const focusStation = station => evaluate(`document.querySelector('[data-station="${station}"]').focus()`);
  const blurActive = () => evaluate(`document.activeElement && document.activeElement.blur()`);
  const read = async (predicate, label, timeout = 10000) => until(async () => {
    const state = await snapshot();
    return predicate(state) ? state : false;
  }, label, timeout).catch(async error => {
    const state = await snapshot();
    console.error(JSON.stringify({
      label,
      settings: state.settings,
      grace: state.settings?.grace,
      requests: state.evidence?.browser,
      events: state.evidence?.events?.rows?.map(row => ({ type: row.type, detail: row.detail })),
      exceptions: chrome.events.filter(e => e.method === 'Runtime.exceptionThrown'),
    }));
    throw error;
  });
  const ridgeSelector = '[data-station="ridge"]';
  const graceRows = state => state.settings?.grace ?? [];
  const ridgeWarms = state => state.evidence.browser
    .filter(row => row.key === 'ridge/day' && row.purpose === 'warm');
  const eventTypes = (state, type) => state.evidence.events.rows.filter(row => row.type === type);

  // Fast dwell qualification, single prefetch lane so seat release is sharp,
  // and the slow hillside wire so the body is visibly mid-stream on departure.
  await use('#dwell', 60);
  await use('#lanes', 1);
  await use('#profile', 'hillside');
  await use('#background', false);

  // ---------------- Episode A: return inside 300 ms reuses the request -------
  await focusStation('ridge');
  await hover('ridge');
  const midA = await read(
    state => ridgeWarms(state).some(row => row.read > 0 && row.end === null),
    'Songling warm A reaches the body',
  );
  const aId = ridgeWarms(midA)[0].id;
  assert.equal(midA.results.meter.active, 1, 'A occupies the sole prefetch seat');

  // Pointer leaves first; keyboard focus is still on the card.
  await move(2, 2);
  await wait(80);
  const afterPointerLeave = await snapshot();
  assert.equal(graceRows(afterPointerLeave).some(row => row.key === 'ridge/day'), false,
    'grace must not start while focus dwell remains');
  assert.equal(eventTypes(afterPointerLeave, 'grace-armed').some(row => row.detail.key === 'ridge/day'), false,
    'no grace-armed event while another source is active');
  assert.equal(ridgeWarms(afterPointerLeave).find(row => row.id === aId)?.end, null,
    'the existing network request keeps reading after pointer leave');

  // Final departure: keyboard focus leaves too -> the 300 ms window starts.
  await blurActive();
  await read(state => graceRows(state).some(row => row.key === 'ridge/day'), 'grace A armed');

  // Return well inside 300 ms with pointer and keyboard.
  await hover('ridge');
  await focusStation('ridge');
  await read(state => eventTypes(state, 'grace-return').some(row => row.detail.key === 'ridge/day'),
    'grace A records a same-key return');

  const doneA = await read(
    state => ridgeWarms(state).some(row => row.id === aId && row.outcome === 'complete'),
    'the original Songling request A completes',
    15000,
  );
  const rowA = ridgeWarms(doneA).find(row => row.id === aId);
  assert.equal(rowA.outcome, 'complete');
  assert.equal(rowA.cancelReason, null);
  assert.deepEqual(ridgeWarms(doneA).map(row => row.id), [aId],
    'returning within grace must continue the same request, not start another');
  assert.ok(doneA.results.shelf.entries.some(entry => entry.key === 'ridge/day' && entry.receipt === aId),
    'the continued request finishes and is retained');
  assert.equal(graceRows(doneA).some(row => row.key === 'ridge/day'), false);

  // Remove the completed Songling copy so episode B starts from a cold shelf.
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('#inventory table tbody tr'))
      .find(tr => tr.textContent.includes('ridge/day'));
    const button = row && Array.from(row.querySelectorAll('button')).find(b => b.textContent === '移出');
    if (!button) throw new Error('ridge shelf discard button missing');
    button.click();
  })()`);
  await read(state => !state.results.shelf.entries.some(entry => entry.key === 'ridge/day'),
    'Songling completed copy removed from retained library');
  // Reset dwell bookkeeping: move pointer away and drop the discard button focus.
  await move(2, 2);
  await blurActive();
  await wait(60);

  // ---------------- Episode B: grace expires -> cancel the half body --------
  await focusStation('ridge');
  await hover('ridge');
  const midB = await read(
    state => ridgeWarms(state).some(row => row.id !== aId && row.read > 0 && row.end === null),
    'Songling warm B reaches the body',
  );
  const bId = ridgeWarms(midB).find(row => row.id !== aId).id;
  const bExpected = ridgeWarms(midB).find(row => row.id === bId).expected;
  assert.ok(bExpected > 0);

  // Same source-order check for B: pointer out while focus stays.
  await move(2, 2);
  await wait(80);
  const beforeFinalLeave = await snapshot();
  assert.equal(graceRows(beforeFinalLeave).some(row => row.key === 'ridge/day'), false,
    'B: grace waits for the focus source too');
  await blurActive();
  await read(state => graceRows(state).some(row => row.key === 'ridge/day'), 'grace B armed');

  // The armed window is visible at the desk: the occupied seat row keeps its
  // place in 在途预取 with a live countdown, and the card explains the window.
  // (Use `until` directly: the `read` helper only polls snapshot state with a
  // synchronous predicate and does not await an async DOM probe.)
  const graceDom = await until(async () => {
    const dom = await evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('#inventory table tbody tr'));
      const activeRow = rows.find(tr =>
        tr.querySelector('td')?.textContent === 'ridge/day' && tr.querySelectorAll('td').length === 5);
      const graceCell = activeRow ? activeRow.querySelectorAll('td')[3]?.textContent ?? null : null;
      const cardState = document.querySelector('[data-station="ridge"] .state')?.textContent ?? '';
      return { graceCell, cardState };
    })()`);
    return /^\d+(\.\d)? ms$/.test(dom.graceCell ?? '')
      && /^离开宽限 \d+ ms 内返回续用$/.test(dom.cardState) ? dom : false;
  }, 'grace countdown visible for the occupied Songling seat');
  assert.ok(Number.parseFloat(graceDom.graceCell) > 0 && Number.parseFloat(graceDom.graceCell) <= 300,
    'inventory grace cell reports the 300 ms countdown');

  // Nobody returns: the 300 ms deadline ends the unread part.
  const abortedB = await read(
    state => state.evidence.browser.some(row => row.id === bId && row.outcome === 'aborted'),
    'grace expiry aborts Songling B',
    8000,
  );
  const abortedRow = abortedB.evidence.browser.find(row => row.id === bId);
  assert.equal(abortedRow.cancelReason, 'departure-grace', 'journal keeps the cancellation reason');
  assert.ok(abortedRow.read > 0 && abortedRow.read < abortedRow.expected,
    'only the read half was charged, not the full body');
  assert.ok(eventTypes(abortedB, 'grace-expired').some(row => row.detail.key === 'ridge/day'),
    'grace-expired event recorded');
  assert.ok(abortedB.evidence.events.rows.some(row =>
    row.type === 'warm-stop' && row.detail.reason === 'departure-grace' && row.detail.receipt === bId),
    'warm-stop carries the grace reason and receipt');

  await wait(250); // let the abort settlement (meter finish / seat release) land
  const settledB = await snapshot();
  assert.equal(settledB.results.meter.active, 0, 'the cancelled flight no longer holds a seat');
  assert.equal(settledB.results.meter.reserved, 0);
  assert.equal(settledB.results.meter.freeLanes, 1, 'the single prefetch lane is free again');
  assert.equal(settledB.results.shelf.entries.some(entry => entry.key === 'ridge/day'), false,
    'the cancelled half body is never retained as a brief');
  const ownershipB = settledB.results.ownership.rows.find(row => row.id === bId);
  assert.equal(ownershipB.state, 'abandoned');
  assert.equal(ownershipB.paid, abortedRow.read, 'evidence ownership records the actual read cost');
  assert.equal(settledB.results.meter.paid, rowA.read + abortedRow.read,
    'meter charged the completed A body plus the read half of B');

  // ---------------- Next station departs on the freed seat / real balance ----
  await hover('pass');
  const passStart = await read(
    state => state.evidence.browser.some(row => row.key === 'pass/day' && row.purpose === 'warm' && row.end === null),
    'next station Dongguan (pass) departs after seat release',
  );
  const passRow = passStart.evidence.browser.find(row => row.key === 'pass/day' && row.purpose === 'warm');
  assert.notEqual(passRow.id, bId);
  assert.equal(passStart.results.meter.active, 1, 'pass now occupies the freed lane');
  const passDone = await read(
    state => state.evidence.browser.some(row => row.id === passRow.id && row.outcome === 'complete'),
    'pass warm completes',
    15000,
  );
  const passFinished = passDone.evidence.browser.find(row => row.id === passRow.id);
  assert.equal(passFinished.read, passFinished.expected);
  const afterPass = await snapshot();
  assert.equal(afterPass.results.meter.paid, rowA.read + abortedRow.read + passFinished.read,
    'the next station is billed from the real reconciled balance');
  assert.ok(afterPass.results.shelf.entries.some(entry => entry.key === 'pass/day'));

  // ---------------- Evidence download: sync the independent origin receipts --
  await click('#sync');
  await read(
    state => state.evidence.origin.some(row => row.id === bId && row.outcome === 'closed'),
    'origin records the cancelled Songling transfer as connection closed',
    8000,
  );
  const synced = await snapshot();
  const originB = synced.evidence.origin.find(row => row.id === bId);
  assert.equal(originB.key, 'ridge/day');
  assert.ok(originB.written >= 0 && originB.writes > 0, 'origin evidence keeps write counts');
  const auditB = synced.evidence.audit.rows.find(row => row.id === bId);
  assert.equal(auditB.verdict, 'cancelled');
  assert.ok(auditB.hints.join(' ').includes('300 ms'));

  // ---------------- Reopen Songling from the desk: no half brief -------------
  // Raise the dwell threshold so the card focus from the click cannot start a
  // competing warm request during this foreground open.
  await use('#dwell', 5000);
  await click(ridgeSelector);
  const reopen = await read(
    state => state.results.passages.rows.some(p => p.key === 'ridge/day' && p.mode === 'cold' && p.receipt !== bId),
    'Songling reopens as a fresh complete cold brief',
    15000,
  );
  const ridgePassage = reopen.results.passages.rows
    .filter(p => p.key === 'ridge/day')
    .at(-1);
  assert.equal(ridgePassage.mode, 'cold');
  assert.notEqual(ridgePassage.receipt, aId);
  assert.notEqual(ridgePassage.receipt, bId);
  const openRow = reopen.evidence.browser.find(row => row.id === ridgePassage.receipt);
  assert.equal(openRow.purpose, 'open');
  assert.equal(openRow.outcome, 'complete');
  assert.equal(openRow.read, 8926, 'the reopened brief is the full 54-call document');

  const briefDom = await evaluate(`(() => {
    const el = document.querySelector('#brief');
    const stopCount = el.querySelectorAll('.metrics dd')[4]?.textContent ?? null;
    return { key: el.dataset.key, mode: el.dataset.mode, receipt: el.dataset.receipt, stopCount };
  })()`);
  assert.deepEqual(briefDom, { key: 'ridge/day', mode: 'cold', receipt: ridgePassage.receipt, stopCount: '54' });
  assert.notEqual(briefDom.receipt, bId, 'the cancelled half receipt is never presented as the brief');

  assert.deepEqual(chrome.events.filter(event => event.method === 'Runtime.exceptionThrown'), [],
    'no page runtime exceptions');

  // ---------------- CDP network cross-check for request identity/cancel ----
  // NOTE: in this headless Chromium (156) a fetch body consumed through
  // response.body.getReader() is reported by CDP as Network.loadingFailed with
  // net::ERR_ABORTED/canceled *after* every byte has been delivered and the
  // reader saw `done` (verified with /tmp/cdp-probe2.mjs: the identical
  // reader loop, with no AbortController and no abort, produces the same
  // terminal event; response.arrayBuffer() instead yields loadingFinished).
  // The terminal event is therefore not a trustworthy completion signal for
  // the app's streaming reader architecture; the wire-level facts that matter
  // are request-id correlation and the sum of Network.dataReceived bytes,
  // which must match the journal's actually-read bytes.
  const cdp = new Map();
  for (const { method, params } of chrome.events) {
    if (method === 'Network.requestWillBeSent') {
      const url = new URL(params.request.url);
      if (url.origin === running.url && url.pathname.startsWith('/api/brief/')) {
        cdp.set(params.requestId, {
          id: url.searchParams.get('id'),
          purpose: url.searchParams.get('purpose'),
          start: params.timestamp,
          dataBytes: 0,
          dataChunks: 0,
        });
      }
      continue;
    }
    const row = cdp.get(params.requestId);
    if (!row) continue;
    if (method === 'Network.dataReceived') {
      row.dataBytes += params.dataLength ?? 0;
      row.dataChunks += 1;
    } else if (method === 'Network.loadingFinished') {
      row.end = params.timestamp;
      row.finished = true;
    } else if (method === 'Network.loadingFailed') {
      row.cancelled = params.canceled;
      row.error = params.errorText;
      row.end = params.timestamp;
    }
  }
  const final = await snapshot();
  await saveEvidence({
    assertions: [
      'dual-sources-leave-keeps-request-reading',
      'remaining-focus-source-defers-grace',
      'return-within-300ms-continues-same-request',
      'grace-countdown-visible-on-occupied-seat',
      'grace-expiry-cancels-half-body-with-reason',
      'read-cost-charged-and-seat-released',
      'next-station-dispatches-on-real-balance',
      'cancelled-half-not-retained-or-presented',
      'cost-cancel-reason-origin-close-in-evidence',
    ],
    browser: chrome.version.Browser,
    os: process.platform,
    network: [...cdp.values()],
    capture: final,
  });
  const clientIds = new Set(final.evidence.browser.map(row => row.id));
  const cdpIds = new Set([...cdp.values()].map(row => row.id));
  assert.deepEqual(cdpIds, clientIds, 'every journaled transfer maps to one CDP request');
  const cdpById = new Map([...cdp.values()].map(row => [row.id, row]));

  // B was cut by the grace deadline mid-stream: CDP must show exactly the
  // read half and a canceled terminal. (The reader-stream CDP quirk makes the
  // terminal event look identical for fully-read requests, so byte coverage
  // — not loadingFinished — is the trustworthy wire signal.)
  const cdpB = cdpById.get(bId);
  assert.equal(cdpB?.purpose, 'warm');
  assert.equal(cdpB.dataBytes, abortedRow.read,
    'CDP byte count for the grace-cancelled B equals the journal read half');
  assert.ok(cdpB.dataBytes < bExpected, 'B never delivered the full body on the wire');
  assert.equal(cdpB.cancelled, true, 'CDP marks the grace-cancelled request as canceled');

  // A returned inside the window and was never re-dispatched: its ORIGINAL id
  // carries the complete paced body on the wire (same request, not a retry).
  const cdpA = cdpById.get(aId);
  assert.equal(cdpA?.purpose, 'warm');
  assert.equal(cdpA.dataBytes, rowA.expected,
    'the reused A request delivered the complete body on the wire under its original id');
  assert.equal(cdpA.dataBytes, rowA.read);
  assert.ok(cdpA.dataChunks >= 10, 'A streamed the paced hillside chunks rather than a fresh request');

  // The next station and the later cold reopen each delivered their full body.
  const cdpPass = cdpById.get(passRow.id);
  assert.equal(cdpPass?.dataBytes, passFinished.expected,
    'the next-station pass request delivered its full body after the seat freed');
  const cdpOpen = cdpById.get(ridgePassage.receipt);
  assert.equal(cdpOpen?.dataBytes, openRow.expected,
    'the reopened Songling cold request delivered the full fresh brief');

  const ridgeWarmIds = final.evidence.browser
    .filter(row => row.key === 'ridge/day' && row.purpose === 'warm')
    .map(row => row.id)
    .sort();
  assert.deepEqual(ridgeWarmIds, [aId, bId].sort(),
    'Songling had exactly two warm requests: the reused A and cancelled B');
  for (const id of ridgeWarmIds) {
    assert.ok(cdpById.has(id), 'CDP correlation exists for warm request ' + id);
  }
  console.log(JSON.stringify({
    browser: chrome.version.Browser,
    aId, bId, passId: passRow.id, openId: ridgePassage.receipt,
    aRead: rowA.read, bRead: abortedRow.read, passRead: passFinished.read, openRead: openRow.read,
    cdpBytes: { a: cdpA.dataBytes, b: cdpB.dataBytes, pass: cdpPass.dataBytes, open: cdpOpen.dataBytes },
    cdpChunks: { a: cdpA.dataChunks, b: cdpB.dataChunks, pass: cdpPass.dataChunks, open: cdpOpen.dataChunks },
    cdpTerminal: { a: cdpA.error || 'loadingFinished', b: cdpB.error || 'loadingFinished', pass: cdpPass.error || 'loadingFinished', open: cdpOpen.error || 'loadingFinished' },
    meterPaid: final.results.meter.paid,
    originBOutcome: originB.outcome,
    requests: final.evidence.browser.length,
  }));
} finally {
  await chrome?.close();
  await running.close();
}
