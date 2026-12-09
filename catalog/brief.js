const encoder = new TextEncoder();

export function encodeBrief(brief) {
  return encoder.encode(JSON.stringify(brief));
}

function readTime(value) {
  if (!Number.isInteger(value) || value < 0 || value > 2879) {
    throw new Error('Invalid scheduled minute');
  }
  return value;
}

function readCall(raw, previous, index) {
  if (!raw || raw.sequence !== index + 1) {
    throw new Error('Non-contiguous running order');
  }
  const arrival = readTime(raw.arrival);
  const departure = readTime(raw.departure);
  if (arrival < previous || departure < arrival) {
    throw new Error('Calls out of timetable order');
  }
  for (const field of ['place', 'platform', 'notice']) {
    if (typeof raw[field] !== 'string' || !raw[field].trim()) {
      throw new Error('Missing call ' + field);
    }
  }
  return Object.freeze({
    sequence: raw.sequence,
    place: raw.place,
    platform: raw.platform,
    arrival,
    departure,
    notice: raw.notice,
  });
}

export function decodeBrief(bytes, selection) {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const raw = JSON.parse(json);
  if (raw.schema !== 1 || raw.station !== selection.station) {
    throw new Error('Brief belongs to a different station');
  }
  if (raw.edition !== selection.edition || raw.revision !== selection.revision) {
    throw new Error('Brief belongs to a different issue');
  }
  if (!Array.isArray(raw.calls) || raw.calls.length !== selection.stops) {
    throw new Error('Incomplete calling pattern');
  }
  let previous = 0;
  const calls = raw.calls.map((value, index) => {
    const call = readCall(value, previous, index);
    previous = call.departure;
    return call;
  });
  return Object.freeze({
    key: selection.key,
    revision: raw.revision,
    calls: Object.freeze(calls),
    bytes: bytes.byteLength,
    start: calls[0].departure,
    end: calls.at(-1).arrival,
  });
}

export function clockLabel(minutes) {
  readTime(minutes);
  const day = Math.floor(minutes / 1440);
  const hour = Math.floor(minutes / 60) % 24;
  const minute = String(minutes % 60).padStart(2, '0');
  return String(hour).padStart(2, '0') + ':' + minute + (day ? ' +1' : '');
}

export function serviceSummary(brief) {
  let dwell = 0;
  let longest = null;
  for (const [index, call] of brief.calls.entries()) {
    if (!index) {
      continue;
    }
    const before = brief.calls[index - 1];
    const minutes = call.arrival - before.departure;
    if (!longest || minutes > longest.minutes) {
      longest = { from: before.place, to: call.place, minutes };
    }
    if (index < brief.calls.length - 1) {
      dwell += call.departure - call.arrival;
    }
  }
  return {
    count: brief.calls.length,
    elapsed: brief.end - brief.start,
    dwell,
    longest,
  };
}
