/** Share in-flight reads and short-lived results across cockpit tabs. No background timer. */
export function usageProbeCache<T>(read: (key: string) => Promise<T>, ttlMs = 15_000): (key: string) => Promise<T> {
  const cache = new Map<string, { until: number; value: Promise<T> }>();
  return (key) => {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value.then(structuredClone);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    const entry = { until: Infinity, value: Promise.resolve().then(() => read(key)) };
    cache.set(key, entry);
    void entry.value.then(() => { entry.until = Date.now() + ttlMs; }, () => { cache.delete(key); });
    return entry.value.then(structuredClone);
  };
}
