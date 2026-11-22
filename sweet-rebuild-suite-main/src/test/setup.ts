import "@testing-library/jest-dom";
import { afterEach as afterEachTest } from "vitest";
import { testLocks } from "./locks";

// Node 25 has a localStorage global of its own (Web Storage, working only
// with --localstorage-file) that shadows jsdom's, so its methods are missing.
// CI's Node 20 never takes this branch.
if (typeof window !== "undefined" && typeof globalThis.localStorage?.setItem !== "function") {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() { return store.size; },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    },
  });
}

// A test file may opt into `// @vitest-environment node` (rendering a real
// PDF does); there is no window to patch then.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}

// React Router's data routers build a Request per navigation with an AbortSignal from jsdom, which the Request that
// Node provides here refuses ("Expected signal to be an instance of AbortSignal"): every navigation then failed. Such
// a Request is made without the signal; no test aborts one.
if (typeof window !== "undefined" && typeof globalThis.Request === "function") {
  const NativeRequest = globalThis.Request;
  globalThis.Request = new Proxy(NativeRequest, {
    construct(target, args: [RequestInfo | URL, RequestInit?], newTarget) {
      const [input, init] = args;
      try {
        return Reflect.construct(target, args, newTarget);
      } catch (error) {
        if (!init?.signal) throw error;
        const { signal: _ignored, ...rest } = init;
        return Reflect.construct(target, [input, rest], newTarget);
      }
    },
  });
}

// Web Locks (jsdom has none), which the bill form's device copies use to know a live form from a closed one (the save
// key's root fix, src/utils/billCopies.ts). A test about a browser without them removes it.
if (typeof navigator !== "undefined" && !("locks" in navigator)) {
  Object.defineProperty(navigator, "locks", { configurable: true, value: testLocks });
  afterEachTest(() => testLocks.reset());
}
