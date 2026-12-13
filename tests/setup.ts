// Never let a developer's production Supabase service-role environment leak
// into tests that intentionally use in-memory stores. Tests for the private
// adapter must opt in with explicit per-test stubs.
delete process.env.QORVYNA_SUPABASE_REST_URL;
delete process.env.QORVYNA_SUPABASE_SERVICE_ROLE_KEY;

// Node 26 disables its own global localStorage unless started with a special
// file flag. Browser component tests run in jsdom; provide deterministic
// per-test-process storage when jsdom's opaque-origin implementation omits it.
if (typeof window !== "undefined" && typeof window.localStorage === "undefined") {
  const entries = new Map<string, string>();
  const storage: Storage = {
    get length() { return entries.size; },
    clear() { entries.clear(); },
    getItem(key) { return entries.get(String(key)) ?? null; },
    key(index) { return [...entries.keys()][index] ?? null; },
    removeItem(key) { entries.delete(String(key)); },
    setItem(key, value) { entries.set(String(key), String(value)); },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
}
