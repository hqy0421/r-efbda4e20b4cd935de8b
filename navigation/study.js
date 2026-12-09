const activeStages = new Set(['preparing', 'cold', 'warming', 'reuse']);

export class PairedStudy {
  #desk;
  #departures;
  #shelf;
  #conditions;
  #now;
  #onChange;
  #serial = 0;
  #row = null;
  #history = [];

  constructor({ desk, departures, shelf, conditions, now, onChange }) {
    this.#desk = desk;
    this.#departures = departures;
    this.#shelf = shelf;
    this.#conditions = conditions;
    this.#now = now;
    this.#onChange = onChange;
  }

  get busy() {
    return Boolean(this.#row && activeStages.has(this.#row.stage));
  }

  #stage(row, stage, detail = '') {
    row.stage = stage;
    row.detail = detail;
    row.changed = this.#now();
    this.#onChange(this.snapshot());
  }

  #check(row) {
    if (row !== this.#row || !this.busy) {
      throw new Error('测量已被中断');
    }
    const conditions = this.#conditions.snapshot();
    if (conditions.changes !== row.conditionEpoch) {
      throw new Error('测量期间链路条件发生了变化');
    }
  }

  async measure(selection) {
    if (this.busy) {
      throw new Error('已有一组测量在进行');
    }
    if (this.#departures.snapshot().some(row => row.key === selection.key)) {
      throw new Error('该站预取正在传输，请稍后测量');
    }
    if (this.#desk.snapshot().pending) {
      throw new Error('请等待当前简报打开');
    }
    const conditions = this.#conditions.snapshot();
    if (!conditions.allowsWarm) {
      throw new Error('当前网络条件禁止对照预取');
    }
    const row = {
      number: ++this.#serial,
      key: selection.key,
      profile: conditions.profile,
      conditionEpoch: conditions.changes,
      start: this.#now(),
      stage: 'preparing',
      detail: '',
      removedPrior: false,
      cold: null,
      warmReceipt: null,
      reuse: null,
      gainMs: null,
      end: null,
    };
    this.#row = row;
    try {
      row.removedPrior = this.#shelf.discard(selection.key);
      this.#stage(row, 'cold', '直接打开同版简报');
      const cold = await this.#desk.open(selection);
      this.#check(row);
      if (cold.outcome !== 'visible' || cold.sample.mode !== 'cold') {
        throw new Error('未取得独立的冷开样本');
      }
      row.cold = cold.sample;
      this.#stage(row, 'warming', '为本次配对发起预取');
      const warm = await this.#departures.attempt(selection, { kind: 'study' });
      this.#check(row);
      if (!warm.ready) {
        throw new Error('预取未完成：' + warm.reason);
      }
      row.warmReceipt = warm.receipt;
      this.#stage(row, 'reuse', '再次打开并核对消费凭据');
      const reuse = await this.#desk.open(selection);
      this.#check(row);
      if (reuse.outcome !== 'visible' || reuse.sample.mode !== 'reuse') {
        throw new Error('第二次打开没有消费预取完成件');
      }
      if (reuse.sample.receipt !== warm.receipt) {
        throw new Error('第二次打开使用了另一趟传输');
      }
      row.reuse = reuse.sample;
      row.gainMs = row.cold.visibleMs - row.reuse.visibleMs;
      this.#stage(row, 'complete', '已取得同站同版同条件的一组样本');
    } catch (error) {
      this.#stage(row, 'incomplete', error.message);
    } finally {
      row.end = this.#now();
      this.#history.push(structuredClone(row));
      if (this.#history.length > 24) {
        this.#history.shift();
      }
      this.#onChange(this.snapshot());
    }
    return structuredClone(row);
  }

  snapshot() {
    return {
      busy: this.busy,
      current: this.#row ? structuredClone(this.#row) : null,
      history: this.#history.map(row => structuredClone(row)),
    };
  }
}
