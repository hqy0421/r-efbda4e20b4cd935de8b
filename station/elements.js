export function element(tag, text = null, className = '') {
  const node = document.createElement(tag);
  if (text !== null) {
    node.textContent = text;
  }
  if (className) {
    node.className = className;
  }
  return node;
}

export function button(label, act) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', act);
  return node;
}

export function labeled(title, control) {
  const field = element('label', title);
  field.append(control);
  return field;
}

export function options(rows, selected) {
  const select = element('select');
  for (const row of rows) {
    const option = element('option', row.label);
    option.value = row.value;
    option.selected = row.value === selected;
    select.append(option);
  }
  return select;
}

export function numberField(value, min, max, onValue) {
  const input = element('input');
  input.type = 'number';
  input.value = value;
  input.min = min;
  input.max = max;
  input.step = 1;
  input.addEventListener('change', () => {
    if (!input.value || !input.checkValidity()) {
      input.reportValidity();
      return;
    }
    onValue(input.valueAsNumber);
  });
  return input;
}

export function table(headers, rows, empty) {
  if (!rows.length) {
    return element('p', empty, 'hint');
  }
  const wrap = element('div', null, 'scroll');
  const grid = element('table');
  const heading = grid.createTHead().insertRow();
  for (const name of headers) {
    const cell = element('th', name);
    cell.scope = 'col';
    heading.append(cell);
  }
  const body = grid.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) {
      const td = tr.insertCell();
      if (value instanceof Node) {
        td.append(value);
      } else {
        td.textContent = value ?? '—';
      }
    }
  }
  wrap.append(grid);
  return wrap;
}

export function metrics(pairs) {
  const dl = element('dl', null, 'metrics');
  for (const [name, value] of pairs) {
    const div = element('div');
    div.append(element('dt', name), element('dd', value));
    dl.append(div);
  }
  return dl;
}

export function ms(value) {
  return Number.isFinite(value) ? value.toFixed(1) + ' ms' : '—';
}

export function bytes(value) {
  if (!Number.isFinite(value)) {
    return '—';
  }
  return value.toLocaleString('zh-CN') + ' B';
}

export function mount(id) {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error('Missing station surface ' + id);
  }
  return node;
}
