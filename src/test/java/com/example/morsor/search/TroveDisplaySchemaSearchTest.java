package com.example.morsor.search;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Trove-declared display settings (title field, columns, default filter and sort) applied by the search endpoint. */
class TroveDisplaySchemaSearchTest {

    private static final String MEDS = """
            {
              "id": "meds", "name": "Meds", "shortName": "meds",
              "titleField": "medication",
              "columns": ["dosage", "brand-name", "active", "prescription"],
              "defaultSort": [ { "field": "prescription", "dir": "desc" }, { "field": "brand-name", "dir": "asc" } ],
              "defaultFilter": { "active": true },
              "items": [
                { "med": { "medication": "magnesium", "active": true, "prescription": false } },
                { "med": { "medication": "ezetimibe", "brand-name": "Zetia", "active": true, "prescription": true } },
                { "med": { "medication": "aspirin", "brand-name": "Bayer", "active": false, "prescription": false } },
                { "med": { "medication": "escitalopram", "brand-name": "Lexapro", "active": true, "prescription": true } },
                { "med": { "medication": "metformin", "active": true, "prescription": true } },
                { "med": { "medication": "ashwagandha", "brand-name": "Acme", "active": true, "prescription": false } }
              ]
            }
            """;

    private static final String VINYL = """
            { "id": "vinyl", "name": "Vinyl", "titles": [ "Blind Faith" ] }
            """;

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SearchDataService service = mock(SearchDataService.class);
    private final SearchController controller =
            new SearchController(service, new SearchCache(10, 10_000_000L), objectMapper, null, null);

    private void load(String... troveJsons) throws Exception {
        List<ScoredSearchResult> rows = new ArrayList<>();
        for (String json : troveJsons) {
            JsonNode root = objectMapper.readTree(json);
            TroveDisplaySchema schema = TroveDisplaySchema.fromCollectionNode(root);
            when(service.getTroveDisplaySchema(root.get("id").asText())).thenReturn(schema);
            for (SearchResult r : CollectionToSearchResultMapper.mapRootToSearchResults(root)) {
                rows.add(new ScoredSearchResult(r, 1.0));
            }
        }
        when(service.search(any(), anyString(), any())).thenReturn(rows);
    }

    private SearchResponse search(String sortBy, String sortDir, boolean showAll) {
        return search(sortBy, sortDir, showAll, false);
    }

    private SearchResponse search(String sortBy, String sortDir, boolean showAll, boolean sortIsDefault) {
        return controller.search(null, null, "", null, null, false, 0, 500, sortBy, sortDir, showAll, sortIsDefault);
    }

    private static List<String> titles(SearchResponse r) {
        return r.results().stream().map(rw -> rw.result().title()).toList();
    }

    @Test
    void medsOnlyHidesInactiveAndAppliesDefaultSort() throws Exception {
        load(MEDS);
        SearchResponse r = search(null, null, false);
        // Prescriptions first; within each group brand A→Z, missing brand last.
        assertThat(titles(r)).containsExactly("escitalopram", "ezetimibe", "metformin", "ashwagandha", "magnesium");
        assertThat(r.hiddenByDefaultFilter()).isEqualTo(1L);
        assertThat(r.defaultSortApplied()).isTrue();
        assertThat(r.titleField()).isEqualTo("medication");
        assertThat(r.defaultColumns()).containsExactly("dosage", "brand-name", "active", "prescription");
    }

    @Test
    void showAllReturnsHiddenRows() throws Exception {
        load(MEDS);
        SearchResponse r = search(null, null, true);
        assertThat(titles(r)).hasSize(6).contains("aspirin");
        assertThat(r.hiddenByDefaultFilter()).isZero();
    }

    @Test
    void clientDefaultSortGivesWayToTroveDefaultSort() throws Exception {
        load(MEDS);
        SearchResponse r = search("title", "asc", false, true);
        assertThat(titles(r)).containsExactly("escitalopram", "ezetimibe", "metformin", "ashwagandha", "magnesium");
        assertThat(r.defaultSortApplied()).isTrue();
    }

    @Test
    void pickedSortOverridesDefaultSort() throws Exception {
        load(MEDS);
        SearchResponse r = search("title", "asc", false);
        assertThat(titles(r)).containsExactly("ashwagandha", "escitalopram", "ezetimibe", "magnesium", "metformin");
        assertThat(r.defaultSortApplied()).isFalse();
    }

    @Test
    void earlierPickedColumnBreaksTiesInTheNewSort() throws Exception {
        load(MEDS);
        // Sorted by medication, then by prescription: prescriptions first, each group still A→Z by medication.
        SearchResponse r = search("extra:prescription,title:asc", "desc", false);
        assertThat(titles(r)).containsExactly("escitalopram", "ezetimibe", "metformin", "ashwagandha", "magnesium");
        SearchResponse byBrandThenMed = search("extra:brand-name,title:desc", "asc", true);
        // Brand A→Z, missing brand last; ties (no brand) by medication Z→A.
        assertThat(titles(byBrandThenMed))
                .containsExactly("ashwagandha", "aspirin", "escitalopram", "ezetimibe", "metformin", "magnesium");
    }

    @Test
    void sortChainIgnoresMalformedTieBreakers() throws Exception {
        load(MEDS);
        SearchResponse r = search("title,extra:prescription,bogus:sideways", "asc", false);
        assertThat(titles(r)).containsExactly("ashwagandha", "escitalopram", "ezetimibe", "magnesium", "metformin");
    }

    @Test
    void mixedTrovesIgnoreDisplaySchema() throws Exception {
        load(MEDS, VINYL);
        SearchResponse r = search(null, null, false);
        assertThat(titles(r)).hasSize(7).contains("aspirin", "Blind Faith");
        assertThat(r.hiddenByDefaultFilter()).isNull();
        assertThat(r.defaultSortApplied()).isFalse();
        assertThat(r.titleField()).isNull();
        assertThat(r.defaultColumns()).isNull();
    }
}
