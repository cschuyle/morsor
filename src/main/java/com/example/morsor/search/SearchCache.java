package com.example.morsor.search;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Server-side cache for search/duplicates/uniques full result sets.
 * Key = query params (no page/size). Value = full list. Pagination = slice the cached list.
 * TTL and max memory are configurable via morsor.cache.ttl-minutes and morsor.cache.max-bytes.
 */
@Component
public class SearchCache {

    /** Rough estimate per item (search result, duplicate row, or unique result) for memory cap. */
    private static final long ESTIMATED_BYTES_PER_ITEM = 1024;

    private final long ttlMs;
    private final long maxBytes;
    private final ConcurrentHashMap<String, Entry> cache = new ConcurrentHashMap<>();
    private long totalBytes;

    /** Trove scope meaning "drawn from every trove": invalidated by a change to any trove. */
    private static final java.util.Set<String> ALL_TROVES = java.util.Set.of();

    public SearchCache(
            @Value("${morsor.cache.ttl-minutes:720}") int ttlMinutes,
            @Value("${morsor.cache.max-bytes:1073741824}") long maxBytes) {
        this.ttlMs = (long) ttlMinutes * 60 * 1000;
        this.maxBytes = maxBytes > 0 ? maxBytes : 1073741824L;
    }

    /**
     * @return result with data and whether it was cached (false if cache memory limit would be exceeded)
     */
    public <T> CacheResult<T> getOrCompute(String key, java.util.function.Supplier<List<T>> supplier) {
        return getOrCompute(key, ALL_TROVES, supplier);
    }

    /**
     * As {@link #getOrCompute(String, java.util.function.Supplier)}, for a result drawn only from
     * {@code troveIds} (empty: from every trove), so {@link #invalidateTrove} can keep it when
     * another trove changes.
     */
    public <T> CacheResult<T> getOrCompute(
            String key, java.util.Collection<String> troveIds, java.util.function.Supplier<List<T>> supplier) {
        long now = System.currentTimeMillis();
        Entry entry = cache.get(key);
        if (entry != null && now < entry.expiryAt) {
            @SuppressWarnings("unchecked")
            List<T> data = (List<T>) entry.data;
            return new CacheResult<>(data, true);
        }
        List<T> data = supplier.get();
        long estimatedBytes = estimateSize(data);
        synchronized (this) {
            evictExpired(now);
            if (totalBytes + estimatedBytes > this.maxBytes) {
                return new CacheResult<>(data, false);
            }
            cache.put(key, new Entry(data, now + ttlMs, estimatedBytes, troveScope(troveIds)));
            totalBytes += estimatedBytes;
        }
        return new CacheResult<>(data, true);
    }

    /**
     * Get or compute a dup+uniques pair under one key so that dups and uniques requests share the same computation.
     *
     * @return result with the pair and whether it was cached
     */
    public DupUniqCacheResult getOrComputeDupUniq(String key, java.util.function.Supplier<DupUniqPair> supplier) {
        return getOrComputeDupUniq(key, ALL_TROVES, supplier);
    }

    /** As {@link #getOrComputeDupUniq(String, java.util.function.Supplier)}, scoped to {@code troveIds} (empty: every trove). */
    public DupUniqCacheResult getOrComputeDupUniq(
            String key, java.util.Collection<String> troveIds, java.util.function.Supplier<DupUniqPair> supplier) {
        long now = System.currentTimeMillis();
        Entry entry = cache.get(key);
        if (entry != null && now < entry.expiryAt) {
            DupUniqPair data = (DupUniqPair) entry.data;
            return new DupUniqCacheResult(data, true);
        }
        DupUniqPair data = supplier.get();
        long estimatedBytes = estimateSize(data.duplicates()) + estimateSize(data.uniques());
        synchronized (this) {
            evictExpired(now);
            if (totalBytes + estimatedBytes > this.maxBytes) {
                return new DupUniqCacheResult(data, false);
            }
            cache.put(key, new Entry(data, now + ttlMs, estimatedBytes, troveScope(troveIds)));
            totalBytes += estimatedBytes;
        }
        return new DupUniqCacheResult(data, true);
    }

