package com.example.morsor.search;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

class SearchDataServiceTest {

    @TempDir
    Path tempDir;

    @Test
    void reloadContinuesWhenOneTroveFailsAndLoadsRemainingTroves() throws Exception {
        Files.writeString(tempDir.resolve("alpha.json"), """
                {
                  "id": "alpha",
                  "shortName": "Alpha",
                  "titles": ["Alpha title"]
                }
                """);
        Files.writeString(tempDir.resolve("broken.json"), """
                { this-is-not-valid-json
                """);
        Files.writeString(tempDir.resolve("beta.json"), """
                {
                  "id": "beta",
                  "shortName": "Beta",
                  "titles": ["Beta title"]
                }
                """);

        SearchDataService service = new SearchDataService(
                new PathMatchingResourcePatternResolver(),
                new ObjectMapper(),
                new MockEnvironment(),
                new LanguageCodeLookup()
        );
        ReflectionTestUtils.setField(service, "troveSourceSpec", "file:" + tempDir.toAbsolutePath() + "/*.json");
        ReflectionTestUtils.setField(service, "onlyTroveIds", "");
        ReflectionTestUtils.setField(service, "excludeTroveIds", "");

        service.reloadData();

        Set<String> loadedIds = service.getTroveOptions().stream()
                .map(TroveOption::id)
                .collect(Collectors.toSet());

        assertThat(loadedIds).containsExactlyInAnyOrder("alpha", "beta");
        assertThat(loadedIds).doesNotContain("broken");
        assertThat(service.search(null, "*")).isNotEmpty();
    }

    /**
     * Duplicate detection must be symmetric: "Jacob's Ladder (1990)" in the primary trove
     * should match "Jacob's Ladder" in the compare trove, even though the compare item
     * lacks the year token. Previously the year token was a MUST clause that hard-excluded
     * the compare item.
     */
    @Test
    void duplicatesFoundWhenPrimaryHasYearSuffixAndCompareDoesNot() throws Exception {
        Files.writeString(tempDir.resolve("imdb.json"), """
                {
                  "id": "imdb",
                  "shortName": "IMDB",
                  "titles": ["Jacob's Ladder (1990)"]
                }
                """);
        Files.writeString(tempDir.resolve("movies.json"), """
                {
                  "id": "movies",
                  "shortName": "Movies",
                  "titles": ["Jacob's Ladder"]
                }
                """);

        SearchDataService service = new SearchDataService(
                new PathMatchingResourcePatternResolver(),
                new ObjectMapper(),
                new MockEnvironment(),
                new LanguageCodeLookup()
        );
        ReflectionTestUtils.setField(service, "troveSourceSpec", "file:" + tempDir.toAbsolutePath() + "/*.json");
        ReflectionTestUtils.setField(service, "onlyTroveIds", "");
        ReflectionTestUtils.setField(service, "excludeTroveIds", "");
        service.reloadData();

        // Primary = imdb (has year), compare = movies (no year) — this direction previously failed.
        List<DuplicateMatchRow> imdbPrimary = service.searchDuplicates("imdb", Set.of("movies"), "", 5);
        assertThat(imdbPrimary)
                .as("primary=imdb(year), compare=movies(no year) should find a duplicate")
                .isNotEmpty();
        assertThat(imdbPrimary.get(0).primary().title()).isEqualTo("Jacob's Ladder (1990)");
        assertThat(imdbPrimary.get(0).matches().get(0).result().title()).isEqualTo("Jacob's Ladder");

        // Reverse direction should also work.
        List<DuplicateMatchRow> moviesPrimary = service.searchDuplicates("movies", Set.of("imdb"), "", 5);
        assertThat(moviesPrimary)
                .as("primary=movies(no year), compare=imdb(year) should find a duplicate")
                .isNotEmpty();
        assertThat(moviesPrimary.get(0).primary().title()).isEqualTo("Jacob's Ladder");
        assertThat(moviesPrimary.get(0).matches().get(0).result().title()).isEqualTo("Jacob's Ladder (1990)");
    }

    /**
     * Recall for uniques: a same-year title that differs only by word order and a small extra token
     * (e.g. a sequence number) must be recognized as a duplicate, not reported as unique, and the
     * matching compare item must be returned. Regression for "007 James Bond 17 - Goldeneye (1995)"
     * vs "James Bond 007 - GoldenEye (1995)".
     */
    @Test
    void duplicatesFoundWhenTitlesDifferByWordOrderAndExtraToken() throws Exception {
        Files.writeString(tempDir.resolve("lostmovies.json"), """
                {
                  "id": "lostmovies",
                  "shortName": "Lost Movies",
                  "titles": ["007 James Bond 17 - Goldeneye (1995)"]
                }
                """);
        Files.writeString(tempDir.resolve("movies.json"), """
                {
                  "id": "movies",
                  "shortName": "Movies",
                  "titles": ["James Bond 007 - GoldenEye (1995)"]
                }
                """);

        SearchDataService service = new SearchDataService(
                new PathMatchingResourcePatternResolver(),
                new ObjectMapper(),
                new MockEnvironment(),
                new LanguageCodeLookup()
        );
        ReflectionTestUtils.setField(service, "troveSourceSpec", "file:" + tempDir.toAbsolutePath() + "/*.json");
        ReflectionTestUtils.setField(service, "onlyTroveIds", "");
        ReflectionTestUtils.setField(service, "excludeTroveIds", "");
        service.reloadData();

        List<DuplicateMatchRow> dups = service.searchDuplicates("lostmovies", Set.of("movies"), "", 5);
        assertThat(dups)
                .as("reordered title with extra token should be detected as a duplicate")
                .isNotEmpty();
        assertThat(dups.get(0).primary().title()).isEqualTo("007 James Bond 17 - Goldeneye (1995)");
        assertThat(dups.get(0).matches().get(0).result().title()).isEqualTo("James Bond 007 - GoldenEye (1995)");

        List<UniqueResult> uniques = service.searchUniques("lostmovies", Set.of("movies"), "");
        assertThat(uniques)
                .as("the GoldenEye item is a duplicate, so it must not be reported as unique")
                .noneMatch(u -> u.item() != null
                        && "007 James Bond 17 - Goldeneye (1995)".equals(u.item().title()));
    }

