function ownersByReceipt(passages) {
  const owners = new Map();
  for (const passage of passages) {
    if (passage.mode !== 'reuse') {
      continue;
    }
    let group = owners.get(passage.receipt);
    if (!group) {
      group = [];
      owners.set(passage.receipt, group);
    }
    group.push(passage);
  }
  return owners;
}

function classify(row, consumers, retained) {
  if (row.end === null) {
    return 'active';
  }
  if (row.outcome !== 'complete') {
    return 'abandoned';
  }
  if (consumers.length) {
    return 'used';
  }
  if (retained) {
    return 'available';
  }
  return 'unused';
}

export function warmOwnership(requests, shelf, passages, meter) {
  const owners = ownersByReceipt(passages.rows);
  const retained = new Map(shelf.entries.map(entry => [entry.receipt, entry]));
  const rows = [];
  const groups = new Map();
  const totals = {
    observedPaid: 0,
    reading: 0,
    available: 0,
    unused: 0,
    used: 0,
    abandoned: 0,
    avoided: 0,
    opens: 0,
  };
  for (const row of requests) {
    if (row.purpose !== 'warm') {
      continue;
    }
    const entry = retained.get(row.id);
    const consumers = (owners.get(row.id) ?? []).filter(passage => {
      return passage.key === row.key && passage.revision === row.revision;
    });
    const state = classify(row, consumers, entry);
    const avoided = consumers.reduce((bytes, passage) => bytes + passage.bytes, 0);
    const record = {
      id: row.id,
      key: row.key,
      profile: row.profile,
      state,
      retained: Boolean(entry),
      uses: consumers.length,
      firstConsumer: consumers[0]?.token ?? null,
      lastConsumer: consumers.at(-1)?.token ?? null,
      paid: row.end === null ? 0 : row.read,
      reading: row.end === null ? row.read : 0,
      avoided,
    };
    rows.push(record);
    let group = groups.get(row.key);
    if (!group) {
      group = {
        key: row.key,
        bytes: 0,
        attempts: 0,
        uses: 0,
        avoided: 0,
        unconsumed: 0,
        latest: row.id,
      };
      groups.set(row.key, group);
    }
    group.latest = row.id;
    group.bytes += record.paid;
    group.attempts++;
    group.uses += record.uses;
    group.avoided += avoided;
    if (!record.uses) {
      group.unconsumed += record.paid;
    }
    totals.observedPaid += record.paid;
    totals.reading += record.reading;
    if (state !== 'active') {
      totals[state] += record.paid;
    }
    totals.avoided += avoided;
    totals.opens += record.uses;
  }
  const unknownPaid = Math.max(0, meter.paid - totals.observedPaid);
  return {
    rows,
    groups: [...groups.values()],
    totals,
    unknownPaid,
    truncatedOpens: passages.dropped,
    retainedWithoutTrace: [...retained.keys()].filter(id => !rows.some(row => row.id === id)),
  };
}
