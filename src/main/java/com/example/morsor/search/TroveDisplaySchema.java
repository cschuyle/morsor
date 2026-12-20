package com.example.morsor.search;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Display settings a trove declares at collection level, applied when every row of a result set comes from troves
 * with the same declaration:
 * <ul>
 *   <li>{@code titleField}: item property used as the title (and as the title column's label)</li>
 *   <li>{@code columns}: extra fields shown as list columns, in order</li>
 *   <li>{@code defaultSort}: {@code [{"field", "dir"}]} applied when no sort is requested</li>
 *   <li>{@code defaultFilter}: {@code {field: value}}; rows whose field doesn't equal the value are hidden unless
 *       the request asks for all rows</li>
 * </ul>
 * Each part is null when not declared. {@link #fromCollectionNode} returns null when none is declared.
 */
public record TroveDisplaySchema(
        String titleField,
        List<String> columns,
        List<SortKey> defaultSort,
        Map<String, Object> defaultFilter) {

    public record SortKey(String field, boolean descending) {}

    private static final ObjectMapper MAPPER = new ObjectMapper();

    public static TroveDisplaySchema fromCollectionNode(JsonNode collection) {
        if (collection == null || !collection.isObject()) {
            return null;
        }
        String titleField = nonBlankText(collection.get("titleField"));
        List<String> columns = textList(collection.get("columns"));
        List<SortKey> defaultSort = sortKeys(collection.get("defaultSort"));
        Map<String, Object> defaultFilter = filter(collection.get("defaultFilter"));
        if (titleField == null && columns == null && defaultSort == null && defaultFilter == null) {
            return null;
        }
        return new TroveDisplaySchema(titleField, columns, defaultSort, defaultFilter);
    }

    /** True when the row's extra fields satisfy every {@code defaultFilter} entry (always true when none declared). */
    public boolean passesDefaultFilter(Map<String, Object> extraFields) {
        if (defaultFilter == null) {
            return true;
        }
        for (Map.Entry<String, Object> e : defaultFilter.entrySet()) {
            Object actual = extraFields != null ? extraFields.get(e.getKey()) : null;
            if (actual == null) {
                return false;
            }
            Object expected = e.getValue();
            if (!Objects.equals(actual, expected) && !String.valueOf(actual).equals(String.valueOf(expected))) {
                return false;
            }
        }
        return true;
    }

    static String nonBlankText(JsonNode n) {
        if (n == null || !n.isTextual() || n.asText().isBlank()) {
            return null;
        }
        return n.asText().trim();
    }

    private static List<String> textList(JsonNode n) {
        if (n == null || !n.isArray() || n.isEmpty()) {
            return null;
        }
        List<String> out = new ArrayList<>();
        for (JsonNode el : n) {
            String s = nonBlankText(el);
            if (s != null) {
                out.add(s);
            }
        }
        return out.isEmpty() ? null : List.copyOf(out);
    }

    private static List<SortKey> sortKeys(JsonNode n) {
        if (n == null || !n.isArray() || n.isEmpty()) {
            return null;
        }
        List<SortKey> out = new ArrayList<>();
        for (JsonNode el : n) {
            String field = el != null ? nonBlankText(el.get("field")) : null;
            if (field == null) {
                continue;
            }
            String dir = nonBlankText(el.get("dir"));
            out.add(new SortKey(field, "desc".equalsIgnoreCase(dir)));
        }
        return out.isEmpty() ? null : List.copyOf(out);
    }

    private static Map<String, Object> filter(JsonNode n) {
        if (n == null || !n.isObject() || n.isEmpty()) {
            return null;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        Iterator<Map.Entry<String, JsonNode>> it = n.fields();
        while (it.hasNext()) {
            Map.Entry<String, JsonNode> e = it.next();
            if (e.getValue() != null && !e.getValue().isNull()) {
                out.put(e.getKey(), MAPPER.convertValue(e.getValue(), Object.class));
            }
        }
        return out.isEmpty() ? null : Map.copyOf(out);
    }
}
