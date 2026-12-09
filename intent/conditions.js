const profiles = Object.freeze({
  local: Object.freeze({ label: '本地直达', latency: 12, interval: 3, chunk: 8192 }),
  feeder: Object.freeze({ label: '支线', latency: 90, interval: 24, chunk: 1024 }),
  hillside: Object.freeze({ label: '山线慢网', latency: 160, interval: 55, chunk: 512 }),
});

export function profileNames() {
  return Object.entries(profiles).map(([value, row]) => ({
    value,
    label: row.label,
  }));
}

export function wireProfile(name) {
  if (!Object.hasOwn(profiles, name)) {
    throw new RangeError('Unknown link profile');
  }
  return profiles[name];
}

export class Conditions {
  #profile = 'feeder';
  #manualBackground = false;
  #hidden = false;
  #online = true;
  #changes = 0;
  #listeners = new Set();

  snapshot() {
    let reason = null;
    if (!this.#online) {
      reason = 'offline';
    } else if (this.#hidden || this.#manualBackground) {
      reason = 'background';
    }
    return Object.freeze({
      profile: this.#profile,
      hidden: this.#hidden,
      manualBackground: this.#manualBackground,
      online: this.#online,
      allowsWarm: !reason,
      reason,
      changes: this.#changes,
    });
  }

  #notify() {
    this.#changes++;
    const state = this.snapshot();
    for (const fn of this.#listeners) {
      fn(state);
    }
  }

  setProfile(value) {
    wireProfile(value);
    if (value !== this.#profile) {
      this.#profile = value;
      this.#notify();
    }
  }

  background(value) {
    const next = Boolean(value);
    if (next !== this.#manualBackground) {
      this.#manualBackground = next;
      this.#notify();
    }
  }

  observeBrowser(hidden, online) {
    if (hidden !== this.#hidden || online !== this.#online) {
      this.#hidden = Boolean(hidden);
      this.#online = Boolean(online);
      this.#notify();
    }
  }

  listen(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  bind(page, host) {
    const refresh = () => this.observeBrowser(page.hidden, host.navigator.onLine);
    page.addEventListener('visibilitychange', refresh);
    host.addEventListener('online', refresh);
    host.addEventListener('offline', refresh);
    refresh();
    return () => {
      page.removeEventListener('visibilitychange', refresh);
      host.removeEventListener('online', refresh);
      host.removeEventListener('offline', refresh);
    };
  }
}
