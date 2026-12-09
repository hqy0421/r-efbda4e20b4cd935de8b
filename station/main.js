import { Experiment } from './experiment.js';
import { DestinationList } from './destinations.js';
import { TrafficView } from './traffic-view.js';
import { BriefView } from './brief-view.js';
import { bindControls } from './controls.js';
import { assembleCapture, downloadCapture } from './capture.js';
import { mount } from './elements.js';
import {
  renderActivity,
  renderBalance,
  renderInventory,
  renderPassages,
  renderStudy,
  renderTriggerCosts,
} from './desk-view.js';

function afterPaint() {
  return new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

async function initialise() {
  const liveStatus = mount('status');
  const status = message => { liveStatus.textContent = message; };
  let render = () => {};
  let briefView;
  const model = await Experiment.load({
    change: state => render(state),
    paint: afterPaint,
    publish: (brief, receipt) => briefView.present(brief, receipt),
  });
  briefView = new BriefView(model.directory);
  const traffic = new TrafficView();
  const refresh = () => model.refresh();
  const cards = new DestinationList(model.directory, {
    enter: (selection, source) => model.dwell.enter(selection, source),
    leave: (key, source) => model.dwell.leave(key, source),
    cancel: reason => model.dwell.cancel(reason),
    open: async selection => {
      if (model.study.busy) {
        return;
      }
      const station = model.directory.station(selection.station);
      status('正在打开 ' + station.name);
      const result = await model.desk.open(selection);
      if (result.outcome === 'visible') {
        status(station.name + (result.sample.mode === 'reuse' ? ' 已从保留库打开' : ' 已从原站打开'));
      } else if (result.outcome === 'failed') {
        status('打开失败：' + result.reason);
      }
      refresh();
    },
    redraw: refresh,
    busy: () => model.study.busy,
  });
  const updateControls = bindControls({ model, cards, refresh, status });
  const sync = mount('sync');
  sync.addEventListener('click', async () => {
    sync.disabled = true;
    try {
      const count = await model.refreshOrigin();
      status('已取得 ' + count + ' 条原站传输凭据');
    } catch (error) {
      status(error.message);
    } finally {
      sync.disabled = false;
    }
  });
  const save = mount('export');
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      try {
        await model.refreshOrigin();
      } catch {
        // Preserve browser evidence when the comparison endpoint is unavailable.
      }
      downloadCapture(assembleCapture(model.snapshot()));
      status('本页实验已生成，含浏览器资源时序和最近一次原站核对。');
    } finally {
      save.disabled = false;
    }
  });
  const discard = key => {
    if (model.discard(key)) {
      status('已从保留库移出 ' + key);
    }
  };
  const stop = key => {
    if (model.stop(key)) {
      status('已请求中止 ' + key);
    }
  };
  render = state => {
    renderBalance(state.meter);
    renderInventory(state, discard, stop);
    renderPassages(state);
    renderStudy(state, cards.selected());
    renderTriggerCosts(state.breakdown);
    renderActivity(state.activity);
    traffic.update(state);
    updateControls(state.study.busy);
    cards.update(selection => model.departures.inspect(selection), state.study.busy, state.grace);
  };
  model.attach();
  render(model.snapshot());
  status('已加载 ' + model.directory.list().length + ' 个本地目的地');
  document.body.dataset.ready = 'yes';
  window.addEventListener('pagehide', event => {
    if (!event.persisted) {
      model.dispose();
    }
  });
  return Object.freeze({
    capture: () => assembleCapture(model.snapshot()),
  });
}

export const ready = initialise().catch(error => {
  mount('status').textContent = '调度席启动失败：' + error.message;
  document.body.dataset.ready = 'failed';
  return null;
});
