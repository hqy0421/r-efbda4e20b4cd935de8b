const eventNames = {
  entered: '进入候选站',
  qualified: '停驻达到门槛',
  replaced: '目的地已变更',
  departed: '最后一个意图离开',
  'grace-armed': '最终离开，开始 300 ms 宽限',
  'grace-return': '宽限内返回，续用同一请求',
  'grace-expired': '宽限超时，结束未读正文',
  'edition-change': '切换简报版次',
  'district-change': '切换服务区',
  'study-start': '开始冷热对照',
  'condition-change': '链路条件变化',
  'warm-skipped': '预取未出发',
  'warm-start': '预取发车',
  'warm-progress': '接收预取正文',
  'warm-ready': '简报进入保留库',
  'warm-lost': '预取未交付',
  'warm-stop': '请求终止预取',
  'warm-settled': '结算正文费用',
  'open-start': '开始打开简报',
  'open-visible': '导航已呈现',
  'open-cancel': '导航被替换',
  'open-failed': '打开简报失败',
  'shelf-discard': '移出保留库',
  'quota-change': '修改预取额度',
};

const reasons = {
  lanes: '席位已满',
  allowance: '字节额度不足',
  retained: '已有同版完成件',
  'in-flight': '同版正在预取',
  background: '后台暂停发车',
  offline: '浏览器离线',
  superseded: '新的打开操作取代本次',
  'departure-grace': '离开站牌超过 300 ms 宽限取消',
};

export function reasonText(value) {
  return reasons[value] || value || '';
}

export class StationActivity {
  #sequence = 0;
  #rows = [];
  #now;
  #limit;
  #omitted = 0;

  constructor(now, limit = 240) {
    this.#now = now;
    this.#limit = limit;
  }

  record(type, detail = {}) {
    if (type === 'warm-progress') {
      const last = this.#rows.at(-1);
      if (last?.type === type && last.detail.ticket === detail.ticket) {
        last.at = this.#now();
        last.detail = { ...detail };
        last.repeats++;
        return;
      }
    }
    this.#rows.push({
      sequence: ++this.#sequence,
      type,
      label: eventNames[type] ?? type,
      at: this.#now(),
      detail: { ...detail },
      repeats: 1,
    });
    if (this.#rows.length > this.#limit) {
      this.#omitted++;
      this.#rows.shift();
    }
  }

  snapshot() {
    return {
      omitted: this.#omitted,
      rows: this.#rows.map(row => ({ ...row, detail: { ...row.detail } })),
    };
  }
}