    /**
     * Get or compute a single non-list value (e.g. aggregate counts derived from a result set),
     * sharing the same TTL/memory-cap machinery as {@link #getOrCompute}.
     *
     * @return result with the value and whether it was cached (false if cache memory limit would be exceeded)
     */
    public <T> SingleCacheResult<T> getOrComputeSingle(
            String key, java.util.function.Supplier<T> supplier, java.util.function.ToLongFunction<T> sizeEstimator) {
        return getOrComputeSingle(key, ALL_TROVES, supplier, sizeEstimator);
    }

    /** As {@link #getOrComputeSingle(String, java.util.function.Supplier, java.util.function.ToLongFunction)}, scoped to {@code troveIds} (empty: every trove). */
    public <T> SingleCacheResult<T> getOrComputeSingle(
            String key,
            java.util.Collection<String> troveIds,
            java.util.function.Supplier<T> supplier,
            java.util.function.ToLongFunction<T> sizeEstimator) {
        long now = System.currentTimeMillis();
        Entry entry = cache.get(key);
        if (entry != null && now < entry.expiryAt) {
            @SuppressWarnings("unchecked")
            T data = (T) entry.data;
            return new SingleCacheResult<>(data, true);
        }
        T data = supplier.get();
        long estimatedBytes = sizeEstimator.applyAsLong(data);
        synchronized (this) {
            evictExpired(now);
            if (totalBytes + estimatedBytes > this.maxBytes) {
                return new SingleCacheResult<>(data, false);
            }
            cache.put(key, new Entry(data, now + ttlMs, estimatedBytes, troveScope(troveIds)));
            totalBytes += estimatedBytes;
        }
        return new SingleCacheResult<>(data, true);
    }

    private void evictExpired(long now) {
        cache.entrySet().removeIf(e -> {
            Entry ent = e.getValue();
            if (now >= ent.expiryAt) {
                totalBytes -= ent.estimatedBytes;
                return true;
            }
            return false;
        });
    }

    private static long estimateSize(List<?> list) {
        if (list == null) {
            return 0;
        }
        return (long) list.size() * ESTIMATED_BYTES_PER_ITEM;
    }

    /** Snapshot of cache size for status/health. */
    public record CacheStats(int entryCount, long estimatedBytes) {}

    public CacheStats getStats() {
        synchronized (this) {
            return new CacheStats(cache.size(), totalBytes);
        }
    }

    private static java.util.Set<String> troveScope(java.util.Collection<String> troveIds) {
        if (troveIds == null || troveIds.isEmpty()) {
            return ALL_TROVES;
        }
        return troveIds.stream()
                .filter(t -> t != null && !t.isBlank())
                .map(String::trim)
                .collect(java.util.stream.Collectors.toUnmodifiableSet());
    }

    /**
     * Remove entries whose results may include {@code troveId}: those scoped to it, and those drawn
     * from every trove. Entries scoped only to other troves are kept.
     */
    public void invalidateTrove(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            clear();
            return;
        }
        String id = troveId.trim();
        synchronized (this) {
            cache.entrySet().removeIf(e -> {
                Entry ent = e.getValue();
                if (ent.troveIds.isEmpty() || ent.troveIds.contains(id)) {
                    totalBytes -= ent.estimatedBytes;
                    return true;
                }
                return false;
            });
        }
    }

    /** Remove all entries from the cache. */
    public void clear() {
        synchronized (this) {
            cache.clear();
            totalBytes = 0;
        }
    }

    public record CacheResult<T>(List<T> data, boolean cached) {}

    /** Result for getOrComputeSingle; single value rather than a list. */
    public record SingleCacheResult<T>(T data, boolean cached) {}

    /** Result for getOrComputeDupUniq; pair is the cached or freshly computed dup+uniques. */
    public record DupUniqCacheResult(DupUniqPair pair, boolean cached) {}

    private static class Entry {
        final Object data;
        final long expiryAt;
        final long estimatedBytes;
        /** Troves the data was drawn from; empty means every trove. */
        final java.util.Set<String> troveIds;

        Entry(Object data, long expiryAt, long estimatedBytes, java.util.Set<String> troveIds) {
            this.data = data;
            this.expiryAt = expiryAt;
            this.estimatedBytes = estimatedBytes;
            this.troveIds = troveIds;
        }
    }
}
