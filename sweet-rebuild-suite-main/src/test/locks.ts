/**
 * A Web Locks manager for tests (jsdom has none): what the bill form's copies need of navigator.locks (src/utils/
 * billCopies.ts). Renders in one test share it, as tabs of one browser share the real one: a form still mounted holds
 * its copy's lock, as a tab open, hidden or asleep does; an unmounted one has let it go, as a closed tab has.
 */
type Grant = { name: string; mode: "exclusive" };
type Callback = (lock: Grant | null) => unknown;

export class TestLocks {
  private held = new Set<string>();
  private waiting = new Map<string, Array<() => void>>();

  request(name: string, a: Callback | { ifAvailable?: boolean; signal?: AbortSignal }, b?: Callback): Promise<unknown> {
    const options = typeof a === "function" ? {} : a;
    const callback = (typeof a === "function" ? a : b) as Callback;
    const aborted = () => Object.assign(new Error("The request was aborted."), { name: "AbortError" });
    if (options.signal?.aborted) return Promise.reject(aborted());
    if (this.held.has(name)) {
      if (options.ifAvailable) return Promise.resolve().then(() => callback(null));
      return new Promise((resolve, reject) => {
        const queue = this.waiting.get(name) ?? [];
        const turn = () => { options.signal?.removeEventListener("abort", onAbort); this.run(name, callback).then(resolve, reject); };
        // As the browser does: a request still waiting when its signal aborts leaves the queue, rejected.
        const onAbort = () => {
          const left = this.waiting.get(name) ?? [];
          const at = left.indexOf(turn);
          if (at >= 0) left.splice(at, 1);
          reject(aborted());
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        queue.push(turn);
        this.waiting.set(name, queue);
      });
    }
    return this.run(name, callback);
  }

  // As the browser does: the callback runs a moment later, and the lock goes as soon as the promise it returned settles.
  private run(name: string, callback: Callback): Promise<unknown> {
    this.held.add(name);
    return new Promise((resolve, reject) => {
      queueMicrotask(() => {
        let result: unknown;
        try {
          result = callback({ name, mode: "exclusive" });
        } catch (e) {
          this.free(name);
          reject(e);
          return;
        }
        Promise.resolve(result).then((v) => { this.free(name); resolve(v); }, (e) => { this.free(name); reject(e); });
      });
    });
  }

  private free(name: string) {
    this.held.delete(name);
    this.waiting.get(name)?.shift()?.();
  }

  query() {
    return Promise.resolve().then(() => ({ held: [...this.held].map((name) => ({ name, mode: "exclusive" as const, clientId: "test" })), pending: [] }));
  }

  /** Everything let go, between tests. */
  reset() {
    this.held.clear();
    this.waiting.clear();
  }
}

export const testLocks = new TestLocks();
