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

  request(name: string, a: Callback | { ifAvailable?: boolean }, b?: Callback): Promise<unknown> {
    const options = typeof a === "function" ? {} : a;
    const callback = (typeof a === "function" ? a : b) as Callback;
    if (this.held.has(name)) {
      if (options.ifAvailable) return Promise.resolve().then(() => callback(null));
      return new Promise((resolve, reject) => {
        const queue = this.waiting.get(name) ?? [];
        queue.push(() => { this.run(name, callback).then(resolve, reject); });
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
