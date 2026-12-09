import { bytes, element, mount, options } from './elements.js';
import { reasonText } from './activity.js';

export class DestinationList {
  #directory;
  #handlers;
  #fields = new Map();
  #edition = 'day';
  #district = '';
  #selected;
  #cards = mount('cards');

  constructor(directory, handlers) {
    this.#directory = directory;
    this.#handlers = handlers;
    this.#selected = directory.list()[0].id;
    const rows = [{ value: '', label: '全部' }];
    for (const district of directory.districts()) {
      rows.push({ value: district, label: district });
    }
    const filter = mount('district');
    filter.replaceChildren(...options(rows, '').childNodes);
    filter.addEventListener('change', () => {
      this.#district = filter.value;
      this.#handlers.cancel('district-change');
      this.#render();
      this.#handlers.redraw();
    });
    this.#render();
  }

  #render() {
    this.#fields.clear();
    this.#cards.replaceChildren();
    const stations = this.#directory.list(this.#district);
    if (!stations.some(station => station.id === this.#selected)) {
      this.#selected = stations[0].id;
    }
    for (const station of stations) {
      const selection = this.#directory.select(station.id, this.#edition);
      const node = element('button', null, 'card');
      node.type = 'button';
      node.dataset.station = station.id;
      const name = element('strong', station.name);
      const state = element('span', '', 'state');
      const description = element('small', station.description + ' · ' + bytes(selection.bytes));
      node.append(name, state, description);
      const enter = source => {
        if (!this.#handlers.busy()) {
          this.#selected = station.id;
          this.#handlers.enter(selection, source);
        }
      };
      node.addEventListener('pointerenter', () => enter('pointer'));
      node.addEventListener('pointerleave', () => this.#handlers.leave(selection.key, 'pointer'));
      node.addEventListener('focus', () => enter('focus'));
      node.addEventListener('blur', () => this.#handlers.leave(selection.key, 'focus'));
      node.addEventListener('click', () => {
        this.#selected = station.id;
        this.#handlers.open(selection);
      });
      this.#fields.set(selection.key, { state, node, selection });
      this.#cards.append(node);
    }
  }

  edition(value) {
    this.#handlers.cancel('edition-change');
    this.#edition = value;
    this.#render();
    this.#handlers.redraw();
  }

  selected() {
    return this.#directory.select(this.#selected, this.#edition);
  }

  update(inspect, busy, grace = []) {
    const graceByKey = new Map(grace.map(row => [row.key, row]));
    for (const { selection, node, state } of this.#fields.values()) {
      const decision = inspect(selection);
      const pendingGrace = graceByKey.get(selection.key);
      const next = pendingGrace
        ? '离开宽限 ' + Math.round(pendingGrace.remainingMs) + ' ms 内返回续用'
        : decision.allowed ? '可预取' : reasonText(decision.reason);
      if (state.textContent !== next) {
        state.textContent = next;
      }
      node.disabled = busy;
      node.setAttribute('aria-pressed', String(selection.station === this.#selected));
    }
    mount('district').disabled = busy;
  }
}
