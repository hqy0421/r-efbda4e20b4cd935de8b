import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const work = fileURLToPath(new URL('../.browser-work/', import.meta.url));

export async function until(task, name, timeout = 10000) {
  const limit = performance.now() + timeout;
  let last;
  while (performance.now() < limit) {
    try {
      const value = await task();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await wait(35);
  }
  throw new Error('Timed out: ' + name + (last ? ' (' + last.message + ')' : ''));
}

async function binary() {
  const options = [
    process.env.CHROMIUM,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const candidate of options) {
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }
  throw new Error('Set CHROMIUM to the path to your local Chromium browser.');
}

export async function chromium() {
  const exe = await binary();
  await mkdir(work, { recursive: true });
  const profile = await mkdtemp(join(work, 'profile-'));
  const child = spawn(exe, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--window-size=1200,1000',
    'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let error = '';
  child.stderr.on('data', part => { error = (error + part.toString()).slice(-6000); });
  child.on('error', failure => { error += failure.message; });
  let connection;
  const close = async () => {
    connection?.close();
    if (child.exitCode === null && child.pid) {
      child.kill();
      await until(() => child.exitCode !== null || child.signalCode !== null, 'Chromium exit', 2500)
        .catch(() => {});
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      .catch(failure => console.warn('Temporary profile cleanup: ' + failure.message));
  };
  try {
    const port = await until(async () => {
      if (child.exitCode !== null) throw new Error(error);
      const raw = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
      return Number(raw.trim().split(/\r?\n/)[0]);
    }, 'local Chrome DevTools port');
    const endpoint = 'http://127.0.0.1:' + port;
    const version = await fetch(endpoint + '/json/version').then(res => res.json());
    const targets = await fetch(endpoint + '/json/list').then(res => res.json());
    connection = await channel(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    return { ...connection, close, version };
  } catch (failure) {
    await close();
    throw new Error(failure.message + '\n' + error);
  }
}

async function channel(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method) {
      events.push(message);
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.error) {
      request.reject(new Error(message.error.message));
    } else {
      request.resolve(message.result);
    }
  });
  function call(method, params = {}) {
    const request = ++id;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(request);
        reject(new Error('No reply to ' + method));
      }, 8000);
      pending.set(request, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id: request, method, params }));
    });
  }
  function close() {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('Browser connection closed'));
    }
    pending.clear();
    socket.close();
  }
  async function evaluate(expression) {
    const response = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    }
    return response.result.value;
  }
  return { call, evaluate, events, close };
}

export async function saveEvidence(evidence) {
  const path = process.env.WARMROUTE_BROWSER_OUTPUT ||
    fileURLToPath(new URL('../.browser-result.json', import.meta.url));
  await writeFile(path, JSON.stringify(evidence, null, 2) + '\n');
}
