const timingSlack = 2;

function uniqueById(rows, side, note) {
  const index = new Map();
  for (const row of rows) {
    if (index.has(row.id)) {
      note('duplicate-' + side, row.id);
      continue;
    }
    index.set(row.id, row);
  }
  return index;
}

function touches(row, sample) {
  const end = row.end ?? Infinity;
  return sample.start <= end + timingSlack && row.start <= sample.finish + timingSlack;
}

function reviewPassage(sample, requests, concurrent, note) {
  const request = requests.get(sample.receipt);
  if (!request) {
    note('receipt-outside-browser-log', sample.receipt, sample.token);
    return;
  }
  if (request.key !== sample.key || request.revision !== sample.revision) {
    note('passage-object-disagrees', request.id, sample.token);
  }
  if (request.outcome !== 'complete' || request.read !== sample.bytes) {
    note('consumed-body-disagrees', request.id, sample.token);
  }
  if (request.end === null || request.end > sample.commit + timingSlack) {
    note('commit-precedes-complete-body', request.id, sample.token);
  }
  if (sample.mode === 'cold') {
    if (request.purpose !== 'open' || request.profile !== sample.profile || !touches(request, sample)) {
      note('cold-receipt-disagrees', request.id, sample.token);
    }
    return;
  }
  if (request.purpose !== 'warm' || request.end > sample.start + timingSlack) {
    note('reuse-receipt-disagrees', request.id, sample.token);
  }
  if (request.profile !== sample.profile) {
    note('warm-dispatched-under-another-profile', request.id, sample.token);
  }
  for (const row of concurrent) {
    if (row.key === sample.key && touches(row, sample) && row.start >= sample.start - timingSlack) {
      note('same-selection-foreground-during-reuse', row.id, sample.token);
    }
  }
}

function reviewTransfer(request, origin, originalAt, note) {
  if (!origin) {
    if (request.end !== null && originalAt !== null && originalAt >= request.end) {
      note('origin-receipt-missing', request.id);
    }
    return;
  }
  if (origin.key !== request.key || origin.purpose !== request.purpose || origin.profile !== request.profile) {
    note('origin-metadata-disagrees', request.id);
  }
  if (request.outcome === 'complete' && origin.outcome === 'finished' && origin.written !== request.read) {
    note('completed-body-disagrees', request.id);
  }
  if (request.resource && request.outcome === 'complete' && request.resource.decoded !== request.read) {
    note('resource-size-disagrees', request.id);
  }
}

export function reviewCapture(state) {
  const findings = [];
  const note = (kind, id, token = null) => findings.push({ kind, id, token });
  const client = uniqueById(state.requests, 'browser', note);
  const server = uniqueById(state.origin, 'origin', note);
  const foreground = [];
  for (const row of client.values()) {
    reviewTransfer(row, server.get(row.id), state.originAt, note);
    if (row.purpose === 'open') {
      foreground.push(row);
    }
  }
  for (const id of server.keys()) {
    if (!client.has(id)) {
      note('origin-outside-browser-log', id);
    }
  }
  for (const passage of state.passages.rows) {
    reviewPassage(passage, client, foreground, note);
  }
  const finished = state.requests.filter(row => row.end !== null);
  const observed = state.audit.verdicts.matched ?? 0;
  return {
    observed,
    finished: finished.length,
    pending: state.requests.length - finished.length,
    browserWithoutTiming: finished.filter(row => row.outcome === 'complete' && !row.resource).length,
    incompleteStudy: state.study.history.filter(row => row.stage === 'incomplete').length,
    staleOrigin: state.originAt === null || finished.some(row => row.end > state.originAt),
    findings,
  };
}
