import { reviewCapture } from '../transfer/integrity.js';
import { occupancy, traceDetail } from '../transfer/phases.js';

function browserDetails(host, page) {
  const nav = host.navigator;
  return {
    agent: nav.userAgent,
    language: nav.language,
    viewport: {
      width: page.documentElement.clientWidth,
      height: page.documentElement.clientHeight,
      pixelRatio: host.devicePixelRatio,
    },
    history: host.history.length,
    timeOrigin: host.performance.timeOrigin,
    navigationType: host.performance.getEntriesByType('navigation')[0]?.type ?? null,
  };
}

export function assembleCapture(state, host = window, page = document) {
  const review = reviewCapture(state);
  const origin = new Map(state.origin.map(row => [row.id, row]));
  const requestDetails = state.requests.map(row => {
    return traceDetail(row, origin.get(row.id), state.passages.rows);
  });
  return {
    schemaVersion: 1,
    savedAt: new Date().toISOString(),
    browser: browserDetails(host, page),
    identity: {
      run: state.run,
      release: state.release,
      pageTime: state.now,
    },
    settings: {
      conditions: state.conditions,
      intent: state.intent,
      grace: state.grace,
      configuredBytes: state.meter.limit,
      configuredLanes: state.meter.lanes,
    },
    results: {
      study: state.study,
      navigation: state.navigation,
      passages: state.passages,
      shelf: state.shelf,
      meter: state.meter,
      ownership: state.ownership,
      breakdown: state.breakdown,
    },
    evidence: {
      alignment: review,
      browser: state.requests,
      origin: state.origin,
      originAt: state.originAt,
      originError: state.originError,
      audit: state.audit,
      requestDetails,
      simultaneous: occupancy(state.requests, state.now),
      events: state.activity,
    },
  };
}

export function downloadCapture(capture) {
  const file = new Blob([JSON.stringify(capture, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'warmroute-' + capture.identity.run + '.json';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
