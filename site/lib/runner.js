import { processImage } from './process.js';

const WORKER_URL = new URL('../workers/adjust.worker.js', import.meta.url);
const WORKER_START_TIMEOUT_MS = 5000;

export class CancelError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelError';
  }
}

/** Parallel jobs for this device: cores - 1, between 1 and 4, at most 2 on phones and low-memory devices. */
export function poolSize() {
  const cores = navigator.hardwareConcurrency || 2;
  const mobile = navigator.userAgentData?.mobile ?? /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const lowMemory = navigator.deviceMemory !== undefined && navigator.deviceMemory <= 4;
  const size = Math.max(1, Math.min(4, cores - 1));
  return mobile || lowMemory ? Math.min(size, 2) : size;
}

/**
 * Worker pool when workers can run WebGL2 on OffscreenCanvas, else one job at a time on the main thread.
 * Both expose run(job, onStart), cancel(), size and kind.
 */
export async function createRunner() {
  return (await WorkerPool.create(WORKER_URL, poolSize())) ?? new MainThreadRunner();
}

class WorkerPool {
  kind = 'workers';
  #url;
  #idle = [];
  #queue = [];
  #tasks = new Map();

  /** Resolves null when module workers or WebGL2 in workers are missing. */
  static create(url, size) {
    return new Promise((resolve) => {
      const first = new Worker(url, { type: 'module' });
      const finish = (ok) => {
        clearTimeout(timer);
        first.onmessage = null;
        first.onerror = null;
        if (ok) {
          resolve(new WorkerPool(url, size, first));
        } else {
          first.terminate();
          resolve(null);
        }
      };
      const timer = setTimeout(() => finish(false), WORKER_START_TIMEOUT_MS);
      first.onmessage = ({ data }) => finish(data?.type === 'ready' && data.webgl === true);
      first.onerror = (event) => {
        event.preventDefault();
        finish(false);
      };
    });
  }

  constructor(url, size, first) {
    this.#url = url;
    this.size = size;
    this.#adopt(first);
    for (let i = 1; i < size; i++) this.#adopt(new Worker(url, { type: 'module' }));
  }

  run(job, onStart) {
    return new Promise((resolve, reject) => {
      this.#queue.push({ job, onStart, resolve, reject });
      this.#pump();
    });
  }

  /** Rejects every job that has not started; running jobs finish. */
  cancel() {
    for (const task of this.#queue.splice(0)) task.reject(new CancelError());
  }

  #adopt(worker) {
    worker.onmessage = ({ data }) => this.#onMessage(worker, data);
    worker.onerror = (event) => {
      event.preventDefault();
      this.#onCrash(worker, event.message);
    };
    this.#idle.push(worker);
  }

  #pump() {
    while (this.#idle.length && this.#queue.length) {
      const worker = this.#idle.pop();
      const task = this.#queue.shift();
      this.#tasks.set(worker, task);
      task.onStart?.();
      worker.postMessage(task.job);
    }
  }

  #onMessage(worker, data) {
    if (data?.type === 'ready') return;
    const task = this.#tasks.get(worker);
    this.#tasks.delete(worker);
    this.#idle.push(worker);
    if (data.ok) task?.resolve(data);
    else task?.reject(new Error(data.error));
    this.#pump();
  }

  #onCrash(worker, message) {
    const task = this.#tasks.get(worker);
    this.#tasks.delete(worker);
    this.#idle = this.#idle.filter((w) => w !== worker);
    worker.terminate();
    task?.reject(new Error(`processing stopped: ${message || 'the worker crashed, possibly out of memory'}`));
    this.#adopt(new Worker(this.#url, { type: 'module' }));
    this.#pump();
  }
}

class MainThreadRunner {
  kind = 'main thread';
  size = 1;
  #queue = [];
  #busy = false;

  run(job, onStart) {
    return new Promise((resolve, reject) => {
      this.#queue.push({ job, onStart, resolve, reject });
      this.#next();
    });
  }

  cancel() {
    for (const task of this.#queue.splice(0)) task.reject(new CancelError());
  }

  async #next() {
    if (this.#busy || !this.#queue.length) return;
    const task = this.#queue.shift();
    this.#busy = true;
    task.onStart?.();
    try {
      const { file, params, options } = task.job;
      task.resolve(await processImage(file, params, options, () => document.createElement('canvas')));
    } catch (e) {
      task.reject(e);
    } finally {
      this.#busy = false;
      this.#next();
    }
  }
}
