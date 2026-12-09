import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { startServer } from '../origin/server.js';
import { chromium, saveEvidence, until } from './chromium.js';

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
  const info = await snapshot();
  assert.match(info.browser.agent, /Chrome\//);
  assert.equal(info.settings.conditions.hidden, false);

  const use = async (selector, value) => evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (e.type === 'checkbox') e.checked = ${JSON.stringify(value)};
    else e.value = ${JSON.stringify(value)};
    e.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const control = async selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const move = async (x, y) => call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const hover = async station => {
    const { x, y } = await evaluate(`(() => {
      const box = document.querySelector('[data-station="${station}"]').getBoundingClientRect();
      return { x: box.left + 16, y: box.top + box.height / 2 };
    })()`);
    await move(x, y);
  };
  const selector = station => '[data-station="' + station + '"]';
  const read = async (predicate, label) => until(async () => {
    const state = await snapshot();
    return predicate(state) ? state : false;
  }, label).catch(async error => {
    const state = await snapshot();
    console.error(JSON.stringify({ label, settings: state.settings, requests: state.evidence.browser, events: state.evidence.events, errors: chrome.events.filter(e => e.method === 'Runtime.exceptionThrown') }));
    throw error;
  });
  const requests = state => state.evidence.browser;

  await use('#dwell', 800);
  await hover('ridge');
  await read(s => s.settings.intent?.key === 'ridge/day', 'trusted pointer enters ridge');
  await hover('quay');
  await move(2, 2);
  await wait(840);
  assert.equal(requests(await snapshot()).length, 0);
  await use('#dwell', 300);
  await use('#background', true);
  await hover('lock');
  await read(s => s.evidence.events.rows.some(row => {
    return row.type === 'warm-skipped' && row.detail.reason === 'background' && row.detail.key === 'lock/day';
  }), 'simulated background blocks lock');
  assert.equal(requests(await snapshot()).length, 0);
  await move(2, 2);
  await use('#background', false);

  await control(selector('quay'));
  const cold = await read(s => s.results.passages.rows.some(row => row.key === 'quay/day'), 'quay cold open');
  assert.equal(cold.results.passages.rows.at(-1).mode, 'cold');
  await hover('quay');
  const warm = await read(s => s.results.shelf.entries.some(row => row.key === 'quay/day'), 'quay warm body');
  await move(2, 2);
  const warmRow = requests(warm).find(row => row.purpose === 'warm');
  await control(selector('quay'));
  await read(s => s.results.passages.rows.at(-1)?.mode === 'reuse', 'quay reuse');
  assert.equal(await evaluate("document.querySelector('#brief').dataset.receipt"), warmRow.id);

  await use('#profile', 'hillside');
  await hover('ridge');
  await read(s => requests(s).some(row => row.key === 'ridge/day' && row.read >= 1024 && row.end === null), 'partial hillside body');
  await move(2, 2);
  await use('#profile', 'local');
  await use('#background', true);
  await read(s => requests(s).some(row => row.key === 'ridge/day' && row.read > 1024 && row.end === null), 'original flight continues');
  await evaluate("Array.from(document.querySelectorAll('#inventory button')).find(x => x.textContent === '中止').click()");
  const aborted = await read(s => requests(s).some(row => row.key === 'ridge/day' && row.outcome === 'aborted'), 'partial flight abort');
  const abortedRow = requests(aborted).find(row => row.key === 'ridge/day');
  assert.equal(abortedRow.profile, 'hillside');
  assert(abortedRow.read > 0 && abortedRow.read < abortedRow.expected);
  assert.equal(aborted.results.meter.paid, warmRow.read + abortedRow.read);
  assert.equal(aborted.results.meter.reserved, 0);
  await use('#background', false);

  await use('#edition', 'night');
  await control(selector('quay'));
  await read(s => s.results.passages.rows.at(-1)?.key === 'quay/night', 'night cannot use day receipt');
  await control('#pair');
  await read(s => s.results.study.current?.end !== null && s.results.study.current?.stage === 'complete', 'paired nightly study');
  await control('#sync');
  const final = await read(s => s.evidence.alignment.observed >= 5, 'origin and Resource Timing matched');
  assert.deepEqual(chrome.events.filter(event => event.method === 'Runtime.exceptionThrown'), []);

  const quay = final.results.passages.comparisons.find(group => group.key === 'quay/day');
  assert.equal(quay.coldCount, 1);
  assert.equal(quay.reuseCount, 1);
  assert(quay.gainMs > 40, 'visible reuse savings for slow profile');
  assert.equal(quay.avoidedBody, warmRow.read);
  const hoverCosts = final.results.breakdown.groups.find(row => row.kind === 'pointer');
  assert.equal(hoverCosts.paid, warmRow.read + abortedRow.read);
  assert(hoverCosts.blocked >= 1);
  assert(final.results.breakdown.shortIntent.count >= 1);
  const client = requests(final);
  const cdp = new Map();
  for (const { method, params } of chrome.events) {
    if (method === 'Network.requestWillBeSent') {
      const url = new URL(params.request.url);
      if (url.origin === running.url && url.pathname.startsWith('/api/brief/')) {
        cdp.set(params.requestId, {
          id: url.searchParams.get('id'),
          path: url.pathname,
          purpose: url.searchParams.get('purpose'),
          priority: params.request.initialPriority,
          start: params.timestamp,
        });
      }
      continue;
    }
    const row = cdp.get(params.requestId);
    if (!row) continue;
    if (method === 'Network.responseReceived') {
      row.http = params.response.status;
      row.fromDiskCache = params.response.fromDiskCache;
    } else if (method === 'Network.loadingFinished') {
      row.encoded = params.encodedDataLength;
      row.end = params.timestamp;
    } else if (method === 'Network.loadingFailed') {
      row.cancelled = params.canceled;
      row.error = params.errorText;
      row.end = params.timestamp;
    }
  }
  assert.equal(cdp.size, client.length);
  assert.equal([...cdp.values()].filter(row => row.path === '/api/brief/quay/day').length, 2);
  assert.equal([...cdp.values()].find(row => row.id === abortedRow.id).cancelled, true);
  assert.equal(final.results.study.current.reuse.receipt, final.results.study.current.warmReceipt);
  const network = [...cdp.values()];
  await saveEvidence({
    assertions: ['short-pointer-intents', 'simulated-background', 'cold-warm-reuse',
      'network-change-does-not-retime-flight', 'partial-abort-cost', 'edition-isolation', 'paired-study'],
    browser: chrome.version.Browser,
    os: process.platform,
    network,
    capture: final,
  });
  console.log(JSON.stringify({
    browser: chrome.version.Browser,
    requests: client.length,
    matched: final.evidence.alignment.observed,
    coldMs: quay.coldMs,
    reuseMs: quay.reusedMs,
    savedMs: quay.gainMs,
    avoidedBody: quay.avoidedBody,
    abortRead: abortedRow.read,
    studyGainMs: final.results.study.current.gainMs,
  }));
} finally {
  await chrome?.close();
  await running.close();
}
