function delta(last, first) {
  if (!Number.isFinite(last) || !Number.isFinite(first) || last < first) {
    return null;
  }
  return last - first;
}

export function matchDelivery(request, origin) {
  let verdict = 'awaiting-origin';
  const hints = [];
  const resource = request.resource;
  const received = request.read;
  if (origin && origin.key !== request.key) {
    verdict = 'selection-disagreement';
    hints.push('原站和浏览器的简报键不同');
  } else if (request.outcome === 'aborted') {
    verdict = 'cancelled';
    hints.push(request.cancelReason === 'departure-grace'
      ? '离开站牌超过 300 ms 宽限，结束未读部分；费用按取消前已读正文计量'
      : '费用按取消前读取的正文计量');
  } else if (request.outcome === 'failed') {
    verdict = 'incomplete';
    hints.push(request.error || '缺少可消费简报');
  } else if (request.end === null) {
    verdict = 'in-flight';
    hints.push('传输仍占用席位');
  } else if (origin && origin.outcome === 'finished') {
    if (received !== origin.written) {
      verdict = 'body-disagreement';
      hints.push('原站写入和浏览器读取数量不同');
    } else if (!resource) {
      verdict = 'awaiting-timing';
      hints.push('资源时序尚未交付');
    } else if (resource.decoded !== received) {
      verdict = 'timing-disagreement';
      hints.push('资源时序正文量有差异');
    } else {
      verdict = 'matched';
      hints.push('浏览器读取、资源时序和原站发送一致');
    }
  } else if (origin?.outcome === 'closed') {
    verdict = 'connection-closed';
    hints.push('原站观察到连接提前关闭');
  }
  return {
    id: request.id,
    key: request.key,
    purpose: request.purpose,
    profile: request.profile,
    verdict,
    hints,
    received,
    sent: origin?.written ?? null,
    network: resource?.transfer ?? null,
    ttfb: delta(resource?.responseStart, resource?.requestStart),
    readMs: delta(request.lastBody, request.firstBody),
    elapsed: delta(request.end, request.start),
  };
}

export function deliveryReport(requests, originRows) {
  const origin = new Map(originRows.map(row => [row.id, row]));
  const rows = requests.map(request => matchDelivery(request, origin.get(request.id)));
  const byPurpose = {};
  const verdicts = {};
  for (const row of rows) {
    const group = byPurpose[row.purpose] ??= {
      count: 0,
      received: 0,
      confirmed: 0,
      measuredNetwork: 0,
      measuredTransfers: 0,
    };
    group.count++;
    group.received += row.received;
    if (row.verdict === 'matched') {
      group.confirmed++;
    }
    if (row.network !== null) {
      group.measuredNetwork += row.network;
      group.measuredTransfers++;
    }
    verdicts[row.verdict] = (verdicts[row.verdict] ?? 0) + 1;
  }
  return { rows, byPurpose, verdicts };
}
