package com.example.morsor.search;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.StreamSupport;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Maps collection JSON into {@link SearchResult} for search. Supports:
 *
 * Little Prince Items format:
 * { "id", "name", "shortName", "items": [ { "littlePrinceItem": { ... } }, ... ] }}
 *
 * Movie/Screening Items format:
 * { "id", "name", "shortName", "items": [ { "movie": { "title", "year", "director" } }, ... ] }}
 *
 * Domains Items format:
 * { "id", "name", "shortName", "items": [ { "domain": { "domain-name", "title", ... } }, ... ] }}
 *
 * Titles format:
 * { "id", "name", "shortName", "titles": [ "Title 1", "Title 2", ... ] }
 *
 * Items collections may declare {@code titleField} (and other display settings, see {@link TroveDisplaySchema}):
 * the named item property then supplies the title when the item has no {@code title}.
 *
 */
public final class CollectionToSearchResultMapper {
    private static final Logger log = LoggerFactory.getLogger(CollectionToSearchResultMapper.class);

    private static final String AMAZON_PLACEHOLDER_THUMB = "https://m.media-amazon.com/images/I/01RmK+J4pJL._SS135_.gif";
    /** IMDb title ids, e.g. {@code tt0064106}. */
    private static final Pattern IMDB_ID = Pattern.compile("tt\\d+");
    private static final ObjectMapper PRETTY_MAPPER = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);

    /**
     * JSON property names mapped directly onto {@link SearchResult} (any item shape). Everything else is copied into
     * {@link SearchResult#extraFields()}. Vendor-specific identifiers ({@code lpid}, {@code tintenfassId}, etc.) are
     * <strong>not</strong> listed here so they remain in {@code extraFields} and must never be used as
     * {@link SearchResult#id()}.
     */
    private static final Set<String> MAPPED_ITEM_FIELD_KEYS = Set.of(
            "_itemType",
            "id",
            "display-title",
            "title",
            "smallImageUrl",
            "largeImageUrl",
            "files",
            "itemUrl");

    private CollectionToSearchResultMapper() {}

    /**
     * Map a root node to search results. Detects format per collection (items vs titles).
     */
    public static List<SearchResult> mapRootToSearchResults(JsonNode root) {
        List<SearchResult> out = new ArrayList<>();
        if (root == null || root.isNull()) {
            return out;
        }
        if (root.isArray()) {
            StreamSupport.stream(root.spliterator(), false)
                    .forEach(collectionNode -> addCollectionResults(collectionNode, out));
        } else {
            addCollectionResults(root, out);
        }
        return out;
    }

    private static void addCollectionResults(JsonNode collectionNode, List<SearchResult> out) {
        String troveId = text(collectionNode, "id");
        String troveName = text(collectionNode, "shortName");
        if (troveName == null || troveName.isEmpty()) {
            troveName = text(collectionNode, "name");
        }
        if (troveName == null || troveName.isEmpty()) {
            troveName = troveId;
        }

        JsonNode titles = collectionNode.get("titles");
        if (titles != null && titles.isArray()) {
            addTitlesCollectionResults(troveId, troveName, titles, collectionNode, out);
            return;
        }

        JsonNode items = collectionNode.get("items");
        if (items == null || !items.isArray()) {
            return;
        }
        String titleField = TroveDisplaySchema.nonBlankText(collectionNode.get("titleField"));
        int index = 0;
        for (JsonNode itemWrapper : items) {
            if (!itemWrapper.isObject()) {
                continue;
            }
            String rawSourceItem = toRawSourceItem(itemWrapper);
            JsonNode item = unwrapItem(itemWrapper);
            if (item == null) {
                continue;
            }
            SearchResult r = mapItemToSearchResult(item, rawSourceItem, troveName, troveId, index, titleField);
            if (r != null) {
                out.add(r);
            }
            index++;
        }
    }

    /**
     * Map a collection with "titles": [ "Title 1", "Title 2", ... ] to one SearchResult per title.
     * Optional {@code sourceFile} (string) and {@code titleSourceLines} (int array, aligned by index
     * with {@code titles}) on the collection node — emitted by moocho's lines2json — are surfaced in
     * extraFields for troubleshooting which line of which file produced a given item. Every item also
     * gets {@code sourceIndex} (1-based position in this array), the universal fallback for collections
     * (of any format) that don't carry file/line provenance.
     */
    private static void addTitlesCollectionResults(String troveId, String troveName, JsonNode titlesArray, JsonNode collectionNode, List<SearchResult> out) {
        String sourceFile = text(collectionNode, "sourceFile");
        JsonNode sourceLines = collectionNode.get("titleSourceLines");
        for (int i = 0; i < titlesArray.size(); i++) {
            JsonNode titleNode = titlesArray.get(i);
            String title = titleNode != null && titleNode.isTextual() ? titleNode.asText() : (titleNode != null ? titleNode.toString() : "");
            String rawSourceItem = toRawSourceItem(titleNode);
            String id = troveId != null && !troveId.isEmpty() ? troveId + "-" + i : "trove-" + i;

            Map<String, Object> extraFields = new LinkedHashMap<>();
            extraFields.put("sourceIndex", i + 1);
            if (sourceFile != null && !sourceFile.isEmpty()) {
                extraFields.put("sourceFile", sourceFile);
            }
            if (sourceLines != null && sourceLines.isArray() && i < sourceLines.size()) {
                JsonNode lineNode = sourceLines.get(i);
                if (lineNode != null && lineNode.isIntegralNumber()) {
                    extraFields.put("sourceLine", lineNode.asInt());
                }
            }

            out.add(new SearchResult(id, null, title, title, troveName, troveId, false, null, null, rawSourceItem, List.of(), null, extraFields));
        }
    }

    /** Each item is an object with one key (e.g. "littlePrinceItem") whose value is the actual item. */
    private static JsonNode unwrapItem(JsonNode itemWrapper) {
        var it = itemWrapper.fields();
        if (!it.hasNext()) {
            return null;
        }
        var entry = it.next();
        JsonNode value = entry.getValue();
        if (value != null && value.isObject()) {
            ((ObjectNode) value).put("_itemType", entry.getKey());
        }
        return value;
    }

    /**
     * Serialize the node to a string for rawSourceItem. Uses pretty-printed JSON for objects/arrays
     * so all fields are included. For primitives (string, number, etc.) returns the value.
     * Never returns null.
     */
    private static String toRawSourceItem(JsonNode node) {
        if (node == null || node.isNull()) {
            return "";
        }
        if (node.isTextual()) {
            return node.asText();
        }
        try {
            return PRETTY_MAPPER.writeValueAsString(node);
        } catch (JsonProcessingException e) {
            return node.toString();
        }
    }

    /**
     * @param titleField collection-level {@code titleField}: item property used as the title when the item has no
     *                   {@code title}; that property is then not copied into extraFields. Null when not declared.
     */
    private static SearchResult mapItemToSearchResult(JsonNode item, String rawSourceItem, String troveName, String troveId, int index, String titleField) {
        // SearchResult.id: ONLY the JSON property named exactly "id". Do not fall back to lpid, tintenfassId, or any
        // other *Id field—those stay in extraFields / raw JSON unless product owner approves otherwise.
        String id = text(item, "id");
        if (id == null || id.isEmpty()) {
            id = troveId + "-" + index;
        }

        String itemTypeRaw = text(item, "_itemType");
        String mappedTitleKey = titleField != null && !hasNonEmptyTitleProperty(item, "title") ? titleField : null;
        String titleKey = mappedTitleKey != null ? mappedTitleKey : "title";
        if (!hasNonEmptyTitleProperty(item, titleKey)) {
            log.error(
                    "Skipping item during import: required non-empty JSON property \"{}\" is missing (troveId={} index={} itemType={})",
                    titleKey,
                    troveId,
                    index,
                    itemTypeRaw != null ? itemTypeRaw : "(unknown)");
            return null;
        }

        String title = text(item, "display-title");
        if (title == null || title.isEmpty()) {
            title = text(item, titleKey);
        }
        if (title == null) {
            title = "";
        }

        String snippet = buildSnippet(item);
        if (snippet == null) {
            snippet = title;
        }
        String thumbnailUrl = text(item, "smallImageUrl");
        boolean hasThumbnail = hasRealThumbnail(thumbnailUrl);
        String largeImageUrl = text(item, "largeImageUrl");
        List<String> files = textArray(item, "files");
        String itemType = itemTypeRaw;
        String itemUrl = null;

        if ("littlePrinceItem".equals(itemTypeRaw)) {
            itemUrl = text(item, "itemUrl");
        } else {
            itemUrl = imdbUrl(text(item, "imdbId"));
        }

        Map<String, Object> extraFields = buildExtraFields(item, mappedTitleKey);
        extraFields = mergeComputedExtraFields(item, extraFields);
        extraFields = mergeFileMetadataIntoExtraFields(item, extraFields);
        if ("littlePrinceItem".equals(itemTypeRaw)) {
            extraFields = mergeLpidIntoExtraFields(item, extraFields);
            extraFields = mergeTintenfassIdIntoExtraFields(item, extraFields);
        }
        // Universal troubleshooting fallback: 1-based position in this trove's "items" array, for
        // collections that don't carry a real source file/line (see addTitlesCollectionResults for
        // those that do).
        extraFields = extraFields != null ? new LinkedHashMap<>(extraFields) : new LinkedHashMap<>();
        extraFields.put("sourceIndex", index + 1);

        return new SearchResult(id, itemType, title, snippet, troveName, troveId, hasThumbnail, thumbnailUrl, largeImageUrl, rawSourceItem, files, itemUrl, extraFields);
    }

    /**
     * Import requires a JSON {@code title} string property (non-blank), or the collection's {@code titleField};
     * {@code display-title} alone is not enough.
     */
    private static boolean hasNonEmptyTitleProperty(JsonNode item, String key) {
        if (item == null || !item.isObject()) {
            return false;
        }
        JsonNode t = item.get(key);
        if (t == null || t.isNull()) {
            return false;
        }
        if (t.isTextual()) {
            return !t.asText().trim().isEmpty();
        }
        return t.isNumber() || t.isBoolean();
    }

    /**
     * Ensures {@code lpid} from the source JSON is present in {@link SearchResult#extraFields()} when the field exists.
     * It is not a {@link SearchResult#id()} and is not in {@link #MAPPED_ITEM_FIELD_KEYS}, so it normally appears via
     * {@link #buildExtraFields}; this merge guarantees it is never dropped if that set is edited.
     */
    private static Map<String, Object> mergeLpidIntoExtraFields(JsonNode item, Map<String, Object> extra) {
        if (item == null || !item.isObject()) {
            return extra;
        }
        JsonNode lpidNode = item.get("lpid");
        if (lpidNode == null || lpidNode.isNull()) {
            return extra;
        }
        Object lpidVal = PRETTY_MAPPER.convertValue(lpidNode, Object.class);
        Map<String, Object> out = extra != null ? new LinkedHashMap<>(extra) : new LinkedHashMap<>();
        out.put("lpid", lpidVal);
        return out;
    }

    /**
     * Ensures {@code tintenfassId} from the source JSON is present in {@link SearchResult#extraFields()} when the field
     * exists (same rationale as {@link #mergeLpidIntoExtraFields}).
     */
    private static Map<String, Object> mergeTintenfassIdIntoExtraFields(JsonNode item, Map<String, Object> extra) {
        if (item == null || !item.isObject()) {
            return extra;
        }
        JsonNode node = item.get("tintenfassId");
        if (node == null || node.isNull()) {
            return extra;
        }
        Object val = PRETTY_MAPPER.convertValue(node, Object.class);
        Map<String, Object> out = extra != null ? new LinkedHashMap<>(extra) : new LinkedHashMap<>();
        out.put("tintenfassId", val);
        return out;
    }

    /**
     * JSON properties not mapped onto {@link SearchResult} top-level fields (any {@code itemType}).
     */
    private static Map<String, Object> buildExtraFields(JsonNode item, String mappedTitleKey) {
        if (item == null || !item.isObject()) {
            return null;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        Iterator<Map.Entry<String, JsonNode>> it = item.fields();
        while (it.hasNext()) {
            Map.Entry<String, JsonNode> e = it.next();
            if (MAPPED_ITEM_FIELD_KEYS.contains(e.getKey()) || e.getKey().equals(mappedTitleKey)) {
                continue;
            }
            Object javaVal = PRETTY_MAPPER.convertValue(e.getValue(), Object.class);
            out.put(e.getKey(), javaVal);
        }
        return out.isEmpty() ? null : out;
    }

    /**
     * Video troves store per-file metadata in {@code files} as an object array. That property is also mapped to
     * {@link SearchResult#files()} as strings, so copy the object array into {@link SearchResult#extraFields()} for
     * the UI and sorting.
     */
    private static Map<String, Object> mergeFileMetadataIntoExtraFields(JsonNode item, Map<String, Object> extra) {
        if (item == null || !item.isObject()) {
            return extra;
        }
        JsonNode filesNode = item.get("files");
        if (filesNode == null || !filesNode.isArray() || filesNode.isEmpty()) {
            return extra;
        }
        boolean hasObjectEntry = false;
        for (JsonNode el : filesNode) {
            if (el != null && el.isObject()) {
                hasObjectEntry = true;
                break;
            }
        }
        if (!hasObjectEntry) {
            return extra;
        }
        Object filesVal = PRETTY_MAPPER.convertValue(filesNode, Object.class);
        Map<String, Object> out = extra != null ? new LinkedHashMap<>(extra) : new LinkedHashMap<>();
        out.put("files", filesVal);
        return out;
    }

    /** Computed extra fields derived from source JSON (e.g. subtitle language count). */
    private static Map<String, Object> mergeComputedExtraFields(JsonNode item, Map<String, Object> extra) {
        if (item == null || !item.isObject()) {
            return extra;
        }
        JsonNode subtitlesNode = item.get("subtitles");
        if (subtitlesNode == null || subtitlesNode.isNull()) {
            return extra;
        }
        int count = subtitleCount(subtitlesNode);
        Map<String, Object> out = extra != null ? new LinkedHashMap<>(extra) : new LinkedHashMap<>();
        out.put("count(Subtitles)", count);
        return out;
    }

    private static int subtitleCount(JsonNode subtitlesNode) {
        if (subtitlesNode.isArray()) {
            int n = 0;
            for (JsonNode el : subtitlesNode) {
                if (el != null && !el.isNull() && !el.asText("").isBlank()) {
                    n++;
                }
            }
            return n;
        }
        if (subtitlesNode.isTextual()) {
            String t = subtitlesNode.asText().trim();
            if (t.isEmpty()) {
                return 0;
            }
            return (int) java.util.Arrays.stream(t.split(","))
                    .map(String::trim)
                    .filter(s -> !s.isEmpty())
                    .count();
        }
        return 0;
    }

    private static boolean hasRealThumbnail(String thumbnailUrl) {
        if (thumbnailUrl == null) {
            return false;
        }
        String normalized = thumbnailUrl.trim();
        return !normalized.isEmpty()
                && !AMAZON_PLACEHOLDER_THUMB.equals(normalized)
                && !normalized.contains("/no_image");
    }

    private static String buildSnippet(JsonNode item) {
        List<String> parts = new ArrayList<>();
        String language = text(item, "language");
        if (language != null && !language.isEmpty()) {
            parts.add(language);
        }
        String subtitles = textOrJoinList(item, "subtitles");
        if (subtitles != null && !subtitles.isEmpty()) {
            parts.add(subtitles);
        }
        String author = text(item, "author");
        if (author != null && !author.isEmpty()) {
            parts.add(author);
        }
        String director = text(item, "director");
        if (director != null && !director.isEmpty()) {
            parts.add(director);
        }
        String year = text(item, "year");
        if (year != null && !year.isEmpty()) {
            parts.add(year);
        }
        String searchWords = text(item, "search-words");
        if (searchWords != null && !searchWords.isEmpty()) {
            parts.add(searchWords);
        }
        if (parts.isEmpty()) {
            return text(item, "title");
        }
        return String.join(" · ", parts);
    }

    /** The IMDb page for an IMDb title id ({@code tt…}); null for anything else. */
    static String imdbUrl(String imdbId) {
        return imdbId != null && IMDB_ID.matcher(imdbId).matches() ? "https://www.imdb.com/title/" + imdbId + "/" : null;
    }

    /** Text field, or comma-joined text elements when the JSON value is an array. */
    private static String textOrJoinList(JsonNode node, String field) {
        if (node == null) {
            return null;
        }
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) {
            return null;
        }
        if (v.isArray()) {
            List<String> parts = new ArrayList<>();
            for (JsonNode el : v) {
                if (el == null || el.isNull()) {
                    continue;
                }
                String s = el.asText().trim();
                if (!s.isEmpty()) {
                    parts.add(s);
                }
            }
            return parts.isEmpty() ? null : String.join(", ", parts);
        }
        return text(node, field);
    }

    private static String text(JsonNode node, String field) {
        if (node == null) {
            return null;
        }
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) {
            return null;
        }
        if (!v.isTextual()) {
            return v.toString();
        }
        return v.asText();
    }

    private static List<String> textArray(JsonNode node, String field) {
        if (node == null) {
            return List.of();
        }
        JsonNode arr = node.get(field);
        if (arr == null || !arr.isArray() || arr.isEmpty()) {
            return List.of();
        }
        List<String> out = new ArrayList<>(arr.size());
        for (JsonNode v : arr) {
            if (v == null || v.isNull()) {
                continue;
            }
            if (v.isTextual()) {
                out.add(v.asText());
            } else {
                out.add(v.toString());
            }
        }
        return out;
    }
}
