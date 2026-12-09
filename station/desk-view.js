import { bytes, button, element, metrics, mount, ms, table } from './elements.js';
import { reasonText } from './activity.js';

export function renderBalance(state) {
  const values = [
    ['可用额度', bytes(state.available)],
    ['已付正文', bytes(state.paid)],
    ['在途占额', bytes(state.reserved)],
    ['空余席位', state.freeLanes + ' / ' + state.lanes],
  ];
  if (state.overage) {
    values.push(['超出当前额度', bytes(state.overage)]);
  }
  const fields = values.map(([name, value]) => {
    const node = element('div', name);
    node.append(element('strong', value));
    return node;
  });
  mount('balance').replaceChildren(...fields);
}

export function renderInventory(state, discard, stop) {
  const entries = state.shelf.entries.map(row => [
    row.key,
    bytes(row.bytes),
    row.uses,
    ms(Math.max(0, row.expires - state.now)),
    button('移出', () => discard(row.key)),
  ]);
  const tables = [
    element('h3', '可复用简报'),
    table(['站 / 版', '正文', '消费次数', '剩余保留期', '管理'], entries, '保留库为空'),
  ];
  if (state.active.length) {
    const graceByKey = new Map((state.grace ?? []).map(row => [row.key, row]));
    tables.push(element('h3', '在途预取'));
    tables.push(table(['站 / 版', '链路', '占用估算', '离开宽限', '操作'], state.active.map(row => {
      const grace = graceByKey.get(row.key);
      return [
        row.key,
        row.profile,
        bytes(row.estimate),
        grace ? ms(grace.remainingMs) : '在途',
        button('中止', () => stop(row.key)),
      ];
    }), ''));
  }
  mount('inventory').replaceChildren(...tables);
}

export function renderPassages(state) {
  const summary = table(
    ['站 / 版', '链路', '冷开次数', '复用次数', '冷开中位', '复用中位', '可见收益', '省去正文'],
    state.passages.comparisons.map(group => [
      group.key,
      group.profile,
      group.coldCount,
      group.reuseCount,
      ms(group.coldMs),
      ms(group.reusedMs),
      ms(group.gainMs),
      bytes(group.avoidedBody),
    ]),
    '打开简报后，将按同站、同版和发车条件对照。',
  );
  const history = state.passages.rows.slice(-12).reverse();
  const recent = table(['导航', '站 / 版', '消费凭据', '提交等待', '呈现等待', '总耗时'], history.map(row => [
    '#' + row.token,
    row.key,
    (row.mode === 'reuse' ? '预取 #' : '前台 #') + row.receipt.split('.').at(-1),
    ms(row.waitMs),
    ms(row.renderMs),
    ms(row.visibleMs),
  ]), '尚无已呈现的导航');
  mount('passages').replaceChildren(summary, recent);
}

export function renderStudy(state, selection) {
  const row = state.study.current;
  const heading = element('strong', '选定站 · ' + selection.key);
  const area = mount('study');
  area.replaceChildren(heading);
  if (!row) {
    area.append(element('span', '一次冷开、预取和复用；将移出该站原有完成件。', 'hint'));
    return;
  }
  area.append(element('span', row.key + ' · ' + row.detail));
  if (row.stage === 'complete') {
    area.append(metrics([
      ['直接打开', ms(row.cold.visibleMs)],
      ['使用预取', ms(row.reuse.visibleMs)],
      ['该组差值', ms(row.gainMs)],
    ]));
  }
}

const triggerNames = {
  pointer: '指针停驻',
  focus: '键盘焦点',
  combined: '指针与焦点',
  study: '冷热对照',
  manual: '直接发车',
  unknown: '来源已离开记录',
};

export function renderTriggerCosts(breakdown) {
  const area = mount('trigger-costs');
  const heading = element('h3', '预取发车来源');
  const grid = table(
    ['来源', '发车', '拒绝', '实付正文', '关联导航', '平均停驻'],
    breakdown.groups.map(group => [
      triggerNames[group.kind],
      group.dispatched,
      group.blocked,
      bytes(group.paid),
      group.opens,
      ms(group.averageDwell),
    ]),
    '尚未产生预取决定',
  );
  area.replaceChildren(heading, grid);
  if (breakdown.shortIntent.count) {
    area.append(element('p',
      breakdown.shortIntent.count + ' 次意图在门槛前撤离，平均停留 ' +
      ms(breakdown.shortIntent.averageDwell) + '。',
      'hint'));
  }
  if (breakdown.startsWithoutTransfer) {
    area.append(element('p', breakdown.startsWithoutTransfer + ' 笔发车的具体费用已超出传输记录窗口。', 'hint'));
  }
}

export function renderActivity(activity) {
  const rows = activity.rows.slice(-35).reverse();
  const summary = row => {
    const item = row.detail;
    if (item.reason) {
      return reasonText(item.reason);
    }
    if (Number.isFinite(item.paid)) {
      return '实付 ' + bytes(item.paid) + '；释放 ' + bytes(item.released);
    }
    if (item.sources) {
      return item.sources.join(' + ') || '全部离开';
    }
    if (item.receipt) {
      return '凭据 #' + item.receipt.split('.').at(-1);
    }
    if (Number.isFinite(item.bytes)) {
      return bytes(item.bytes);
    }
    return item.profile || '';
  };
  mount('events').replaceChildren(table(
    ['页内时刻', '操作', '简报', '明细'],
    rows.map(row => [ms(row.at), row.label, row.detail.key ?? '—', summary(row)]),
    '尚无发车或导航记录',
  ));
}
