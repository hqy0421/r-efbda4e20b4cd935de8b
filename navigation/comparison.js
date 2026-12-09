function median(values) {
  if (!values.length) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2) {
    return sorted[middle];
  }
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function cohort(row) {
  return JSON.stringify([row.key, row.revision, row.profile]);
}

export class PassageSamples {
  #rows = [];
  #limit;
  #dropped = 0;

  constructor(limit = 200) {
    this.#limit = limit;
  }

  add(row) {
    if (!['cold', 'reuse'].includes(row.mode)) {
      throw new Error('Unrecognised navigation path');
    }
    if (!(row.start <= row.commit && row.commit <= row.finish)) {
      throw new Error('Invalid navigation clock order');
    }
    const sample = Object.freeze({
      ...row,
      waitMs: row.commit - row.start,
      renderMs: row.finish - row.commit,
      visibleMs: row.finish - row.start,
    });
    this.#rows.push(sample);
    if (this.#rows.length > this.#limit) {
      this.#rows.shift();
      this.#dropped++;
    }
    return sample;
  }

  compare() {
    const grouped = new Map();
    for (const row of this.#rows) {
      const groupKey = cohort(row);
      let group = grouped.get(groupKey);
      if (!group) {
        group = {
          key: row.key,
          profile: row.profile,
          revision: row.revision,
          cold: [],
          reuse: [],
        };
        grouped.set(groupKey, group);
      }
      group[row.mode].push(row);
    }
    const comparisons = [];
    for (const group of grouped.values()) {
      const coldMs = median(group.cold.map(row => row.visibleMs));
      const reusedMs = median(group.reuse.map(row => row.visibleMs));
      const observed = coldMs !== null && reusedMs !== null;
      const avoided = group.reuse.reduce((sum, row) => sum + row.bytes, 0);
      comparisons.push({
        key: group.key,
        profile: group.profile,
        revision: group.revision,
        coldCount: group.cold.length,
        reuseCount: group.reuse.length,
        coldMs,
        reusedMs,
        gainMs: observed ? coldMs - reusedMs : null,
        avoidedBody: avoided,
        distinctWarmReceipts: new Set(group.reuse.map(row => row.receipt)).size,
      });
    }
    return comparisons;
  }

  snapshot() {
    return {
      dropped: this.#dropped,
      rows: this.#rows.map(row => ({ ...row })),
      comparisons: this.compare(),
    };
  }
}
