function interval(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return null;
  }
  return {
    start,
    end,
    ms: end - start,
  };
}

export function transferPhases(request) {
  const phases = [];
  const add = (name, start, end) => {
    const time = interval(start, end);
    if (time) {
      phases.push({ name, ...time });
    }
  };
  const resource = request.resource;
  if (resource && resource.requestStart > 0 && resource.responseStart > 0) {
    add('浏览器发出前', request.start, resource.requestStart);
    add('等待首部', resource.requestStart, resource.responseStart);
    add('传送正文', resource.responseStart, resource.responseEnd);
    add('解析及入账', resource.responseEnd, request.end);
  } else {
    add('等待响应', request.start, request.headersAt);
    add('等待读取', request.headersAt, request.firstBody);
    add('流读取', request.firstBody, request.lastBody);
    add('解析及入账', request.lastBody, request.end);
  }
  return phases;
}

function orderedEdges(requests, until) {
  const edges = [];
  for (const request of requests) {
    const range = interval(request.start, request.end ?? until);
    if (!range || !range.ms) {
      continue;
    }
    edges.push({ at: range.start, delta: 1, purpose: request.purpose });
    edges.push({ at: range.end, delta: -1, purpose: request.purpose });
  }
  return edges.sort((a, b) => a.at - b.at || a.delta - b.delta);
}

export function occupancy(requests, until) {
  const rows = orderedEdges(requests, until);
  const counts = { warm: 0, open: 0 };
  let prior = null;
  let warmOnly = 0;
  let openOnly = 0;
  let overlapping = 0;
  let peak = 0;
  let idle = 0;
  let index = 0;
  while (index < rows.length) {
    const at = rows[index].at;
    const width = prior === null ? 0 : at - prior;
    if (counts.warm && counts.open) {
      overlapping += width;
    } else if (counts.warm) {
      warmOnly += width;
    } else if (counts.open) {
      openOnly += width;
    } else {
      idle += width;
    }
    while (rows[index]?.at === at) {
      const edge = rows[index++];
      counts[edge.purpose] += edge.delta;
    }
    peak = Math.max(peak, counts.warm + counts.open);
    prior = at;
  }
  return {
    peak,
    warmOnly,
    openOnly,
    overlapping,
    idle,
    span: rows.length ? rows.at(-1).at - rows[0].at : 0,
  };
}

export function traceDetail(row, origin, passages) {
  const opens = passages.filter(sample => sample.receipt === row.id);
  const phases = transferPhases(row);
  const wire = origin ? interval(origin.firstWrite, origin.end) : null;
  return {
    id: row.id,
    phases,
    wireMs: wire?.ms ?? null,
    writes: origin?.writes ?? null,
    reads: row.chunks,
    opens: opens.map(sample => ({
      token: sample.token,
      mode: sample.mode,
      visibleMs: sample.visibleMs,
      ageMs: sample.ageMs,
    })),
    coverage: phases.reduce((sum, part) => sum + part.ms, 0),
  };
}