    /**
     * The plain-text search endpoint (used by the Dups compare-trove "matches" dropdown) must
     * apply the same indeterminate-year heuristic as duplicate detection: a query with a trailing
     * "(YYYY)" should still match a candidate title that has no year of its own. Regression for
     * "Fringe (2008)" not matching a compare-trove item titled "Fringe".
     */
    @Test
    void searchWithYearSuffixMatchesTitleWithNoYear() throws Exception {
        Files.writeString(tempDir.resolve("primary.json"), """
                {
                  "id": "primary",
                  "shortName": "Primary",
                  "titles": ["Fringe (2008)"]
                }
                """);
        Files.writeString(tempDir.resolve("compare.json"), """
                {
                  "id": "compare",
                  "shortName": "Compare",
                  "titles": ["Fringe", "Fringe (1996)"]
                }
                """);

        SearchDataService service = new SearchDataService(
                new PathMatchingResourcePatternResolver(),
                new ObjectMapper(),
                new MockEnvironment(),
                new LanguageCodeLookup()
        );
        ReflectionTestUtils.setField(service, "troveSourceSpec", "file:" + tempDir.toAbsolutePath() + "/*.json");
        ReflectionTestUtils.setField(service, "onlyTroveIds", "");
        ReflectionTestUtils.setField(service, "excludeTroveIds", "");
        service.reloadData();

        List<ScoredSearchResult> results = service.search(List.of("primary", "compare"), "Fringe (2008)");
        assertThat(results)
                .as("indeterminate-year title should match a query with an explicit year")
                .extracting(sr -> sr.result().title())
                .contains("Fringe (2008)", "Fringe")
                .doesNotContain("Fringe (1996)");
    }

    @Test
    void duplicateRerankPlacesExactMatchesBeforeYearSuffixOnlyMatches() throws Exception {
        SearchDataService service = new SearchDataService(
                new PathMatchingResourcePatternResolver(),
                new ObjectMapper(),
                new MockEnvironment(),
                new LanguageCodeLookup()
        );

        SearchResult exactPrimary = new SearchResult(
                "1", null, "Alpha !!! @@ (2001)", "Alpha !!! @@ (2001)", "Trove", "trove", false,
                null, null, null, List.of(), null, null
        );
        SearchResult exactMatch = new SearchResult(
                "2", null, "alpha (2001)", "alpha (2001)", "Compare", "compare", false,
                null, null, null, List.of(), null, null
        );
        SearchResult yearPrimary = new SearchResult(
                "3", null, "Beta :: Cut", "Beta :: Cut", "Trove", "trove", false,
                null, null, null, List.of(), null, null
        );
        SearchResult yearMatch = new SearchResult(
                "4", null, "Beta Cut (2001)", "Beta Cut (2001)", "Compare", "compare", false,
                null, null, null, List.of(), null, null
        );
        SearchResult otherPrimary = new SearchResult(
                "5", null, "Gamma", "Gamma", "Trove", "trove", false,
                null, null, null, List.of(), null, null
        );
        SearchResult otherMatch = new SearchResult(
                "6", null, "Different", "Different", "Compare", "compare", false,
                null, null, null, List.of(), null, null
        );

        List<DuplicateMatchRow> rows = List.of(
                new DuplicateMatchRow(exactPrimary, List.of(new ScoredSearchResult(exactMatch, 1.0))),
                new DuplicateMatchRow(yearPrimary, List.of(new ScoredSearchResult(yearMatch, 1.0))),
                new DuplicateMatchRow(otherPrimary, List.of(new ScoredSearchResult(otherMatch, 1.0)))
        );

        Method rerank = SearchDataService.class.getDeclaredMethod("rerankDuplicateRows", List.class);
        rerank.setAccessible(true);
        @SuppressWarnings("unchecked")
        List<DuplicateMatchRow> reranked = (List<DuplicateMatchRow>) rerank.invoke(null, rows);

        assertThat(reranked).extracting(r -> r.primary().title())
                .containsExactly("Alpha !!! @@ (2001)", "Beta :: Cut", "Gamma");
        assertThat(reranked).extracting(DuplicateMatchRow::rerank)
                .containsExactly("1.1", "2.1", "9.1");
    }
}
