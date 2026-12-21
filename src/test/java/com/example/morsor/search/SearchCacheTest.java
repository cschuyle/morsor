package com.example.morsor.search;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

class SearchCacheTest {

    private final SearchCache cache = new SearchCache(60, 1 << 20);

    /** Returns how many times the supplier ran for this lookup (0 = cache hit). */
    private int lookup(String key, List<String> troveIds) {
        AtomicInteger computed = new AtomicInteger();
        cache.getOrCompute(key, troveIds, () -> {
            computed.incrementAndGet();
            return List.of("x");
        });
        return computed.get();
    }

    @Test
    void invalidateTroveDropsEntriesForThatTroveAndAllTroves() {
        lookup("dyn", List.of("dyn"));
        lookup("mixed", List.of("dyn", "movies"));
        lookup("other", List.of("movies"));
        lookup("all", List.of());

        cache.invalidateTrove("dyn");

        assertThat(lookup("dyn", List.of("dyn"))).isEqualTo(1);
        assertThat(lookup("mixed", List.of("dyn", "movies"))).isEqualTo(1);
        assertThat(lookup("all", List.of())).isEqualTo(1);
        assertThat(lookup("other", List.of("movies"))).isZero();
    }

    @Test
    void entriesWithoutTroveScopeAreAlwaysInvalidated() {
        AtomicInteger computed = new AtomicInteger();
        cache.getOrCompute("legacy", () -> List.of("x"));
        cache.invalidateTrove("anything");
        cache.getOrCompute("legacy", () -> {
            computed.incrementAndGet();
            return List.of("x");
        });
        assertThat(computed.get()).isEqualTo(1);
    }
}
