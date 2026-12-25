package com.example.morsor.search;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** Items carrying an IMDb title id link to its IMDb page. */
class ImdbItemUrlTest {

    private static final String WATCHLIST = """
            { "id": "imdb-watchlist", "name": "IMDB: Watchlist", "shortName": "IMDB Watchlist",
              "items": [
                { "movie": { "title": "The Butcher", "display-title": "The Butcher (1970)", "imdbId": "tt0064106", "year": "1970" } },
                { "movie": { "title": "Unknown", "imdbId": "not-an-id" } },
                { "movie": { "title": "No id" } }
              ] }
            """;

    @Test
    void imdbIdGivesTheImdbPageAsItemUrl() throws Exception {
        List<SearchResult> results = CollectionToSearchResultMapper.mapRootToSearchResults(new ObjectMapper().readTree(WATCHLIST));

        assertThat(results).extracting(SearchResult::title).containsExactly("The Butcher (1970)", "Unknown", "No id");
        assertThat(results).extracting(SearchResult::itemUrl)
                .containsExactly("https://www.imdb.com/title/tt0064106/", null, null);
        assertThat(results.get(0).extraFields()).containsEntry("imdbId", "tt0064106");
    }
}
