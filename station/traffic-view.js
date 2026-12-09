import { bytes, button, element, metrics, mount, ms, options, table } from './elements.js';
import { traceDetail } from '../transfer/phases.js';

const verdictNames = {
  matched: '三方相符',
  'awaiting-origin': '待核对原站',
  'awaiting-timing': '等待资源时序',
  'in-flight': '接收中',
  'body-disagreement': '正文量不同',
  'timing-disagreement': '时序读数不同',
  'selection-disagreement': '归属不同',
  'connection-closed': '原站连接关闭',
  cancelled: '取消',
  incomplete: '未完成',
};

const ownershipNames = {
  active: '读取中',
  available: '等待消费',
  used: '已用于导航',
  unused: '未使用即离库',
  abandoned: '未交付',
};

export class TrafficView {
  #filter = 'all';
  #selected = null;
  #rows = element('div');
  #detail = element('div');
  #summary = element('div');
  #state = null;

  constructor() {
    const filter = options([
      { value: 'all', label: '全部传输' },
      { value: 'warm', label: '预取' },
      { value: 'open', label: '前台' },
    ], this.#filter);
    filter.setAttribute('aria-label', '传输用途');
    filter.addEventListener('change', () => {
      this.#filter = filter.value;
      this.#render();
    });
    mount('wire').replaceChildren(this.#summary, filter, this.#rows, this.#detail);
  }

  update(state) {
    this.#state = state;
    this.#render();
  }

  #render() {
    if (!this.#state) {
      return;
    }
    const { audit, occupancy, ownership } = this.#state;
    this.#summary.replaceChildren(metrics([
      ['最高并行传输', occupancy.peak],
      ['前后台重叠', ms(occupancy.overlapping)],
      ['已被消费的预取', bytes(ownership.totals.used)],
      ['无消费即离库', bytes(ownership.totals.unused)],
      ['未完成费用', bytes(ownership.totals.abandoned)],
      ['超出在册记录的费用', bytes(ownership.unknownPaid)],
    ]));
    const selected = audit.rows.filter(row => {
      return this.#filter === 'all' || row.purpose === this.#filter;
    }).reverse();
    const byReceipt = new Map(ownership.rows.map(row => [row.id, row]));
    this.#rows.replaceChildren(table(
      ['简报', '用途', '浏览器已读', '原站已写', '传输量¹', '核对', '归属', '凭据'],
      selected.map(row => {
        const own = byReceipt.get(row.id);
        const seq = row.id.split('.').at(-1);
        const inspect = button('#' + seq, () => {
          this.#selected = row.id;
          this.#showDetail();
        });
        return [
          row.key,
          row.purpose === 'warm' ? '预取' : '打开',
          bytes(row.received),
          bytes(row.sent),
          bytes(row.network),
          verdictNames[row.verdict],
          own ? ownershipNames[own.state] : '前台请求',
          inspect,
        ];
      }),
      '尚无符合条件的传输',
    ));
    if (selected.length) {
      this.#rows.append(element('small', '¹ Chromium Resource Timing 的 transferSize，含响应协议开销。'));
    }
    this.#showDetail();
  }

  #showDetail() {
    const state = this.#state;
    const row = state.requests.find(item => item.id === this.#selected);
    if (!row) {
      this.#detail.replaceChildren();
      return;
    }
    const origin = state.origin.find(item => item.id === row.id);
    const detail = traceDetail(row, origin, state.passages.rows);
    const cancelLabel = row.cancelReason === 'departure-grace'
      ? '离开宽限 300 ms 超时'
      : (row.cancelReason || '—');
    const heading = element('h3', row.key + ' · 传输 #' + row.id.split('.').at(-1));
    const strip = element('figure');
    const track = element('div', null, 'track');
    for (const [index, part] of detail.phases.entries()) {
      const segment = element('span', null, index % 2 ? 'read-segment' : 'wait-segment');
      segment.style.flexGrow = String(part.ms);
      segment.title = part.name + ' ' + ms(part.ms);
      track.append(segment);
    }
    strip.append(track, element('figcaption', detail.phases.map(part => {
      return part.name + ' ' + ms(part.ms);
    }).join(' · ')));
    this.#detail.replaceChildren(heading, strip, metrics([
      ['浏览器读取次数', detail.reads],
      ['原站写入次数', detail.writes ?? '待核对'],
      ['原站写入期间', ms(detail.wireMs)],
      ['发车条件', row.profile],
      ['取消理由', cancelLabel],
      ['关联的导航', detail.opens.map(open => '#' + open.token).join('、') || '无'],
    ]));
  }
}
