import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const requireFromCandidate = createRequire(new URL('../package.json', import.meta.url));
const ts = requireFromCandidate('typescript');
export const WORK = fileURLToPath(new URL('../', import.meta.url));

let activeRuntime;
export const React = {
  useState: (...args) => activeRuntime.useState(...args),
  useRef: (...args) => activeRuntime.useRef(...args),
  useEffect: (...args) => activeRuntime.useEffect(...args),
  useCallback: (...args) => activeRuntime.useCallback(...args),
  useMemo: (...args) => activeRuntime.useMemo(...args),
  Suspense: Symbol('Suspense'),
  Fragment: Symbol('Fragment'),
};
export const jsxRuntime = {
  Fragment: React.Fragment,
  jsx: (type, props, key) => ({ type, props: props || {}, key }),
  jsxs: (type, props, key) => ({ type, props: props || {}, key }),
};

const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
export function createRuntime() {
  const states = [], refs = [], callbacks = [], memos = [], effects = [];
  let stateCursor = 0, refCursor = 0, callbackCursor = 0, memoCursor = 0, effectCursor = 0;
  let pendingEffects = [], mounted = true;
  const lateStateCalls = [];
  const runtime = {
    states, refs, lateStateCalls,
    useState(initial) {
      const index = stateCursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], (next) => {
        if (!mounted) { lateStateCalls.push(next); return; }
        states[index] = typeof next === 'function' ? next(states[index]) : next;
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useCallback(fn, deps) {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || !sameDeps(previous.deps, deps)) callbacks[index] = { fn, deps };
      return callbacks[index].fn;
    },
    useMemo(factory, deps) {
      const index = memoCursor++;
      const previous = memos[index];
      if (!previous || !sameDeps(previous.deps, deps)) memos[index] = { value: factory(), deps };
      return memos[index].value;
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const previous = effects[index];
      if (!previous || !deps || !sameDeps(previous.deps, deps)) {
        effects[index] = { ...previous, deps };
        pendingEffects.push({ index, fn });
      }
    },
    render(component, props = {}) {
      activeRuntime = runtime;
      stateCursor = refCursor = callbackCursor = memoCursor = effectCursor = 0;
      try { return component(props); } finally { activeRuntime = undefined; }
    },
    async flushEffects() {
      const queued = pendingEffects;
      pendingEffects = [];
      for (const { index, fn } of queued) {
        if (typeof effects[index]?.cleanup === 'function') effects[index].cleanup();
        const cleanup = await fn();
        effects[index] = { ...effects[index], cleanup };
      }
    },
    unmount() {
      if (!mounted) return;
      // Run payment cleanup while the component is still considered mounted;
      // then any late async setState is recorded as a violation.
      for (const effect of effects) {
        if (typeof effect?.cleanup === 'function') effect.cleanup();
      }
      mounted = false;
    },
  };
  return runtime;
}

export class FakeClock {
  constructor() { this.now = 0; this.sequence = 0; this.timers = new Map(); }
  setTimeout = (fn, ms = 0, ...args) => {
    const id = ++this.sequence;
    this.timers.set(id, { id, fn, args, at: this.now + Math.max(0, Number(ms) || 0), ms: Number(ms) || 0, cleared: false, type: 'timeout' });
    return id;
  };
  clearTimeout = (id) => {
    const timer = this.timers.get(id);
    if (timer) timer.cleared = true;
    this.timers.delete(id);
  };
  setInterval = (fn, ms = 0, ...args) => {
    const id = this.setTimeout(fn, ms, ...args);
    this.timers.get(id).type = 'interval';
    return id;
  };
  clearInterval = this.clearTimeout;
  one(ms, type = 'timeout') {
    const found = [...this.timers.values()].filter((timer) => timer.ms === ms && timer.type === type);
    if (found.length !== 1) throw new Error(`Expected one ${type} ${ms}ms timer; found ${found.length}`);
    return found[0];
  }
  async flush() {
    for (let index = 0; index < 12; index += 1) await new Promise(setImmediate);
  }
  async advance(ms) {
    const target = this.now + ms;
    for (let steps = 0; steps < 1000; steps += 1) {
      const next = [...this.timers.values()].filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      this.now = next.at;
      if (next.type === 'interval') next.at = this.now + next.ms;
      else this.timers.delete(next.id);
      next.fn(...next.args);
      await this.flush();
    }
    this.now = target;
    await this.flush();
  }
}

export function fakeDate(clock) {
  return class MockDate extends Date {
    static now() { return clock.now; }
  };
}

export function loadTsModule(relativePath, mocks = {}, globals = {}) {
  const filename = `${WORK}${relativePath}`;
  const source = readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  const localRequire = (id) => {
    if (id in mocks) return mocks[id];
    throw new Error(`Unexpected require in ${relativePath}: ${id}`);
  };
  const context = {
    AbortController, AbortSignal, URL, URLSearchParams, Buffer,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    process: { env: {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    ...globals,
  };
  const wrapper = vm.runInNewContext(`(function (exports, require, module) { ${output}\n })`, context, { filename });
  wrapper(module.exports, localRequire, module);
  return module.exports;
}

export function findNodes(tree, predicate, matches = []) {
  if (!tree || typeof tree !== 'object') return matches;
  if (predicate(tree)) matches.push(tree);
  const children = tree.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) findNodes(child, predicate, matches);
  return matches;
}
export function findNode(tree, predicate) { return findNodes(tree, predicate)[0] || null; }
export function textOf(tree) {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return '';
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (Array.isArray(tree)) return tree.map(textOf).join(' ');
  return textOf(tree.props?.children);
}
export function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}
export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
