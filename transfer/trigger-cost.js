function triggerGroup(trigger) {
  if (!trigger) {
    return 'unknown';
  }
  if (trigger.kind !== 'dwell') {
    return trigger.kind === 'study' ? 'study' : 'manual';
  }
  const pointer = trigger.sources.includes('pointer');
  const focus = trigger.sources.includes('focus');
  if (pointer && focus) {
    return 'combined';
  }
  return focus ? 'focus' : 'pointer';
}

function groupFor(groups, kind) {
  let group = groups.get(kind);
  if (!group) {
    group = {
      kind,
      dispatched: 0,
      blocked: 0,
      measuredDwell: 0,
      heldMs: 0,
      paid: 0,
      opens: 0,
      reading: 0,
      reasons: {},
    };
    groups.set(kind, group);
  }
  return group;
}

function dwellCost(group, trigger) {
  const hold = trigger?.heldMs;
  if (Number.isFinite(hold) && hold >= 0) {
    group.measuredDwell++;
    group.heldMs += hold;
  }
}

function applyReceipt(group, receipt) {
  group.dispatched++;
  group.paid += receipt?.paid ?? 0;
  group.opens += receipt?.uses ?? 0;
  group.reading += receipt?.reading ?? 0;
}

function recordSkipped(groups, event) {
  const reason = event.detail.reason;
  const group = groupFor(groups, triggerGroup(event.detail.trigger));
  group.blocked++;
  group.reasons[reason] = (group.reasons[reason] ?? 0) + 1;
  dwellCost(group, event.detail.trigger);
}

function departedBeforeDwell(event) {
  const { fired, since } = event.detail;
  if (fired !== false || !Number.isFinite(since)) {
    return null;
  }
  return Math.max(0, event.at - since);
}

export function departureBreakdown(activity, ownership) {
  const groups = new Map();
  const receipts = new Map(ownership.rows.map(row => [row.id, row]));
  const short = { count: 0, duration: 0 };
  let startsWithoutTransfer = 0;
  for (const event of activity.rows) {
    if (event.type === 'warm-start') {
      const { trigger, receipt } = event.detail;
      const group = groupFor(groups, triggerGroup(trigger));
      const known = receipts.get(receipt);
      receipts.delete(receipt);
      applyReceipt(group, known);
      dwellCost(group, trigger);
      if (!known) {
        startsWithoutTransfer++;
      }
    }
    if (event.type === 'warm-skipped') {
      recordSkipped(groups, event);
    }
    if (event.type === 'departed' || event.type === 'replaced') {
      const elapsed = departedBeforeDwell(event);
      if (elapsed !== null) {
        short.count++;
        short.duration += elapsed;
      }
    }
  }
  for (const receipt of receipts.values()) {
    applyReceipt(groupFor(groups, 'unknown'), receipt);
  }
  return {
    groups: [...groups.values()].map(group => ({
      ...group,
      averageDwell: group.measuredDwell ? group.heldMs / group.measuredDwell : null,
    })),
    shortIntent: {
      count: short.count,
      averageDwell: short.count ? short.duration / short.count : null,
    },
    startsWithoutTransfer,
    transfersWithoutTrigger: receipts.size,
    activityOmitted: activity.omitted,
  };
}
