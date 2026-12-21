package com.example.morsor.search;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.StringField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.queryparser.classic.QueryParser;
import org.apache.lucene.index.Term;
import org.apache.lucene.search.BooleanClause;
import org.apache.lucene.search.BooleanQuery;
import org.apache.lucene.search.BoostQuery;
import org.apache.lucene.search.FuzzyQuery;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TermInSetQuery;
import org.apache.lucene.search.TermQuery;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.apache.lucene.store.Directory;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.index.IndexableField;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.ResourcePatternResolver;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;

import jakarta.annotation.PostConstruct;
import org.apache.lucene.queryparser.classic.ParseException;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import java.util.stream.StreamSupport;
import org.apache.lucene.util.BytesRef;

@Service
public class SearchDataService {

    /** Where troves come from: {@code s3://<bucket>} or a resource pattern (MORSOR_TROVE_SOURCE); see {@link TroveSource}. */
    @Value("${morsor.trove.source:}")
    private String troveSourceSpec;

    private static final String TROVES_LIST_KEY = "troves.json";

    private static final Logger log = LoggerFactory.getLogger(SearchDataService.class);

    private final ResourcePatternResolver resourceResolver;
    private final ObjectMapper objectMapper;

    @Value("${morsor.only.trove.ids:}")
    private String onlyTroveIds;

    @Value("${morsor.exclude.trove.ids:}")
    private String excludeTroveIds;

    /** Reference troves (e.g. language code lookup) hidden from the trove picker but always loaded when configured. */
    @Value("${morsor.reference.trove.ids:iso639-languages}")
    private String referenceTroveIds;

    /**
     * Title core-text overlap thresholds for the duplicate/uniques year heuristic. Two titles with the
     * same (or compatible) year are treated as the same item when their normalized token sets share at
     * least {@code titleOverlapMinTokens} tokens and the smaller set is at least {@code titleOverlapRatio}
     * contained in the larger. This makes matching order-insensitive and tolerant of small extra tokens
     * (e.g. "007 James Bond 17 - Goldeneye" vs "James Bond 007 - GoldenEye"). Inline defaults so plain
     * unit-constructed instances behave; Spring overrides from properties.
     */
    @Value("${morsor.dup.title-overlap-ratio:0.8}")
    private double titleOverlapRatio = 0.8;

    @Value("${morsor.dup.title-overlap-min-tokens:2}")
    private int titleOverlapMinTokens = 2;

    private final Environment environment;
    private final LanguageCodeLookup languageCodeLookup;
    private final DynamicTroveRepository dynamicTroveRepository;

    private List<SearchResult> allResults = List.of();
    /** Last successful reload payload (before ephemeral / dynamic merge). */
    private List<SearchResult> persistedResults = List.of();
    private final Map<String, List<SearchResult>> ephemeralTroves = new ConcurrentHashMap<>();
    private final Set<String> cliCreatedEphemeralTroveIds = ConcurrentHashMap.newKeySet();
    /** DB-backed interactive troves (titles only). Survives reload; source of truth is the DB. */
    private final Map<String, List<SearchResult>> dynamicTroves = new ConcurrentHashMap<>();
    /** Display names for dynamic troves (including empty ones that have no results yet). */
    private final Map<String, String> dynamicTroveNames = new ConcurrentHashMap<>();
    /** ISO-8601 instant a dynamic trove's name or items last changed; drives client cache invalidation. */
    private final Map<String, String> dynamicTroveUpdatedAt = new ConcurrentHashMap<>();
    /** Errors from the most recent full reload (startup or manual "Reload troves"); not touched by partial reloads. */
    private volatile List<String> lastLoadErrors = List.of();
    /*
     * Sister-trove model (many-to-many):
     *
     * A "sister" ephemeral trove mirrors a local directory and is linked to one or more
     * non-ephemeral "companion" troves. Searches on any companion automatically include
     * the sister's results (via SearchController expanding effectiveTroves).
     *
     * Relationships:
     *   - One companion can have many sisters  (sisterToEphemeral: companion → [SisterRegistration…])
     *   - One sister can have many companions  (ephemeralToSister:  ephemeral  → [companionId…])
     *
     * Deterministic ephemeral ID (assigned by the CLI, sent as explicitTroveId):
     *   local-sister_<hostname>:<directory-path>∈<raw-trove-id-or-alias>
     * The raw trove-id/alias component means two config entries for the same directory but
     * different companions produce distinct ephemeral troves.  This is intentional: although
     * content is currently indexed identically for all troves (see below), having a distinct
     * ephemeral ID per (path, companion) permits changing the Lucene indexing and/or querying
     * strategy on a per-companion basis in the future (e.g. applying the companion trove's
     * tokenization rules when indexing its sister) without any structural change to the model.
     *
     * All troves — persisted and ephemeral, sister and non-sister — are indexed with the
     * same AccentInsensitiveAnalyzer and merged into a single Lucene index.  The query string
     * is parsed once and evaluated identically regardless of which troves are selected; trove
     * selection is a post-parse FILTER clause and never affects tokenization or scoring.
     */
    /** Maps non-ephemeral trove ID → all sister registrations for that companion. */
    private final Map<String, List<SisterRegistration>> sisterToEphemeral = new ConcurrentHashMap<>();
    /** Maps ephemeral trove ID → all companion non-ephemeral trove IDs it is a sister of (for cleanup). */
    private final Map<String, List<String>> ephemeralToSister = new ConcurrentHashMap<>();
    /** Trove metadata: updateTimestamp by troveId. */
    private final Map<String, String> troveMetadata = new ConcurrentHashMap<>();
    /** Full trove JSON as loaded from file or S3 (before indexing flattening). */
    private final Map<String, String> troveSourceDocuments = new ConcurrentHashMap<>();
    /** Collection-level display settings by troveId; only troves that declare any (see {@link TroveDisplaySchema}). */
    private final Map<String, TroveDisplaySchema> troveDisplaySchemas = new ConcurrentHashMap<>();
    private final Object mergeLock = new Object();
    /**
     * Index over {@link #persistedResults} and the ephemeral troves; rebuilt only when those change.
     * Guarded by {@code mergeLock}.
     */
    private IndexPart staticIndexPart = IndexPart.EMPTY;
    /**
     * One index per dynamic trove, so an item change rebuilds only that trove's index rather than
     * every item of every trove. Sorted by trove id so the published order is stable. Guarded by
     * {@code mergeLock}.
     */
    private final java.util.TreeMap<String, IndexPart> dynamicIndexParts = new java.util.TreeMap<>();
    /** What searches read: swapped as a whole so results and index always match. Null when nothing is indexed. */
    private volatile LuceneView luceneView;
    private final AccentInsensitiveAnalyzer luceneAnalyzer = AccentInsensitiveAnalyzer.forQuery();
    private final AccentInsensitiveAnalyzer luceneIndexAnalyzer = AccentInsensitiveAnalyzer.forIndexing();

    public SearchDataService(ResourcePatternResolver resourceResolver, ObjectMapper objectMapper,
            Environment environment, LanguageCodeLookup languageCodeLookup) {
        this(resourceResolver, objectMapper, environment, languageCodeLookup, null);
    }

    @Autowired
    public SearchDataService(ResourcePatternResolver resourceResolver, ObjectMapper objectMapper,
            Environment environment, LanguageCodeLookup languageCodeLookup,
            DynamicTroveRepository dynamicTroveRepository) {
        this.resourceResolver = resourceResolver;
        this.objectMapper = objectMapper;
        this.environment = environment;
        this.languageCodeLookup = languageCodeLookup;
        this.dynamicTroveRepository = dynamicTroveRepository;
        log.info("SearchDataService created");
    }

    @PostConstruct
    void loadData() {
        reloadData();
    }

    private TroveSource troveSource() {
        return TroveSource.parse(troveSourceSpec);
    }

    /** Reload troves and search index from configured source (file or S3). Call after startup to refresh data. */
    public void reloadData() {
        reloadData(null, null);
    }

    /**
     * Partial reload: re-fetch only the given trove IDs and splice their new results into the
     * persisted data, leaving all other troves untouched. Useful after staleness detection so
     * only changed troves are re-downloaded.
     * <p>
     * Config-level {@code morsor.only.trove.ids} / {@code morsor.exclude.trove.ids} still apply.
     */
    public void reloadDataPartial(Set<String> partialIds, BiConsumer<Integer, Integer> progress, AtomicBoolean cancelled) {
        if (partialIds == null || partialIds.isEmpty()) {
            reloadData(progress, cancelled);
            return;
        }
        log.info("SearchDataService.reloadDataPartial() started for troves: {}", partialIds);

        // Narrow to IDs that are actually permitted by the global config filters.
        Set<String> configOnly = parseTroveIds(onlyTroveIds);
        Set<String> configExclude = parseTroveIds(excludeTroveIds);
        Set<String> effectiveIds = new HashSet<>(partialIds);
        if (!configOnly.isEmpty()) {
            effectiveIds.retainAll(configOnly);
        }
        effectiveIds.removeAll(configExclude);
        if (effectiveIds.isEmpty()) {
            log.info("reloadDataPartial: all requested ids were filtered out; nothing reloaded");
            return;
        }

        // Scrub stale metadata so load methods can re-populate it cleanly.
        effectiveIds.forEach(id -> {
            troveMetadata.remove(id);
            troveSourceDocuments.remove(id);
            troveDisplaySchemas.remove(id);
        });

        Set<String> loadedTroveIds = java.util.Collections.synchronizedSet(new TreeSet<>());
        List<String> loadErrors = java.util.Collections.synchronizedList(new ArrayList<>());
        List<SearchResult> freshResults = new ArrayList<>();
        Set<String> dynamicTroveIds = currentDynamicTroveIdsFromDb();
        boolean useS3 = troveSource().isS3();
        if (useS3) {
            requireS3EnvVars();
            loadFromS3(freshResults, effectiveIds, Set.of(), progress, loadedTroveIds, loadErrors, dynamicTroveIds);
        } else {
            loadFromClasspath(freshResults, effectiveIds, Set.of(), progress, loadedTroveIds, loadErrors, dynamicTroveIds);
        }
        if (cancelled != null && cancelled.get()) {
            log.info("Partial reload cancelled; existing data unchanged");
            return;
        }
        if (!loadErrors.isEmpty()) {
            log.warn("Partial reload completed with {} errors: {}", loadErrors.size(), loadErrors);
        }
        synchronized (mergeLock) {
            // Remove old results for the reloaded troves, then append fresh ones.
            List<SearchResult> kept = persistedResults.stream()
                    .filter(r -> !effectiveIds.contains(r.troveId()))
                    .collect(Collectors.toCollection(ArrayList::new));
            kept.addAll(freshResults);
            Set<String> troveIdsPresent = kept.stream()
                    .map(SearchResult::troveId)
                    .filter(Objects::nonNull)
                    .collect(Collectors.toCollection(HashSet::new));
            loadMissingReferenceTroves(kept, troveIdsPresent, loadErrors);
            persistedResults = List.copyOf(applyLanguageEnrichment(kept));
            // Dynamic troves are DB-backed and unchanged by partial S3/classpath reload.
            rebuildMergedIndexLocked();
        }
        log.info("SearchDataService.reloadDataPartial() finished: {} new results, {} total", freshResults.size(), allResults.size());
    }

    /**
     * Reload troves with optional progress callback. Progress is (current, total) where total is the number of
     * troves to load; total may be 0 when unknown (e.g. some deployments). When total is known (e.g. classpath
     * or S3 manifest, or postgres profile with a count), the UI can show percentage completion.
     * If cancelled is set (e.g. client disconnected), the loaded data is not applied and existing data is left unchanged.
     */
    public void reloadData(BiConsumer<Integer, Integer> progress, AtomicBoolean cancelled) {
        log.info("SearchDataService.reloadData() started");
        troveMetadata.clear();
        troveSourceDocuments.clear();
        troveDisplaySchemas.clear();
        Set<String> onlyIds = parseTroveIds(onlyTroveIds);
        Set<String> excludeIds = parseTroveIds(excludeTroveIds);
        Set<String> loadedTroveIds = java.util.Collections.synchronizedSet(new TreeSet<>());
        List<String> loadErrors = java.util.Collections.synchronizedList(new ArrayList<>());
        if (!onlyIds.isEmpty()) {
            log.info("Loading only trove IDs: {}", onlyIds);
        }
        if (!excludeIds.isEmpty()) {
            log.info("Excluding trove IDs: {}", excludeIds);
        }
        List<SearchResult> combined = new ArrayList<>();
        Set<String> dynamicTroveIds = currentDynamicTroveIdsFromDb();
        boolean useS3 = troveSource().isS3();
        log.info("Trove load: source={}", troveSource());
        if (useS3) {
            requireS3EnvVars();
            loadFromS3(combined, onlyIds, excludeIds, progress, loadedTroveIds, loadErrors, dynamicTroveIds);
        } else {
            loadFromClasspath(combined, onlyIds, excludeIds, progress, loadedTroveIds, loadErrors, dynamicTroveIds);
        }
        loadMissingReferenceTroves(combined, loadedTroveIds, loadErrors);
        if (cancelled != null && cancelled.get()) {
            log.info("Reload cancelled (client disconnected); existing data unchanged");
            return;
        }
        Map<String, Long> loadedItemCountsByTrove = combined.stream()
                .filter(r -> r.troveId() != null && !r.troveId().isBlank())
                .collect(Collectors.groupingBy(SearchResult::troveId, Collectors.counting()));
        List<String> loadedTroveSummaries = loadedTroveIds.stream()
                .sorted((a, b) -> {
                    long ca = loadedItemCountsByTrove.getOrDefault(a, 0L);
                    long cb = loadedItemCountsByTrove.getOrDefault(b, 0L);
                    int byCount = Long.compare(cb, ca);
                    if (byCount != 0) {
                        return byCount;
                    }
                    return String.CASE_INSENSITIVE_ORDER.compare(a, b);
                })
                .map(id -> id + "(" + loadedItemCountsByTrove.getOrDefault(id, 0L) + ")")
                .toList();
        log.info("Trove load complete. Loaded trove IDs with item counts ({}): {}", loadedTroveSummaries.size(), loadedTroveSummaries);
        if (!loadErrors.isEmpty()) {
            log.warn("Trove load completed with {} errors: {}", loadErrors.size(), loadErrors);
        }
        // Full reload is the authoritative "startup" snapshot; replace wholesale (unlike partial
        // reloads, which don't touch this — see reloadDataPartial()).
        lastLoadErrors = List.copyOf(loadErrors);
        synchronized (mergeLock) {
            persistedResults = List.copyOf(applyLanguageEnrichment(combined));
            loadDynamicTrovesFromDbLocked();
            rebuildMergedIndexLocked();
        }
        log.info("SearchDataService.reloadData() finished: {} results, {} trove options", allResults.size(), getTroveOptions().size());
    }

    /** Max items per ephemeral trove registration (CLI upload). */
    public static final int MAX_EPHEMERAL_ITEMS_PER_TROVE = 50_000;

    /** Enough for typical absolute paths (e.g. full directory path as trove display name). */
    private static final int MAX_EPHEMERAL_DISPLAY_NAME_LEN = 8192;

    /**
     * Register an in-memory trove from uploaded items.
     * <p>
     * Trove ID priority: {@code explicitTroveId} (when non-blank) → {@code sister-1-of-<companionId>}
     * (legacy fallback when only sisterTroveId is given) → {@code local-<UUID>}.
     * Rebuilds the merged Lucene index; not persisted across restart.
     *
     * @param displayName required non-blank trove label (CLI sends the scanned directory's full path)
     */
    public EphemeralTroveRegistration registerEphemeralTrove(String displayName, List<EphemeralManifestItem> items, boolean cliCreated) {
        return registerEphemeralTrove(displayName, items, cliCreated, List.of(), null, null);
    }

    public EphemeralTroveRegistration registerEphemeralTrove(String displayName, List<EphemeralManifestItem> items, boolean cliCreated, String sisterTroveId) {
        return registerEphemeralTrove(displayName, items, cliCreated,
                sisterTroveId != null && !sisterTroveId.isBlank() ? List.of(sisterTroveId.trim()) : List.of(),
                null, null);
    }

    public EphemeralTroveRegistration registerEphemeralTrove(String displayName, List<EphemeralManifestItem> items, boolean cliCreated, String sisterTroveId, String contentHash) {
        return registerEphemeralTrove(displayName, items, cliCreated,
                sisterTroveId != null && !sisterTroveId.isBlank() ? List.of(sisterTroveId.trim()) : List.of(),
                contentHash, null);
    }

    /**
     * Full registration: accepts a list of companion trove IDs, optional content hash, and an
     * optional explicit trove ID. Use this overload directly from the controller.
     */
    public EphemeralTroveRegistration registerEphemeralTrove(String displayName, List<EphemeralManifestItem> items, boolean cliCreated, List<String> companionTroveIds, String contentHash, String explicitTroveId) {
        if (items == null) {
            throw new IllegalArgumentException("items must not be null");
        }
        if (items.size() > MAX_EPHEMERAL_ITEMS_PER_TROVE) {
            throw new IllegalArgumentException("items size exceeds limit " + MAX_EPHEMERAL_ITEMS_PER_TROVE);
        }
        String troveLabel = displayName == null ? "" : displayName.trim();
        if (troveLabel.isEmpty()) {
            throw new IllegalArgumentException("displayName is required");
        }
        if (troveLabel.length() > MAX_EPHEMERAL_DISPLAY_NAME_LEN) {
            throw new IllegalArgumentException("displayName exceeds max length " + MAX_EPHEMERAL_DISPLAY_NAME_LEN);
        }
        // Deduplicate and normalise companion IDs.
        List<String> companions = companionTroveIds == null ? List.of() : companionTroveIds.stream()
                .filter(id -> id != null && !id.isBlank())
                .map(String::trim)
                .distinct()
                .toList();
        String explicitIdTrimmed = explicitTroveId != null && !explicitTroveId.isBlank() ? explicitTroveId.trim() : null;
        String troveId;
        if (explicitIdTrimmed != null) {
            troveId = explicitIdTrimmed;
        } else if (!companions.isEmpty()) {
            troveId = "sister-1-of-" + companions.get(0);
        } else {
            troveId = "local-" + UUID.randomUUID();
        }
        List<SearchResult> stamped = new ArrayList<>(items.size());
        for (EphemeralManifestItem item : items) {
            if ((item.title() == null || item.title().isBlank())
                    && (item.id() == null || item.id().isBlank())) {
                throw new IllegalArgumentException("each item must have a non-blank id or title");
            }
            stamped.add(ephemeralItemToSearchResult(item, troveId, troveLabel));
        }
        synchronized (mergeLock) {
            // Deduplicate items: for each companion, drop titles already in that companion trove.
            List<SearchResult> toIndex = stamped;
            if (!companions.isEmpty()) {
                Set<String> allCompanionTitles = persistedResults.stream()
                        .filter(r -> r.troveId() != null && companions.contains(r.troveId()))
                        .map(SearchResult::title)
                        .filter(Objects::nonNull)
                        .collect(Collectors.toSet());
                if (!allCompanionTitles.isEmpty()) {
                    toIndex = stamped.stream()
                            .filter(r -> r.title() == null || !allCompanionTitles.contains(r.title()))
                            .toList();
                    int skipped = stamped.size() - toIndex.size();
                    if (skipped > 0) {
                        log.info("Sister trove {}: skipped {} item(s) already present in companions {}",
                                troveId, skipped, companions);
                    }
                }
            }
            ephemeralTroves.put(troveId, List.copyOf(enrichLanguageDisplays(toIndex)));
            try {
                troveSourceDocuments.put(troveId, objectMapper.writeValueAsString(
                        buildEphemeralTroveDocumentNode(troveId, troveLabel, toIndex)));
            } catch (JsonProcessingException e) {
                log.warn("Failed to store ephemeral trove source document for {}: {}", troveId, e.getMessage());
            }
            if (cliCreated) {
                cliCreatedEphemeralTroveIds.add(troveId);
            } else {
                cliCreatedEphemeralTroveIds.remove(troveId);
            }
            if (!companions.isEmpty()) {
                String hashTrimmed = contentHash != null && !contentHash.isBlank() ? contentHash.trim() : null;
                String now = Instant.now().toString();
                for (String companionId : companions) {
                    SisterRegistration reg = new SisterRegistration(companionId, troveId, hashTrimmed, now);
                    sisterToEphemeral.compute(companionId, (k, existing) -> {
                        List<SisterRegistration> list = existing != null ? new ArrayList<>(existing) : new ArrayList<>();
                        list.removeIf(r -> troveId.equals(r.ephemeralTroveId()));
                        list.add(reg);
                        return List.copyOf(list);
                    });
                }
                ephemeralToSister.put(troveId, List.copyOf(companions));
            }
            rebuildMergedIndexLocked();
            log.info("Registered ephemeral trove id=\"{}\" name=\"{}\" ({}/{} items indexed) companions={}",
                    troveId, troveLabel, toIndex.size(), stamped.size(),
                    companions.isEmpty() ? "(none)" : companions);
            return new EphemeralTroveRegistration(troveId, troveLabel, toIndex.size());
        }
    }

    /** Remove an ephemeral trove by id. Returns true if it existed. */
    public boolean removeEphemeralTrove(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            return false;
        }
        synchronized (mergeLock) {
            List<SearchResult> removed = ephemeralTroves.remove(troveId.trim());
            if (removed == null) {
                return false;
            }
            cliCreatedEphemeralTroveIds.remove(troveId.trim());
            troveSourceDocuments.remove(troveId.trim());
            final String idTrimmed = troveId.trim();
            List<String> companions = ephemeralToSister.remove(idTrimmed);
            if (companions != null) {
                for (String companionId : companions) {
                    sisterToEphemeral.computeIfPresent(companionId, (k, list) -> {
                        List<SisterRegistration> updated = list.stream()
                                .filter(r -> !idTrimmed.equals(r.ephemeralTroveId()))
                                .toList();
                        return updated.isEmpty() ? null : updated;
                    });
                }
            }
            rebuildMergedIndexLocked();
        }
        log.info("Removed ephemeral trove \"{}\"", troveId);
        return true;
    }

    /**
     * Renames an ephemeral trove by re-stamping all its items with the new display name.
     * Returns {@code false} if no ephemeral trove with that id exists.
     */
    public boolean renameEphemeralTrove(String troveId, String newDisplayName) {
        if (troveId == null || troveId.isBlank()) {
            return false;
        }
        String label = newDisplayName == null ? "" : newDisplayName.trim();
        if (label.isEmpty()) {
            throw new IllegalArgumentException("newDisplayName is required");
        }
        if (label.length() > MAX_EPHEMERAL_DISPLAY_NAME_LEN) {
            throw new IllegalArgumentException("newDisplayName exceeds max length " + MAX_EPHEMERAL_DISPLAY_NAME_LEN);
        }
        synchronized (mergeLock) {
            List<SearchResult> existing = ephemeralTroves.get(troveId.trim());
            if (existing == null) {
                return false;
            }
            List<SearchResult> renamed = existing.stream()
                    .map(r -> new SearchResult(r.id(), r.itemType(), r.title(), r.snippet(),
                            label, r.troveId(), r.hasThumbnail(), r.thumbnailUrl(),
                            r.largeImageUrl(), r.rawSourceItem(), r.files(), r.itemUrl(), r.extraFields()))
                    .toList();
            ephemeralTroves.put(troveId.trim(), renamed);
            rebuildMergedIndexLocked();
        }
        log.info("Renamed ephemeral trove \"{}\" → \"{}\"", troveId, label);
        return true;
    }

    /**
     * Results indexed together: {@code items} in order, and a reader whose docs carry their position
     * in {@code items} as stored field {@code idx}. {@code reader} is null when {@code items} is empty.
     */
    private record IndexPart(List<SearchResult> items, DirectoryReader reader) {
        static final IndexPart EMPTY = new IndexPart(List.of(), null);
    }

    /**
     * A searcher over several {@link IndexPart}s and the results they map to: a hit in sub-reader
     * {@code i} with stored {@code idx} is {@code results.get(resultBases[i] + idx)}.
     */
    private record LuceneView(IndexSearcher searcher, List<SearchResult> results, int[] docStarts, int[] resultBases) {
        /** The result a hit refers to, or null if it can't be mapped. */
        SearchResult resultFor(StoredFields storedFields, int doc) throws IOException {
            IndexableField idxField = storedFields.document(doc).getField("idx");
            if (idxField == null || idxField.numericValue() == null) {
                return null;
            }
            int sub = org.apache.lucene.index.ReaderUtil.subIndex(doc, docStarts);
            int pos = resultBases[sub] + idxField.numericValue().intValue();
            return pos >= 0 && pos < results.size() ? results.get(pos) : null;
        }
    }

    /** Rebuild every index part (persisted, ephemeral and dynamic troves). */
    private void rebuildMergedIndexLocked() {
        int ephemeralCount = 0;
        for (List<SearchResult> list : ephemeralTroves.values()) {
            ephemeralCount += list.size();
        }
        List<SearchResult> staticItems = new ArrayList<>(persistedResults.size() + ephemeralCount);
        staticItems.addAll(persistedResults);
        for (List<SearchResult> list : ephemeralTroves.values()) {
            staticItems.addAll(list);
        }
        staticIndexPart = buildIndexPart(staticItems);
        dynamicIndexParts.clear();
        for (Map.Entry<String, List<SearchResult>> e : dynamicTroves.entrySet()) {
            dynamicIndexParts.put(e.getKey(), buildIndexPart(e.getValue()));
        }
        publishIndexLocked();
    }

    /**
     * Rebuild only one dynamic trove's index part (after its items, name, creation or removal), from
     * {@link #dynamicTroves}; the other parts are reused.
     */
    private void rebuildDynamicTroveIndexLocked(String troveId) {
        List<SearchResult> items = dynamicTroves.get(troveId);
        if (items == null) {
            dynamicIndexParts.remove(troveId);
        } else {
            dynamicIndexParts.put(troveId, buildIndexPart(items));
        }
        publishIndexLocked();
    }

    /** Combine the current index parts into {@link #allResults} and {@link #luceneView}. */
    private void publishIndexLocked() {
        List<IndexPart> parts = new ArrayList<>(1 + dynamicIndexParts.size());
        parts.add(staticIndexPart);
        parts.addAll(dynamicIndexParts.values());
        int total = 0;
        for (IndexPart part : parts) {
            total += part.items().size();
        }
        List<SearchResult> merged = new ArrayList<>(total);
        List<org.apache.lucene.index.IndexReader> readers = new ArrayList<>(parts.size());
        int[] docStarts = new int[parts.size() + 1];
        int[] resultBases = new int[parts.size()];
        int docs = 0;
        for (IndexPart part : parts) {
            if (part.reader() != null) {
                int i = readers.size();
                readers.add(part.reader());
                docStarts[i] = docs;
                resultBases[i] = merged.size();
                docs += part.reader().maxDoc();
            }
            merged.addAll(part.items());
        }
        docStarts[readers.size()] = docs;
        List<SearchResult> results = List.copyOf(merged);
        allResults = results;
        if (readers.isEmpty()) {
            luceneView = null;
            return;
        }
        try {
            // Sub-readers are shared with later views, so this reader must not close them.
            var multi = new org.apache.lucene.index.MultiReader(
                    readers.toArray(new org.apache.lucene.index.IndexReader[0]), false);
            luceneView = new LuceneView(
                    new IndexSearcher(multi),
                    results,
                    java.util.Arrays.copyOf(docStarts, readers.size()),
                    java.util.Arrays.copyOf(resultBases, readers.size()));
        } catch (IOException e) {
            log.error("Failed to combine Lucene indexes: {}", e.getMessage(), e);
            luceneView = null;
        }
    }

    /** Max length for a dynamic trove display name. */
    public static final int MAX_DYNAMIC_TROVE_NAME_LEN = 512;

    /** Max length for a dynamic trove item title. */
    public static final int MAX_DYNAMIC_ITEM_TITLE_LEN = 2000;

    /** Max titles accepted in one bulk load request. */
    public static final int MAX_DYNAMIC_BULK_ITEMS = 50_000;

    /** Errors from the most recent full reload (startup or manual "Reload troves"). */
    public List<String> getLastLoadErrors() {
        return lastLoadErrors;
    }

    /** Dismiss the currently-known load errors; a subsequent full reload will repopulate as needed. */
    public void clearLastLoadErrors() {
        lastLoadErrors = List.of();
    }

    /**
     * Dynamic trove ids read fresh from the DB, not the in-memory {@code dynamicTroveNames} map —
     * on a full reload, {@code loadFromS3}/{@code loadFromClasspath} run before
     * {@link #loadDynamicTrovesFromDbLocked()} refreshes that map, so it can't be trusted yet.
     */
    private Set<String> currentDynamicTroveIdsFromDb() {
        if (dynamicTroveRepository == null) {
            return Set.of();
        }
        return dynamicTroveRepository.findAllTroves().stream()
                .map(DynamicTroveRow::id)
                .collect(Collectors.toSet());
    }

    /**
     * Record that a dynamic trove's items or name just changed: persists a fresh updated_at and
     * mirrors it in-memory so {@link #getTroveOptions()} reflects it without a DB round-trip.
     * Caller must already hold {@code mergeLock}.
     */
    private void touchDynamicTroveLocked(String id) {
        dynamicTroveRepository.touchTrove(id);
        dynamicTroveUpdatedAt.put(id, java.time.Instant.now().toString());
    }

    private void loadDynamicTrovesFromDbLocked() {
        dynamicTroves.clear();
        dynamicTroveNames.clear();
        dynamicTroveUpdatedAt.clear();
        if (dynamicTroveRepository == null) {
            return;
        }
        List<DynamicTroveRow> troves = dynamicTroveRepository.findAllTroves();
        List<DynamicTroveItemRow> items = dynamicTroveRepository.findAllItems();
        Map<String, List<SearchResult>> byTrove = new HashMap<>();
        for (DynamicTroveRow trove : troves) {
            dynamicTroveNames.put(trove.id(), trove.name());
            dynamicTroveUpdatedAt.put(trove.id(), trove.updatedAt());
            byTrove.put(trove.id(), new ArrayList<>());
        }
        for (DynamicTroveItemRow item : items) {
            String name = dynamicTroveNames.getOrDefault(item.troveId(), item.troveId());
            List<SearchResult> list = byTrove.computeIfAbsent(item.troveId(), k -> new ArrayList<>());
            list.add(dynamicItemToSearchResult(item.title(), item.troveId(), name, item.createdAt()));
        }
        for (Map.Entry<String, List<SearchResult>> e : byTrove.entrySet()) {
            dynamicTroves.put(e.getKey(), List.copyOf(e.getValue()));
        }
        log.info("Loaded {} dynamic trove(s) ({} item(s)) from DB", dynamicTroveNames.size(), items.size());
    }

    /**
     * Extra-field key carrying when a dynamic trove item was added (ISO-8601 instant, second
     * precision so lexicographic order matches chronological order for {@code extra:} sorting).
     */
    static final String DYNAMIC_ITEM_ADDED_ON_FIELD = "addedOn";

    /** SearchResult.id is the item title (dynamic items have no separate id). */
    private static SearchResult dynamicItemToSearchResult(
            String title, String troveId, String troveName, java.time.Instant addedOn) {
        String t = title != null ? title : "";
        Map<String, Object> extraFields = addedOn != null
                ? Map.of(DYNAMIC_ITEM_ADDED_ON_FIELD,
                        addedOn.truncatedTo(java.time.temporal.ChronoUnit.SECONDS).toString())
                : null;
        return new SearchResult(
                t,
                "dynamicTitle",
                t,
                t,
                troveName,
                troveId,
                false,
                null,
                null,
                t,
                List.of(),
                null,
                extraFields);
    }

    /**
     * True if any loaded trove (persisted, ephemeral, dynamic, or hidden reference) already uses this
     * display name, case-insensitively.
     */
    public boolean isTroveNameTaken(String name) {
        if (name == null || name.isBlank()) {
            return false;
        }
        String needle = name.trim();
        synchronized (mergeLock) {
            for (String n : dynamicTroveNames.values()) {
                if (n != null && n.equalsIgnoreCase(needle)) {
                    return true;
                }
            }
            for (List<SearchResult> list : ephemeralTroves.values()) {
                if (!list.isEmpty()) {
                    String n = list.get(0).trove();
                    if (n != null && n.equalsIgnoreCase(needle)) {
                        return true;
                    }
                }
            }
            for (SearchResult r : persistedResults) {
                String n = r.trove();
                if (n != null && n.equalsIgnoreCase(needle)) {
                    return true;
                }
            }
            return false;
        }
    }

    /**
     * Normalize a dynamic trove name to its id/label form: lowercase, strip non-alphanumeric
     * characters (whitespace kept temporarily), then collapse whitespace runs to {@code '-'}.
     */
    public static String normalizeDynamicTroveName(String name) {
        if (name == null) {
            return "";
        }
        String lower = name.toLowerCase(java.util.Locale.ROOT);
        String stripped = lower.replaceAll("[^a-z0-9\\s]", "");
        return stripped.trim().replaceAll("\\s+", "-");
    }

    /**
     * Create an empty dynamic trove. The id is {@link #normalizeDynamicTroveName(String)}; the
     * display name is the trimmed input (shown in the UI). Throws {@link IllegalArgumentException}
     * for bad input, {@link IllegalStateException} when the normalized id conflicts with an
     * existing trove.
     */
    public DynamicTroveRegistration createDynamicTrove(String name) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        String raw = name == null ? "" : name.trim();
        if (raw.isEmpty()) {
            throw new IllegalArgumentException("name is required");
        }
        if (raw.length() > MAX_DYNAMIC_TROVE_NAME_LEN) {
            throw new IllegalArgumentException("name exceeds max length " + MAX_DYNAMIC_TROVE_NAME_LEN);
        }
        String slug = normalizeDynamicTroveName(raw);
        if (slug.isEmpty()) {
            throw new IllegalArgumentException("name must contain at least one letter or digit");
        }
        if (slug.length() > MAX_DYNAMIC_TROVE_NAME_LEN) {
            throw new IllegalArgumentException("normalized name exceeds max length " + MAX_DYNAMIC_TROVE_NAME_LEN);
        }
        synchronized (mergeLock) {
            if (isDynamicTroveSlugTakenLocked(slug)) {
                throw new IllegalStateException("A trove named \"" + slug + "\" already exists");
            }
            try {
                dynamicTroveRepository.insertTrove(slug, raw);
            } catch (DataIntegrityViolationException e) {
                throw new IllegalStateException("A trove named \"" + slug + "\" already exists", e);
            }
            dynamicTroveNames.put(slug, raw);
            dynamicTroveUpdatedAt.put(slug, java.time.Instant.now().toString());
            dynamicTroves.put(slug, List.of());
            rebuildDynamicTroveIndexLocked(slug);
        }
        log.info("Created dynamic trove id=\"{}\" name=\"{}\"", slug, raw);
        return new DynamicTroveRegistration(slug, raw, 0);
    }

    /**
     * Rename a dynamic trove's display name (id unchanged). Returns {@code false} if unknown.
     * Mirrors {@link #renameEphemeralTrove(String, String)}.
     */
    public boolean renameDynamicTrove(String troveId, String newName) {
        if (troveId == null || troveId.isBlank()) {
            return false;
        }
        String label = newName == null ? "" : newName.trim();
        if (label.isEmpty()) {
            throw new IllegalArgumentException("newName is required");
        }
        if (label.length() > MAX_DYNAMIC_TROVE_NAME_LEN) {
            throw new IllegalArgumentException("newName exceeds max length " + MAX_DYNAMIC_TROVE_NAME_LEN);
        }
        synchronized (mergeLock) {
            String id = troveId.trim();
            if (!dynamicTroveNames.containsKey(id)) {
                return false;
            }
            List<SearchResult> renamed = dynamicTroves.getOrDefault(id, List.of()).stream()
                    .map(r -> new SearchResult(r.id(), r.itemType(), r.title(), r.snippet(),
                            label, r.troveId(), r.hasThumbnail(), r.thumbnailUrl(),
                            r.largeImageUrl(), r.rawSourceItem(), r.files(), r.itemUrl(), r.extraFields()))
                    .toList();
            dynamicTroveRepository.updateTroveName(id, label);
            dynamicTroveNames.put(id, label);
            dynamicTroveUpdatedAt.put(id, java.time.Instant.now().toString());
            dynamicTroves.put(id, renamed);
            rebuildDynamicTroveIndexLocked(id);
        }
        log.info("Renamed dynamic trove \"{}\" → \"{}\"", troveId, label);
        return true;
    }

    /** True if any trove id or display name collides with this normalized dynamic-trove slug. */
    private boolean isDynamicTroveSlugTakenLocked(String slug) {
        if (dynamicTroveNames.containsKey(slug)) {
            return true;
        }
        for (String n : dynamicTroveNames.values()) {
            if (n != null && slug.equals(normalizeDynamicTroveName(n))) {
                return true;
            }
        }
        if (ephemeralTroves.containsKey(slug)) {
            return true;
        }
        for (List<SearchResult> list : ephemeralTroves.values()) {
            if (!list.isEmpty()) {
                String n = list.get(0).trove();
                if (n != null && (slug.equalsIgnoreCase(n) || slug.equals(normalizeDynamicTroveName(n)))) {
                    return true;
                }
            }
        }
        for (SearchResult r : persistedResults) {
            if (r.troveId() != null && slug.equals(r.troveId())) {
                return true;
            }
            String n = r.trove();
            if (n != null && (slug.equalsIgnoreCase(n) || slug.equals(normalizeDynamicTroveName(n)))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Convert an existing (non-dynamic) trove into a dynamic trove containing a snapshot of its
     * current contents, reusing the same id. Unlike {@link #createDynamicTrove}, this
     * intentionally bypasses {@link #isDynamicTroveSlugTakenLocked} — reusing the source's id is
     * the whole point. Works for both S3-backed and ephemeral (local-directory) source troves.
     */
    public DynamicTroveRegistration convertTroveToDynamic(String troveId) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        if (troveId == null || troveId.isBlank()) {
            throw new IllegalArgumentException("troveId is required");
        }
        String id = troveId.trim();
        List<String> titles;
        String displayName;
        boolean wasEphemeral;
        boolean wasS3Backed;
        synchronized (mergeLock) {
            if (dynamicTroveNames.containsKey(id)) {
                throw new IllegalStateException("Trove \"" + id + "\" is already dynamic");
            }
            List<SearchResult> source = allResults.stream()
                    .filter(r -> id.equals(r.troveId()))
                    .toList();
            if (source.isEmpty()) {
                throw new IllegalArgumentException("Unknown trove: " + id);
            }
            displayName = source.get(0).trove();
            titles = source.stream().map(SearchResult::title).toList();
            wasEphemeral = ephemeralTroves.containsKey(id);
            wasS3Backed = persistedResults.stream().anyMatch(r -> id.equals(r.troveId()));

            try {
                dynamicTroveRepository.insertTrove(id, displayName);
            } catch (DataIntegrityViolationException e) {
                throw new IllegalStateException("Trove \"" + id + "\" already exists as dynamic", e);
            }
            java.time.Instant addedOn = java.time.Instant.now();
            dynamicTroveRepository.insertItems(id, titles, addedOn);
            dynamicTroveNames.put(id, displayName);
            dynamicTroveUpdatedAt.put(id, java.time.Instant.now().toString());
            dynamicTroves.put(id, titles.stream()
                    .map(t -> dynamicItemToSearchResult(t, id, displayName, addedOn))
                    .toList());
            rebuildMergedIndexLocked();
        }
        log.info("Converted trove \"{}\" to dynamic ({} items, ephemeral={}, s3={})",
                id, titles.size(), wasEphemeral, wasS3Backed);

        if (wasEphemeral) {
            // Reuses existing cleanup (sister-trove associations, cliCreatedEphemeralTroveIds,
            // troveSourceDocuments) and does its own rebuildMergedIndexLocked(); ephemeral troves
            // aren't reloaded from any external source, so no further action is needed.
            removeEphemeralTrove(id);
        }
        if (wasS3Backed) {
            // Strips the old S3-backed rows from persistedResults and re-triggers the skip-check
            // in loadFromS3/loadFromClasspath, so the stale copy doesn't resurface.
            reloadDataPartial(Set.of(id), null, null);
        }
        return new DynamicTroveRegistration(id, displayName, titles.size());
    }

    /** Remove a dynamic trove and its items. Returns false if unknown. */
    public boolean removeDynamicTrove(String troveId) {
        if (dynamicTroveRepository == null || troveId == null || troveId.isBlank()) {
            return false;
        }
        String id = troveId.trim();
        synchronized (mergeLock) {
            if (!dynamicTroveNames.containsKey(id)) {
                return false;
            }
            dynamicTroveRepository.deleteTrove(id);
            dynamicTroveNames.remove(id);
            dynamicTroveUpdatedAt.remove(id);
            dynamicTroves.remove(id);
            rebuildDynamicTroveIndexLocked(id);
        }
        log.info("Removed dynamic trove \"{}\"", id);
        return true;
    }

    /**
     * Normalize a dynamic-trove item title for uniqueness: trim, collapse all whitespace runs to a
     * single space, then case-fold with {@link java.util.Locale#ROOT}.
     */
    public static String normalizeDynamicTroveItemTitle(String title) {
        if (title == null) {
            return "";
        }
        String collapsed = title.trim().replaceAll("\\s+", " ");
        return collapsed.toLowerCase(java.util.Locale.ROOT);
    }

    public DynamicTroveItemRegistration addDynamicTroveItem(String troveId, String title) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        if (troveId == null || troveId.isBlank()) {
            throw new IllegalArgumentException("troveId is required");
        }
        String titleTrimmed = title == null ? "" : title.trim();
        if (titleTrimmed.isEmpty()) {
            throw new IllegalArgumentException("title is required");
        }
        if (titleTrimmed.length() > MAX_DYNAMIC_ITEM_TITLE_LEN) {
            throw new IllegalArgumentException("title exceeds max length " + MAX_DYNAMIC_ITEM_TITLE_LEN);
        }
        String normalized = normalizeDynamicTroveItemTitle(titleTrimmed);
        if (normalized.isEmpty()) {
            throw new IllegalArgumentException("title is required");
        }
        String id = troveId.trim();
        synchronized (mergeLock) {
            String troveName = dynamicTroveNames.get(id);
            if (troveName == null) {
                throw new IllegalArgumentException("Unknown dynamic trove: " + id);
            }
            List<SearchResult> existing = dynamicTroves.getOrDefault(id, List.of());
            for (SearchResult r : existing) {
                if (normalized.equals(normalizeDynamicTroveItemTitle(r.title()))) {
                    throw new IllegalStateException(
                            "An item with that title already exists in this trove (normalized form must be unique)");
                }
            }
            java.time.Instant addedOn = java.time.Instant.now();
            dynamicTroveRepository.insertItem(id, titleTrimmed, addedOn);
            SearchResult result = dynamicItemToSearchResult(titleTrimmed, id, troveName, addedOn);
            List<SearchResult> updated = new ArrayList<>(existing.size() + 1);
            updated.addAll(existing);
            updated.add(result);
            dynamicTroves.put(id, List.copyOf(updated));
            touchDynamicTroveLocked(id);
            rebuildDynamicTroveIndexLocked(id);
        }
        log.info("Added item title=\"{}\" to dynamic trove \"{}\"", titleTrimmed, id);
        // id mirrors title for API clients that still read a registration "id" field.
        return new DynamicTroveItemRegistration(titleTrimmed, id, titleTrimmed);
    }

    /**
     * Bulk-add titles to a dynamic trove in one transaction/index rebuild. Titles whose normalized
     * form already exists in the trove (or earlier in this request) are skipped and returned in
     * {@link DynamicTroveItemBulkLoadResult#duplicates()}.
     */
    public DynamicTroveItemBulkLoadResult addDynamicTroveItemsBulk(String troveId, List<String> titles) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        if (troveId == null || troveId.isBlank()) {
            throw new IllegalArgumentException("troveId is required");
        }
        if (titles == null) {
            throw new IllegalArgumentException("titles is required");
        }
        if (titles.size() > MAX_DYNAMIC_BULK_ITEMS) {
            throw new IllegalArgumentException("titles size exceeds limit " + MAX_DYNAMIC_BULK_ITEMS);
        }
        String id = troveId.trim();
        List<String> added = new ArrayList<>();
        List<String> duplicates = new ArrayList<>();
        synchronized (mergeLock) {
            String troveName = dynamicTroveNames.get(id);
            if (troveName == null) {
                throw new IllegalArgumentException("Unknown dynamic trove: " + id);
            }
            List<SearchResult> existing = dynamicTroves.getOrDefault(id, List.of());
            Set<String> normalizedPresent = new HashSet<>();
            for (SearchResult r : existing) {
                String n = normalizeDynamicTroveItemTitle(r.title());
                if (!n.isEmpty()) {
                    normalizedPresent.add(n);
                }
            }
            List<SearchResult> updated = new ArrayList<>(existing);
            java.time.Instant addedOn = java.time.Instant.now();
            for (String title : titles) {
                String titleTrimmed = title == null ? "" : title.trim();
                if (titleTrimmed.isEmpty()) {
                    continue;
                }
                if (titleTrimmed.length() > MAX_DYNAMIC_ITEM_TITLE_LEN) {
                    throw new IllegalArgumentException(
                            "title exceeds max length " + MAX_DYNAMIC_ITEM_TITLE_LEN);
                }
                String normalized = normalizeDynamicTroveItemTitle(titleTrimmed);
                if (normalized.isEmpty()) {
                    continue;
                }
                if (normalizedPresent.contains(normalized)) {
                    duplicates.add(titleTrimmed);
                    continue;
                }
                added.add(titleTrimmed);
                normalizedPresent.add(normalized);
                updated.add(dynamicItemToSearchResult(titleTrimmed, id, troveName, addedOn));
            }
            if (!added.isEmpty()) {
                dynamicTroveRepository.insertItems(id, added, addedOn);
                dynamicTroves.put(id, List.copyOf(updated));
                touchDynamicTroveLocked(id);
                rebuildDynamicTroveIndexLocked(id);
            }
        }
        log.info(
                "Bulk-loaded {} item(s) into dynamic trove \"{}\" ({} duplicate(s) skipped)",
                added.size(),
                id,
                duplicates.size());
        return new DynamicTroveItemBulkLoadResult(
                id, added.size(), List.copyOf(added), List.copyOf(duplicates));
    }

    /**
     * Remove one item from a dynamic trove by title. Matching uses the same normalization as
     * uniqueness (case-insensitive, collapsed whitespace); the stored title row is deleted.
     * Returns false if trove or item unknown.
     */
    public boolean removeDynamicTroveItem(String troveId, String title) {
        if (dynamicTroveRepository == null || troveId == null || troveId.isBlank()
                || title == null || title.isBlank()) {
            return false;
        }
        String tid = troveId.trim();
        String normalized = normalizeDynamicTroveItemTitle(title);
        if (normalized.isEmpty()) {
            return false;
        }
        synchronized (mergeLock) {
            if (!dynamicTroveNames.containsKey(tid)) {
                return false;
            }
            List<SearchResult> existing = dynamicTroves.getOrDefault(tid, List.of());
            String storedTitle = null;
            for (SearchResult r : existing) {
                if (normalized.equals(normalizeDynamicTroveItemTitle(r.title()))) {
                    storedTitle = r.title();
                    break;
                }
            }
            if (storedTitle == null) {
                return false;
            }
            int deleted = dynamicTroveRepository.deleteItem(tid, storedTitle);
            if (deleted == 0) {
                return false;
            }
            final String toRemove = storedTitle;
            List<SearchResult> updated = existing.stream()
                    .filter(r -> !toRemove.equals(r.title()))
                    .toList();
            dynamicTroves.put(tid, updated);
            touchDynamicTroveLocked(tid);
            rebuildDynamicTroveIndexLocked(tid);
        }
        log.info("Removed item title=\"{}\" from dynamic trove \"{}\"", title.trim(), tid);
        return true;
    }

    /**
     * Change one dynamic-trove item's title, keeping its added-on time and position. The item is
     * found by normalized match of {@code title}. The new title must not collide (normalized) with
     * any other item in the trove; changing only case/whitespace of the same item is allowed.
     * Records {@code editedUser} (may be null) and the time in the item's audit columns.
     * Returns null if the item is unknown. Throws {@link IllegalArgumentException} for bad input or
     * an unknown trove, {@link IllegalStateException} on a title collision.
     */
    public DynamicTroveItemRegistration editDynamicTroveItem(
            String troveId, String title, String newTitle, String editedUser) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        if (troveId == null || troveId.isBlank()) {
            throw new IllegalArgumentException("troveId is required");
        }
        String normalizedOld = normalizeDynamicTroveItemTitle(title);
        if (normalizedOld.isEmpty()) {
            throw new IllegalArgumentException("title is required");
        }
        String newTrimmed = newTitle == null ? "" : newTitle.trim();
        String normalizedNew = normalizeDynamicTroveItemTitle(newTrimmed);
        if (normalizedNew.isEmpty()) {
            throw new IllegalArgumentException("newTitle is required");
        }
        if (newTrimmed.length() > MAX_DYNAMIC_ITEM_TITLE_LEN) {
            throw new IllegalArgumentException("newTitle exceeds max length " + MAX_DYNAMIC_ITEM_TITLE_LEN);
        }
        String id = troveId.trim();
        String storedTitle = null;
        synchronized (mergeLock) {
            String troveName = dynamicTroveNames.get(id);
            if (troveName == null) {
                throw new IllegalArgumentException("Unknown dynamic trove: " + id);
            }
            List<SearchResult> existing = dynamicTroves.getOrDefault(id, List.of());
            int index = -1;
            for (int i = 0; i < existing.size(); i++) {
                String n = normalizeDynamicTroveItemTitle(existing.get(i).title());
                if (index < 0 && normalizedOld.equals(n)) {
                    index = i;
                } else if (normalizedNew.equals(n)) {
                    throw new IllegalStateException(
                            "An item with that title already exists in this trove (normalized form must be unique)");
                }
            }
            if (index < 0) {
                return null;
            }
            SearchResult old = existing.get(index);
            storedTitle = old.title();
            if (!storedTitle.equals(newTrimmed)) {
                int updatedRows = dynamicTroveRepository.updateItemTitle(id, storedTitle, newTrimmed, editedUser);
                if (updatedRows == 0) {
                    return null;
                }
                java.time.Instant addedOn = null;
                if (old.extraFields() != null && old.extraFields().get(DYNAMIC_ITEM_ADDED_ON_FIELD) != null) {
                    addedOn = java.time.Instant.parse(old.extraFields().get(DYNAMIC_ITEM_ADDED_ON_FIELD).toString());
                }
                List<SearchResult> updated = new ArrayList<>(existing);
                updated.set(index, dynamicItemToSearchResult(newTrimmed, id, troveName, addedOn));
                dynamicTroves.put(id, List.copyOf(updated));
                touchDynamicTroveLocked(id);
                rebuildDynamicTroveIndexLocked(id);
            }
        }
        log.info("Edited item title=\"{}\" -> \"{}\" in dynamic trove \"{}\"", storedTitle, newTrimmed, id);
        return new DynamicTroveItemRegistration(newTrimmed, id, newTrimmed);
    }

    /**
     * Bulk-remove titles from a dynamic trove in one transaction/index rebuild. Titles whose
     * normalized form doesn't match any item currently in the trove (or are duplicated within this
     * request) are skipped and returned in {@link DynamicTroveItemBulkDeleteResult#notFound()}.
     */
    public DynamicTroveItemBulkDeleteResult removeDynamicTroveItemsBulk(String troveId, List<String> titles) {
        if (dynamicTroveRepository == null) {
            throw new IllegalStateException("Dynamic troves are not available (no repository)");
        }
        if (troveId == null || troveId.isBlank()) {
            throw new IllegalArgumentException("troveId is required");
        }
        if (titles == null) {
            throw new IllegalArgumentException("titles is required");
        }
        if (titles.size() > MAX_DYNAMIC_BULK_ITEMS) {
            throw new IllegalArgumentException("titles size exceeds limit " + MAX_DYNAMIC_BULK_ITEMS);
        }
        String id = troveId.trim();
        List<String> removedTitles = new ArrayList<>();
        List<String> notFound = new ArrayList<>();
        synchronized (mergeLock) {
            if (!dynamicTroveNames.containsKey(id)) {
                throw new IllegalArgumentException("Unknown dynamic trove: " + id);
            }
            List<SearchResult> existing = dynamicTroves.getOrDefault(id, List.of());
            Map<String, String> normalizedToStored = new HashMap<>();
            for (SearchResult r : existing) {
                String n = normalizeDynamicTroveItemTitle(r.title());
                if (!n.isEmpty()) {
                    normalizedToStored.putIfAbsent(n, r.title());
                }
            }
            Set<String> toRemoveStored = new LinkedHashSet<>();
            Set<String> seenNormalized = new HashSet<>();
            for (String title : titles) {
                String titleTrimmed = title == null ? "" : title.trim();
                if (titleTrimmed.isEmpty()) {
                    continue;
                }
                String normalized = normalizeDynamicTroveItemTitle(titleTrimmed);
                if (normalized.isEmpty() || !seenNormalized.add(normalized)) {
                    continue;
                }
                String stored = normalizedToStored.get(normalized);
                if (stored == null) {
                    notFound.add(titleTrimmed);
                    continue;
                }
                toRemoveStored.add(stored);
                removedTitles.add(stored);
            }
            if (!toRemoveStored.isEmpty()) {
                dynamicTroveRepository.deleteItems(id, List.copyOf(toRemoveStored));
                List<SearchResult> updated = existing.stream()
                        .filter(r -> !toRemoveStored.contains(r.title()))
                        .toList();
                dynamicTroves.put(id, updated);
                touchDynamicTroveLocked(id);
                rebuildDynamicTroveIndexLocked(id);
            }
        }
        log.info(
                "Bulk-removed {} item(s) from dynamic trove \"{}\" ({} not found)",
                removedTitles.size(),
                id,
                notFound.size());
        return new DynamicTroveItemBulkDeleteResult(
                id, removedTitles.size(), List.copyOf(removedTitles), List.copyOf(notFound));
    }

    public boolean isDynamicTrove(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            return false;
        }
        return dynamicTroveNames.containsKey(troveId.trim());
    }

    private static SearchResult ephemeralItemToSearchResult(EphemeralManifestItem item, String troveId, String troveLabel) {
        String title = item.title() != null ? item.title() : "";
        String id = item.id() != null && !item.id().isBlank() ? item.id() : title;
        List<String> files = item.files() != null ? List.copyOf(item.files()) : List.of();
        return new SearchResult(
                id,
                item.itemType() != null && !item.itemType().isBlank() ? item.itemType() : "localDirItem",
                title,
                item.snippet(),
                troveLabel,
                troveId,
                false,
                null,
                null,
                null,
                files,
                item.itemUrl(),
                item.extraFields() != null && !item.extraFields().isEmpty() ? Map.copyOf(item.extraFields()) : null
        );
    }

    /** When troves come from S3, fail fast if any required AWS env var is missing. */
    private void requireS3EnvVars() {
        List<String> missing = new ArrayList<>();
        if (blank(environment.getProperty("AWS_ACCESS_KEY_ID"))) {
            missing.add("AWS_ACCESS_KEY_ID");
        }
        if (blank(environment.getProperty("AWS_SECRET_ACCESS_KEY"))) {
            missing.add("AWS_SECRET_ACCESS_KEY");
        }
        if (blank(environment.getProperty("AWS_REGION"))) {
            missing.add("AWS_REGION");
        }
        if (!missing.isEmpty()) {
            throw new IllegalStateException(
                "Troves come from S3 (" + troveSource() + ") but required environment variables are not set: " + missing
                + ". Set them before starting the application.");
        }
    }

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }

    private static boolean isInterruptedOrAborted(Throwable t) {
        for (Throwable x = t; x != null; x = x.getCause()) {
            if (x.getMessage() != null && x.getMessage().contains("Thread was interrupted")) {
                return true;
            }
        }
        return false;
    }

    /**
     * Full-text body for indexing and non-Lucene matching: title, snippet, and concatenated non-null
     * {@link SearchResult#extraFields()} values (same coverage as title/snippet for search).
     */
    private static String searchableBodyText(SearchResult r) {
        String title = r.title() != null ? r.title() : "";
        String snippet = r.snippet() != null ? r.snippet() : "";
        String extra = extraFieldValuesForSearch(r.extraFields());
        if (extra.isEmpty()) {
            return (title + " " + snippet).trim();
        }
        return (title + " " + snippet + " " + extra).trim();
    }

    private static String extraFieldValuesForSearch(Map<String, Object> extraFields) {
        if (extraFields == null || extraFields.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, Object> e : extraFields.entrySet()) {
            // Timestamps would make every dynamic item match numeric queries like "2026".
            if (DYNAMIC_ITEM_ADDED_ON_FIELD.equals(e.getKey())) {
                continue;
            }
            appendExtraFieldValue(sb, e.getValue());
        }
        return sb.toString();
    }

    /** Flatten extra field values into indexable text (supports lists for e.g. subtitle languages). */
    private static void appendExtraFieldValue(StringBuilder sb, Object v) {
        if (v == null) {
            return;
        }
        if (v instanceof Iterable<?> iterable && !(v instanceof CharSequence)) {
            for (Object elem : iterable) {
                appendExtraFieldValue(sb, elem);
            }
            return;
        }
        String s = String.valueOf(v);
        if (s.isBlank()) {
            return;
        }
        if (sb.length() > 0) {
            sb.append(' ');
        }
        sb.append(s);
    }

    /** Index the given results; each doc stores its position in {@code from} as {@code idx}. */
    private IndexPart buildIndexPart(List<SearchResult> from) {
        if (from == null || from.isEmpty()) {
            return IndexPart.EMPTY;
        }
        List<SearchResult> items = List.copyOf(from);
        try {
            Directory dir = new ByteBuffersDirectory();
            IndexWriterConfig config = new IndexWriterConfig(luceneIndexAnalyzer);
            config.setOpenMode(IndexWriterConfig.OpenMode.CREATE);
            try (IndexWriter writer = new IndexWriter(dir, config)) {
                final String contentField = "content";
                final String troveIdField = "troveId";
                final String idxField = "idx";
                for (int i = 0; i < items.size(); i++) {
                    SearchResult r = items.get(i);
                    Document doc = new Document();
                    String indexedText = searchableBodyText(r);
                    doc.add(new TextField(contentField, indexedText, Field.Store.NO));
                    doc.add(new StringField(troveIdField, r.troveId() != null ? r.troveId() : "", Field.Store.NO));
                    doc.add(new StoredField(idxField, i));
                    writer.addDocument(doc);
                }
                writer.commit();
            }
            log.info("Lucene index built: {} documents", items.size());
            return new IndexPart(items, DirectoryReader.open(dir));
        } catch (IOException e) {
            log.error("Failed to build Lucene index: {}", e.getMessage(), e);
            // Keep the items searchable by the substring fallback's view of allResults; no index hits.
            return new IndexPart(items, null);
        }
    }

    private static Set<String> parseTroveIds(String value) {
        if (value == null || value.isBlank()) return Set.of();
        return Arrays.stream(value.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
    }

    private Set<String> referenceTroveIdSet() {
        return parseTroveIds(referenceTroveIds);
    }

    private boolean isRequiredReferenceTrove(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            return false;
        }
        String trimmed = troveId.trim();
        String languageTroveId = languageCodeLookup.getLanguageTroveId();
        if (!languageTroveId.isEmpty() && languageTroveId.equalsIgnoreCase(trimmed)) {
            return true;
        }
        return referenceTroveIdSet().contains(trimmed);
    }

    private boolean shouldSkipTrove(String troveId, Set<String> onlyIds, Set<String> excludeIds) {
        if (isRequiredReferenceTrove(troveId)) {
            return false;
        }
        if (!onlyIds.isEmpty() && !onlyIds.contains(troveId)) {
            return true;
        }
        return excludeIds.contains(troveId);
    }

    private List<SearchResult> applyLanguageEnrichment(List<SearchResult> results) {
        if (!languageCodeLookup.isConfigured() || results == null || results.isEmpty()) {
            return results;
        }
        String languageTroveId = languageCodeLookup.getLanguageTroveId();
        List<SearchResult> languageItems = results.stream()
                .filter(r -> r.troveId() != null && languageTroveId.equalsIgnoreCase(r.troveId()))
                .toList();
        languageCodeLookup.rebuild(languageItems);
        if (languageItems.isEmpty()) {
            log.warn("Language trove \"{}\" has no indexed items; subtitle language names will not resolve",
                    languageTroveId);
        } else if (languageCodeLookup.lookupSize() == 0) {
            log.warn("Language code lookup map is empty after loading {} items from trove \"{}\"",
                    languageItems.size(), languageTroveId);
        }
        return enrichLanguageDisplays(results);
    }

    private Set<String> requiredReferenceTroveIds() {
        Set<String> ids = new LinkedHashSet<>(referenceTroveIdSet());
        String languageTroveId = languageCodeLookup.getLanguageTroveId();
        if (!languageTroveId.isEmpty()) {
            ids.add(languageTroveId);
        }
        return ids;
    }

    /**
     * Load configured reference troves (e.g. language codes) when absent from the main load set
     * (S3 manifest omit, MORSOR_INCLUDE_TROVE_IDS, etc.). Falls back to {@code classpath:reference/}.
     */
    private void loadMissingReferenceTroves(
            List<SearchResult> combined,
            Set<String> loadedTroveIds,
            List<String> loadErrors) {
        for (String refId : requiredReferenceTroveIds()) {
            if (refId.isBlank() || loadedTroveIds.contains(refId)) {
                continue;
            }
            if (loadReferenceTroveFromFallback(refId, combined, loadedTroveIds, loadErrors)) {
                log.info("Loaded reference trove \"{}\" from bundled fallback", refId);
            } else {
                log.warn("Reference trove \"{}\" is not loaded; language name lookup will be unavailable", refId);
            }
        }
    }

    private boolean loadReferenceTroveFromFallback(
            String refId,
            List<SearchResult> combined,
            Set<String> loadedTroveIds,
            List<String> loadErrors) {
        String location = "classpath:reference/" + refId + ".json";
        try {
            Resource[] resources = resourceResolver.getResources(location);
            for (Resource resource : resources) {
                if (resource == null || !resource.exists()) {
                    continue;
                }
                if (ingestTroveResource(resource, refId, combined, loadedTroveIds, loadErrors)) {
                    return true;
                }
            }
        } catch (IOException e) {
            log.debug("Could not resolve reference trove at {}: {}", location, e.getMessage());
            loadErrors.add(refId + " (reference fallback): " + e.getMessage());
        }
        return false;
    }

    private boolean ingestTroveResource(
            Resource resource,
            String expectedTroveId,
            List<SearchResult> combined,
            Set<String> loadedTroveIds,
            List<String> loadErrors) {
        try (InputStream in = resource.getInputStream()) {
            JsonNode root = objectMapper.readTree(in);
            String troveId = troveIdFromCollectionNode(root);
            if (troveId == null || troveId.isEmpty()) {
                troveId = expectedTroveId;
            }
            storeTroveSourceDocuments(root, troveId);
            List<SearchResult> results = CollectionToSearchResultMapper.mapRootToSearchResults(root);
            log.info("Loaded reference trove \"{}\": {} records from {}", troveId, results.size(), resource.getDescription());
            loadedTroveIds.add(troveId);
            combined.addAll(results);
            return true;
        } catch (Exception e) {
            log.error("Failed to load reference trove from {}: {}", resource.getDescription(), e.getMessage(), e);
            String source = resource.getFilename() != null ? resource.getFilename() : resource.getDescription();
            loadErrors.add(source + ": " + e.getMessage());
            return false;
        }
    }

    private List<SearchResult> enrichLanguageDisplays(List<SearchResult> results) {
        if (!languageCodeLookup.isConfigured() || results == null || results.isEmpty()) {
            return results;
        }
        return results.stream().map(this::enrichLanguageDisplay).toList();
    }

    private SearchResult enrichLanguageDisplay(SearchResult result) {
        Map<String, Object> extra = result.extraFields();
        if (extra == null || !extra.containsKey("subtitles")) {
            return result;
        }
        List<String> display = languageCodeLookup.resolveList(extra.get("subtitles"));
        if (display.isEmpty()) {
            return result;
        }
        Map<String, Object> enrichedExtra = new LinkedHashMap<>(extra);
        enrichedExtra.put(LanguageCodeLookup.DISPLAY_FIELD, display);
        return new SearchResult(
                result.id(),
                result.itemType(),
                result.title(),
                result.snippet(),
                result.trove(),
                result.troveId(),
                result.hasThumbnail(),
                result.thumbnailUrl(),
                result.largeImageUrl(),
                result.rawSourceItem(),
                result.files(),
                result.itemUrl(),
                enrichedExtra);
    }

    private void loadFromS3(
            List<SearchResult> combined,
            Set<String> onlyIds,
            Set<String> excludeIds,
            BiConsumer<Integer, Integer> progress,
            Set<String> loadedTroveIds,
            List<String> loadErrors,
            Set<String> dynamicTroveIds) {
        log.info("Loading from S3");
        // Region from AWS_REGION env var (e.g. us-west-2); fallback for local runs without it set
        String region = System.getenv().getOrDefault("AWS_REGION", "us-west-2");
        try (S3Client s3 = S3Client.builder()
                .region(Region.of(region))
                .build()) {
            String trovesContent;
            try (ResponseInputStream<GetObjectResponse> stream = s3.getObject(
                    GetObjectRequest.builder().bucket(troveSource().bucket()).key(TROVES_LIST_KEY).build())) {
                trovesContent = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
            }
            JsonNode root = objectMapper.readTree(trovesContent);
            List<JsonNode> troveEntries;
            if (root.has("troves") && root.get("troves").isArray()) {
                troveEntries = StreamSupport.stream(root.get("troves").spliterator(), false).toList();
            } else if (root.isArray()) {
                troveEntries = StreamSupport.stream(root.spliterator(), false).toList();
            } else {
                troveEntries = List.of(root);
            }
            log.info("Troves manifest: {} entries", troveEntries.size());
            if (troveEntries.isEmpty()) {
                log.warn("Troves manifest is empty; no data will be loaded");
            }
            List<TroveS3Key> toLoad = new ArrayList<>();
            for (JsonNode entry : troveEntries) {
                String troveId = textOrNull(entry, "id");
                if (troveId == null || troveId.isEmpty()) {
                    troveId = textOrNull(entry, "troveId");
                }
                if (troveId == null || troveId.isEmpty()) {
                    troveId = textOrNull(entry, "trove_id");
                }
                String bucketPrefix = textOrNull(entry, "bucketPrefix");
                if (bucketPrefix != null) {
                    bucketPrefix = bucketPrefix.trim();
                } else {
                    bucketPrefix = "";
                }
                if (troveId == null || troveId.isEmpty()) {
                    log.warn("Skipping trove entry with no id (tried id, troveId, trove_id); entry: {}", entry);
                    continue;
                }
                if (dynamicTroveIds.contains(troveId)) {
                    loadErrors.add("Didn't load S3 trove '" + troveId + "' superseded by dynamic trove");
                    continue;
                }
                if (shouldSkipTrove(troveId, onlyIds, excludeIds)) {
                    if (!onlyIds.isEmpty() && !onlyIds.contains(troveId)) {
                        log.debug("Skipping trove \"{}\" (not in morsor.only.trove.ids)", troveId);
                    } else {
                        log.debug("Skipping trove \"{}\" (in morsor.exclude.trove.ids)", troveId);
                    }
                    continue;
                }
                // Extract and store updateTimestamp if present
                String updateTimestamp = textOrNull(entry, "updateTimestamp");
                if (updateTimestamp != null && !updateTimestamp.isEmpty()) {
                    troveMetadata.put(troveId, updateTimestamp);
                }
                String key = bucketPrefix.isEmpty() ? troveId + ".json" : bucketPrefix + "/" + troveId + ".json";
                toLoad.add(new TroveS3Key(troveId, key));
            }
            int totalTroves = toLoad.size();
            AtomicInteger completed = progress != null ? new AtomicInteger(0) : null;
            List<SearchResult> loaded = toLoad.parallelStream()
                    .flatMap(tk -> {
                        log.info("Fetching trove from S3: key={}", tk.key);
                        try (InputStream in = s3.getObject(GetObjectRequest.builder()
                                .bucket(troveSource().bucket())
                                .key(tk.key)
                                .build())) {
                            JsonNode root2 = objectMapper.readTree(in);
                            storeTroveSourceDocuments(root2, tk.troveId);
                            List<SearchResult> results = CollectionToSearchResultMapper.mapRootToSearchResults(root2);
                            log.info("Loaded trove \"{}\": {} records", tk.troveId, results.size());
                            loadedTroveIds.add(tk.troveId);
                            if (completed != null) {
                                progress.accept(completed.incrementAndGet(), totalTroves);
                            }
                            return results.stream();
                        } catch (Exception e) {
                            if (isInterruptedOrAborted(e)) {
                                log.debug("Trove load skipped (interrupted): {}", e.getMessage());
                            } else {
                                log.error("Failed to load trove \"{}\" from S3 (key={}): {}", tk.troveId, tk.key, e.getMessage(), e);
                            }
                            loadErrors.add(tk.troveId + " (S3 key=" + tk.key + "): " + e.getMessage());
                            if (completed != null) {
                                progress.accept(completed.incrementAndGet(), totalTroves);
                            }
                            return Stream.<SearchResult>empty();
                        }
                    })
                    .toList();
            combined.addAll(loaded);
            log.info("Trove load from S3 complete: {} total records", combined.size());
        } catch (Exception e) {
            log.error("Failed to load troves list from S3 (bucket={}): {}", troveSource().bucket(), e.getMessage(), e);
            loadErrors.add("troves-manifest (bucket=" + troveSource().bucket() + "): " + e.getMessage());
        }
    }

    private void loadFromClasspath(
            List<SearchResult> combined,
            Set<String> onlyIds,
            Set<String> excludeIds,
            BiConsumer<Integer, Integer> progress,
            Set<String> loadedTroveIds,
            List<String> loadErrors,
            Set<String> dynamicTroveIds) {
        log.info("Loading trove data from: {}", troveSource().location());
        try {
            Resource[] resources = resourceResolver.getResources(troveSource().location());
            log.info("Trove data resources found: {}", resources.length);
            Arrays.sort(resources, (a, b) -> String.CASE_INSENSITIVE_ORDER.compare(
                    a.getFilename() != null ? a.getFilename() : "",
                    b.getFilename() != null ? b.getFilename() : ""));
            int total = resources.length;
            for (int i = 0; i < resources.length; i++) {
                Resource resource = resources[i];
                try (InputStream in = resource.getInputStream()) {
                    JsonNode root = objectMapper.readTree(in);
                    String troveId = troveIdFromCollectionNode(root);
                    if (troveId == null || troveId.isEmpty()) {
                        troveId = resource.getFilename() != null ? resource.getFilename() : "unknown";
                    }
                    if (dynamicTroveIds.contains(troveId)) {
                        loadErrors.add("Didn't load S3 trove '" + troveId + "' superseded by dynamic trove");
                        if (progress != null) {
                            progress.accept(i + 1, total);
                        }
                        continue;
                    }
                    if (shouldSkipTrove(troveId, onlyIds, excludeIds)) {
                        if (!onlyIds.isEmpty() && !onlyIds.contains(troveId)) {
                            log.debug("Skipping trove \"{}\" (not in morsor.only.trove.ids)", troveId);
                        } else {
                            log.debug("Skipping trove \"{}\" (in morsor.exclude.trove.ids)", troveId);
                        }
                        if (progress != null) {
                            progress.accept(i + 1, total);
                        }
                        continue;
                    }
                    storeTroveSourceDocuments(root, troveId);
                    List<SearchResult> results = CollectionToSearchResultMapper.mapRootToSearchResults(root);
                    log.info("Loaded trove \"{}\": {} records", troveId, results.size());
                    loadedTroveIds.add(troveId);
                    combined.addAll(results);
                } catch (Exception e) {
                    log.error("Failed to load trove from {}: {}", resource.getDescription(), e.getMessage(), e);
                    String source = resource.getFilename() != null ? resource.getFilename() : resource.getDescription();
                    loadErrors.add(source + ": " + e.getMessage());
                }
                if (progress != null) {
                    progress.accept(i + 1, total);
                }
            }
        } catch (Exception e) {
            log.error("Failed to resolve trove data from {}: {}", troveSource().location(), e.getMessage(), e);
            loadErrors.add("resource-resolution (" + troveSource().location() + "): " + e.getMessage());
        }
    }

    /** Boost factor for the preferred (booster) trove so its hits outrank others. */
    private static final float TROVE_BOOST_FACTOR = 1.2f;

    /** Below this primary-item count, dup/uniq analysis stays sequential (parallel overhead not worth it). */
    private static final int DUP_UNIQ_PARALLEL_MIN_ITEMS = 32;

    public List<ScoredSearchResult> search(List<String> troveIds, String query) {
        return search(troveIds, query, null);
    }

    public List<ScoredSearchResult> search(List<String> troveIds, String query, String boostTroveId) {
        Set<String> troveIdSet = troveIds == null ? Set.of() : troveIds.stream()
                .map(t -> t == null ? null : t.trim())
                .filter(t -> t != null && !t.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        String boostId = boostTroveId != null && !boostTroveId.isBlank() ? boostTroveId.trim() : null;
        SearchFieldFilters.ParsedQuery parsed = SearchFieldFilters.parse(query);
        String textQuery = parsed.textQuery();
        List<SearchFieldFilters.FieldFilter> fieldFilters = parsed.filters();
        boolean noTextQuery = textQuery.isEmpty();

        // A trailing "(YYYY)" is treated as an indeterminate-year hint, not a mandatory token:
        // candidates without a parseable year of their own still match (matching the dup-heuristic
        // in passesYearHeuristic), while candidates with a different explicit year are excluded.
        TitleWithYear queryTitleWithYear = parseTitleWithYear(textQuery);
        Integer queryYear = queryTitleWithYear.year();
        String searchTextQuery = queryYear != null ? queryTitleWithYear.core() : textQuery;

        if (noTextQuery) {
            Stream<SearchResult> stream = allResults.stream();
            if (!troveIdSet.isEmpty()) {
                stream = stream.filter(r -> r.troveId() != null && troveIdSet.contains(r.troveId()));
            }
            List<ScoredSearchResult> list = stream
                    .filter(r -> SearchFieldFilters.matches(r, fieldFilters, languageCodeLookup))
                    .map(r -> new ScoredSearchResult(r, 0.0))
                    .toList();
            return finalizeSearchResults(list, boostId);
        }

        // Regex delimited by slashes: match full title+snippet with Java Pattern (not per-term Lucene regex)
        if (SearchQueryBuilder.isRegexDelimited(textQuery)) {
            String patternStr = textQuery.substring(1, textQuery.length() - 1);
            if (!patternStr.isEmpty()) {
                try {
                    Pattern pattern = Pattern.compile(patternStr, Pattern.CASE_INSENSITIVE);
                    Stream<SearchResult> stream = allResults.stream();
                    if (!troveIdSet.isEmpty()) {
                        stream = stream.filter(r -> r.troveId() != null && troveIdSet.contains(r.troveId()));
                    }
                    List<ScoredSearchResult> out = stream
                            .filter(r -> {
                                String text = searchableBodyText(r);
                                return pattern.matcher(text).find();
                            })
                            .map(r -> new ScoredSearchResult(r, 1.0))
                            .toList();
                    return finalizeSearchResults(out, fieldFilters, boostId);
                } catch (Exception e) {
                    log.debug("Invalid regex \"{}\", falling back: {}", patternStr, e.getMessage());
                }
            }
        }

        LuceneView view = luceneView;
        if (view == null) {
            List<ScoredSearchResult> fallback = filterByQueryYear(
                    searchFallbackScored(troveIdSet, searchTextQuery, fieldFilters), queryYear);
            return finalizeSearchResults(fallback, boostId);
        }
        try {
            BooleanQuery.Builder bq = new BooleanQuery.Builder();
            if (!troveIdSet.isEmpty()) {
                List<BytesRef> terms = troveIdSet.stream().map(BytesRef::new).toList();
                bq.add(new TermInSetQuery("troveId", terms), BooleanClause.Occur.FILTER);
            }
            Query luceneTextQuery = buildFuzzyQuery(searchTextQuery);
            if (luceneTextQuery == null) {
                QueryParser parser = new QueryParser(CONTENT_FIELD, luceneAnalyzer);
                parser.setDefaultOperator(QueryParser.Operator.AND);
                luceneTextQuery = parser.parse(QueryParser.escape(searchTextQuery));
            }
            bq.add(luceneTextQuery, BooleanClause.Occur.MUST);
            if (boostId != null) {
                bq.add(new BoostQuery(new TermQuery(new Term("troveId", boostId)), TROVE_BOOST_FACTOR), BooleanClause.Occur.SHOULD);
            }
            TopDocs topDocs = view.searcher().search(bq.build(), Math.max(1, view.results().size()));
            List<ScoredSearchResult> out = new ArrayList<>(topDocs.scoreDocs.length);
            StoredFields storedFields = view.searcher().storedFields();
            for (ScoreDoc sd : topDocs.scoreDocs) {
                SearchResult hit = view.resultFor(storedFields, sd.doc);
                if (hit != null) {
                    out.add(new ScoredSearchResult(hit, sd.score));
                }
            }
            return finalizeSearchResults(filterByQueryYear(out, queryYear), fieldFilters, boostId);
        } catch (ParseException e) {
            log.debug("Lucene parse failed for query \"{}\", falling back to substring match: {}", textQuery, e.getMessage());
            List<ScoredSearchResult> fallback = filterByQueryYear(
                    searchFallbackScored(troveIdSet, searchTextQuery, fieldFilters), queryYear);
            return finalizeSearchResults(fallback, boostId);
        } catch (IOException e) {
            log.warn("Lucene search failed: {}, falling back to substring match", e.getMessage());
            List<ScoredSearchResult> fallback = filterByQueryYear(
                    searchFallbackScored(troveIdSet, searchTextQuery, fieldFilters), queryYear);
            return finalizeSearchResults(fallback, boostId);
        }
    }

    /**
     * When the query specified an explicit year (trailing "(YYYY)"), drop results whose own
     * title has a different explicit year. Results with no parseable year of their own are
     * treated as indeterminate and kept, matching {@link #passesYearHeuristic}.
     */
    private static List<ScoredSearchResult> filterByQueryYear(List<ScoredSearchResult> results, Integer queryYear) {
        if (queryYear == null || results.isEmpty()) {
            return results;
        }
        return results.stream()
                .filter(sr -> {
                    Integer candidateYear = parseTitleWithYear(
                            sr.result().title() != null ? sr.result().title() : "").year();
                    return candidateYear == null || candidateYear.equals(queryYear);
                })
                .toList();
    }

    private List<ScoredSearchResult> finalizeSearchResults(
            List<ScoredSearchResult> results,
            List<SearchFieldFilters.FieldFilter> fieldFilters,
            String boostId) {
        List<ScoredSearchResult> filtered = results.stream()
                .filter(sr -> SearchFieldFilters.matches(sr.result(), fieldFilters, languageCodeLookup))
                .toList();
        return finalizeSearchResults(filtered, boostId);
    }

    private static List<ScoredSearchResult> finalizeSearchResults(List<ScoredSearchResult> results, String boostId) {
        return boostId != null ? sortWithBoostTroveFirst(results, boostId) : results;
    }

    private static final String CONTENT_FIELD = "content";

    /**
     * Build a query that matches each token from the user query. Terms ending with {@code *}
     * are treated as prefix matches; other terms use fuzzy match. Returns null if no terms.
     * All clauses use MUST (AND semantics), suitable for user-driven search.
     */
    private Query buildFuzzyQuery(String queryTrimmed) throws IOException {
        return SearchQueryBuilder.buildQuery(queryTrimmed, luceneAnalyzer, CONTENT_FIELD);
    }

    /**
     * Like {@link #buildFuzzyQuery(String)} but with a configurable clause occurrence.
     * Pass {@code SHOULD} for similarity search so partial matches are ranked lower
     * rather than hard-excluded.
     */
    private Query buildFuzzyQuery(String queryTrimmed, BooleanClause.Occur occur) throws IOException {
        return SearchQueryBuilder.buildQuery(queryTrimmed, luceneAnalyzer, CONTENT_FIELD, occur);
    }

    /** Return a new list sorted so that results from the boosted trove come first (for no-text and regex paths). */
    private static List<ScoredSearchResult> sortWithBoostTroveFirst(List<ScoredSearchResult> list, String boostTroveId) {
        if (list == null || boostTroveId == null) {
            return list;
        }
        List<ScoredSearchResult> copy = new ArrayList<>(list);
        copy.sort((a, b) -> {
            boolean aBoost = boostTroveId.equals(a.result().troveId());
            boolean bBoost = boostTroveId.equals(b.result().troveId());
            if (aBoost == bBoost) {
                return 0;
            }
            return aBoost ? -1 : 1;
        });
        return copy;
    }

    private List<SearchResult> searchFallback(Set<String> troveIdSet, String queryTrimmed) {
        String queryLower = queryTrimmed.toLowerCase();
        Stream<SearchResult> stream = allResults.stream();
        if (!troveIdSet.isEmpty()) {
            stream = stream.filter(r -> r.troveId() != null && troveIdSet.contains(r.troveId()));
        }
        stream = stream.filter(r -> {
            String body = searchableBodyText(r).toLowerCase();
            return body.contains(queryLower);
        });
        return stream.toList();
    }

    private List<ScoredSearchResult> searchFallbackScored(
            Set<String> troveIdSet,
            String textQuery,
            List<SearchFieldFilters.FieldFilter> fieldFilters) {
        List<SearchResult> list = searchFallback(troveIdSet, textQuery);
        return list.stream()
                .filter(r -> SearchFieldFilters.matches(r, fieldFilters, languageCodeLookup))
                .map(r -> new ScoredSearchResult(r, 0.0))
                .toList();
    }

    /**
     * Find duplicate/near-duplicate items: for each item in the primary trove (matching query),
     * find similar items in the compare troves by Lucene similarity (query = primary item content).
     */
    public List<DuplicateMatchRow> searchDuplicates(String primaryTroveId, Set<String> compareTroveIds,
                                                     String query, int maxMatchesPerPrimary) {
        return searchDuplicates(primaryTroveId, compareTroveIds, query, maxMatchesPerPrimary, null);
    }

    public List<DuplicateMatchRow> searchDuplicates(String primaryTroveId, Set<String> compareTroveIds,
                                                     String query, int maxMatchesPerPrimary,
                                                     BiConsumer<Integer, Integer> progress) {
        if (primaryTroveId == null || primaryTroveId.isBlank()) {
            return List.of();
        }
        Set<String> compareSet = compareTroveIds == null ? Set.of() : compareTroveIds.stream()
                .filter(t -> t != null && !t.isBlank())
                .collect(Collectors.toUnmodifiableSet());
        if (compareSet.isEmpty()) {
            return List.of();
        }

        List<ScoredSearchResult> primaryScored = search(List.of(primaryTroveId), query != null ? query.trim() : "");
        if (primaryScored.isEmpty()) {
            return List.of();
        }

        int total = primaryScored.size();
        if (progress != null) {
            progress.accept(0, total);
        }

        int maxMatch = Math.max(1, Math.min(maxMatchesPerPrimary, 50));
        DupUniqCollected collected = analyzePrimariesForDupUniq(
                primaryScored, compareSet, maxMatch, 5, progress, "Duplicates");
        List<DuplicateMatchRow> deduped = deduplicateDuplicateRowsByGroup(collected.duplicates());
        return rerankDuplicateRows(deduped);
    }

    /**
     * When the same trove is in both primary and compare, each pair (A,B) appears as both
     * (A primary, B match) and (B primary, A match). Keep one row per duplicate group by
     * canonicalizing on the set of item ids and retaining the row whose primary has the
     * smallest id in the group.
     */
    private List<DuplicateMatchRow> deduplicateDuplicateRowsByGroup(List<DuplicateMatchRow> rows) {
        Map<String, DuplicateMatchRow> byGroup = new java.util.LinkedHashMap<>();
        for (DuplicateMatchRow row : rows) {
            TreeSet<String> group = new TreeSet<>();
            if (row.primary() != null && row.primary().id() != null) {
                group.add(row.primary().id());
            }
            for (ScoredSearchResult m : row.matches() != null ? row.matches() : List.<ScoredSearchResult>of()) {
                if (m.result() != null && m.result().id() != null) {
                    group.add(m.result().id());
                }
            }
            if (group.isEmpty()) {
                continue;
            }
            String groupKey = String.join(",", group);
            String minId = group.iterator().next();
            if (!byGroup.containsKey(groupKey) || (row.primary() != null && minId.equals(row.primary().id()))) {
                byGroup.put(groupKey, row);
            }
        }
        return new ArrayList<>(byGroup.values());
    }

    /**
     * Find items in the primary trove that have no match in the compare troves (converse of duplicates).
     * Uses the same similarity and year heuristic as searchDuplicates; returns primary items with zero matches.
     * Results are ranked by uniqueness: ascending "nearest miss" score (lowest score = most unique first).
     * The nearest miss is the best similarity score among compare-trove items that were rejected by the year heuristic.
     */
    public List<UniqueResult> searchUniques(String primaryTroveId, Set<String> compareTroveIds, String query) {
        return searchUniques(primaryTroveId, compareTroveIds, query, null);
    }

    public List<UniqueResult> searchUniques(String primaryTroveId, Set<String> compareTroveIds, String query,
                                            BiConsumer<Integer, Integer> progress) {
        if (primaryTroveId == null || primaryTroveId.isBlank()) {
            return List.of();
        }
        Set<String> compareSet = compareTroveIds == null ? Set.of() : compareTroveIds.stream()
                .filter(t -> t != null && !t.isBlank())
                .collect(Collectors.toUnmodifiableSet());
        if (compareSet.isEmpty()) {
            return List.of();
        }

        List<ScoredSearchResult> primaryScored = search(List.of(primaryTroveId), query != null ? query.trim() : "");
        if (primaryScored.isEmpty()) {
            return List.of();
        }

        int total = primaryScored.size();
        if (progress != null) {
            progress.accept(0, total);
        }

        DupUniqCollected collected = analyzePrimariesForDupUniq(
                primaryScored, compareSet, 50, 50, progress, "Uniques");
        List<UniqueResult> uniquesWithScore = new ArrayList<>(collected.uniques());
        uniquesWithScore.sort(java.util.Comparator.comparingDouble(UniqueResult::score));
        return uniquesWithScore;
    }

    /**
     * One-pass computation of both duplicates and uniques for the same (primary, compare, query).
     * Used so that a dups request populates the cache for the corresponding uniques request and vice versa.
     * Duplicate rows are stored with up to 50 matches each; callers may trim to a smaller maxMatches when returning.
     */
    public DupUniqPair searchDuplicatesAndUniques(String primaryTroveId, Set<String> compareTroveIds, String query,
                                                   BiConsumer<Integer, Integer> progress) {
        if (primaryTroveId == null || primaryTroveId.isBlank()) {
            return new DupUniqPair(List.of(), List.of());
        }
        Set<String> compareSet = compareTroveIds == null ? Set.of() : compareTroveIds.stream()
                .filter(t -> t != null && !t.isBlank())
                .collect(Collectors.toUnmodifiableSet());
        if (compareSet.isEmpty()) {
            return new DupUniqPair(List.of(), List.of());
        }

        List<ScoredSearchResult> primaryScored = search(List.of(primaryTroveId), query != null ? query.trim() : "");
        if (primaryScored.isEmpty()) {
            return new DupUniqPair(List.of(), List.of());
        }

        int total = primaryScored.size();
        if (progress != null) {
            progress.accept(0, total);
        }

        final int maxMatch = 50;
        DupUniqCollected collected = analyzePrimariesForDupUniq(
                primaryScored, compareSet, maxMatch, maxMatch, progress, "Duplicates/uniques");
        List<DuplicateMatchRow> deduped = rerankDuplicateRows(deduplicateDuplicateRowsByGroup(collected.duplicates()));
        List<UniqueResult> uniquesWithScore = new ArrayList<>(collected.uniques());
        uniquesWithScore.sort(java.util.Comparator.comparingDouble(UniqueResult::score));
        return new DupUniqPair(deduped, uniquesWithScore);
    }

    private record DupUniqPerPrimaryOutcome(DuplicateMatchRow duplicate, UniqueResult unique) {}

    private record DupUniqCollected(List<DuplicateMatchRow> duplicates, List<UniqueResult> uniques) {}

    /**
     * For each primary item, run Lucene similarity against compare troves and classify as duplicate or unique.
     * Uses parallel streams when there are enough items; results are collected in primary order for stable dedup.
     */
    private DupUniqCollected analyzePrimariesForDupUniq(
            List<ScoredSearchResult> primaryScored,
            Set<String> compareSet,
            int similarityTopN,
            int duplicateMatchCap,
            BiConsumer<Integer, Integer> progress,
            String logLabel) {
        int total = primaryScored.size();
        DupUniqPerPrimaryOutcome[] outcomes = new DupUniqPerPrimaryOutcome[total];
        if (total >= DUP_UNIQ_PARALLEL_MIN_ITEMS) {
            AtomicInteger completed = new AtomicInteger(0);
            IntStream.range(0, total).parallel().forEach(i -> {
                outcomes[i] = analyzePrimaryForDupUniq(
                        primaryScored.get(i).result(), compareSet, similarityTopN, duplicateMatchCap);
                reportDupUniqProgress(completed.incrementAndGet(), total, progress, logLabel);
            });
        } else {
            for (int i = 0; i < total; i++) {
                outcomes[i] = analyzePrimaryForDupUniq(
                        primaryScored.get(i).result(), compareSet, similarityTopN, duplicateMatchCap);
                reportDupUniqProgress(i + 1, total, progress, logLabel);
            }
        }
        List<DuplicateMatchRow> dupRows = new ArrayList<>();
        List<UniqueResult> uniquesWithScore = new ArrayList<>();
        for (DupUniqPerPrimaryOutcome outcome : outcomes) {
            if (outcome.duplicate() != null) {
                dupRows.add(outcome.duplicate());
            }
            if (outcome.unique() != null) {
                uniquesWithScore.add(outcome.unique());
            }
        }
        return new DupUniqCollected(dupRows, uniquesWithScore);
    }

    private DupUniqPerPrimaryOutcome analyzePrimaryForDupUniq(
            SearchResult primary,
            Set<String> compareSet,
            int similarityTopN,
            int duplicateMatchCap) {
        List<ScoredSearchResult> rawMatches = findSimilarInTroves(primary, compareSet, similarityTopN);
        List<ScoredSearchResult> filtered = filterMatchesByYearHeuristic(primary, rawMatches);
        if (!filtered.isEmpty()) {
            int cap = Math.max(1, duplicateMatchCap);
            List<ScoredSearchResult> capped = filtered.stream().limit(cap).toList();
            // Within the capped candidate set, float near-matches (canonicalized title equal to the
            // primary's, ignoring an optional trailing year) to the top; stable sort preserves each
            // group's original score-descending order otherwise.
            List<ScoredSearchResult> matches = capped.stream()
                    .sorted(java.util.Comparator.comparing(
                            (ScoredSearchResult m) -> isNearMatchModuloYear(primary, m.result()) ? 0 : 1))
                    .toList();
            return new DupUniqPerPrimaryOutcome(new DuplicateMatchRow(primary, matches), null);
        }
        double nearestMiss = rawMatches.isEmpty() ? 0.0
                : rawMatches.stream().mapToDouble(ScoredSearchResult::score).max().orElse(0.0);
        TitleWithYear primaryParsed = parseTitleWithYear(primary.title() != null ? primary.title() : "");
        List<ScoredSearchResult> topNearMisses = rawMatches.stream()
                .sorted(java.util.Comparator.comparingDouble(ScoredSearchResult::score).reversed())
                .filter(m -> !isYearOnlyMatch(primaryParsed, m.result().title() != null ? m.result().title() : "",
                        titleOverlapRatio, titleOverlapMinTokens))
                .limit(5)
                .toList();
        return new DupUniqPerPrimaryOutcome(null, new UniqueResult(primary, nearestMiss, topNearMisses));
    }

    private void reportDupUniqProgress(
            int completed,
            int total,
            BiConsumer<Integer, Integer> progress,
            String logLabel) {
        if (progress != null && (completed % 31 == 0 || completed == total)) {
            progress.accept(completed, total);
        }
        if (completed % 500 == 0) {
            log.info("{} analysis: {}/{} items", logLabel, completed, total);
        }
    }

    /**
     * Heuristic: if a title ends with (YYYY), the year alone does not make a match.
     * - Both have years and they differ → reject.
     * - Primary has year: candidate core text must match primary core (one contains the other or equal).
     * - Primary has no year: no extra filter.
     */
    private List<ScoredSearchResult> filterMatchesByYearHeuristic(SearchResult primary, List<ScoredSearchResult> matches) {
        TitleWithYear primaryParsed = parseTitleWithYear(primary.title() != null ? primary.title() : "");
        return matches.stream()
                .filter(m -> passesYearHeuristic(primaryParsed, m.result().title() != null ? m.result().title() : "",
                        titleOverlapRatio, titleOverlapMinTokens))
                .toList();
    }

    private static final Pattern YEAR_SUFFIX = Pattern.compile("\\s*\\((\\d{4})\\)\\s*$");

    private record TitleWithYear(String core, Integer year) {}

    private static TitleWithYear parseTitleWithYear(String title) {
        if (title == null || title.isBlank()) return new TitleWithYear("", null);
        java.util.regex.Matcher m = YEAR_SUFFIX.matcher(title);
        if (m.find()) {
            String core = title.substring(0, m.start()).trim();
            int y = Integer.parseInt(m.group(1));
            return new TitleWithYear(core, y);
        }
        return new TitleWithYear(title.trim(), null);
    }

    private static boolean passesYearHeuristic(TitleWithYear primary, String candidateTitle,
                                               double overlapRatio, int minSharedTokens) {
        TitleWithYear candidate = parseTitleWithYear(candidateTitle);
        if (primary.year != null && candidate.year != null && !primary.year.equals(candidate.year)) {
            return false;
        }
        if (primary.year != null) {
            return coreTextMatch(primary.core, candidate.core, overlapRatio, minSharedTokens);
        }
        return true;
    }

    /** True if candidate matches only on year (same year, core text does not match). Exclude from near-miss UI. */
    private static boolean isYearOnlyMatch(TitleWithYear primary, String candidateTitle,
                                           double overlapRatio, int minSharedTokens) {
        TitleWithYear candidate = parseTitleWithYear(candidateTitle);
        if (primary.year == null || candidate.year == null || !primary.year.equals(candidate.year)) {
            return false;
        }
        return !coreTextMatch(primary.core, candidate.core, overlapRatio, minSharedTokens);
    }

    private static List<DuplicateMatchRow> rerankDuplicateRows(List<DuplicateMatchRow> rows) {
        if (rows == null || rows.isEmpty()) {
            return List.of();
        }
        List<DuplicateMatchRow> exactFirst = new ArrayList<>(rows.size());
        List<DuplicateMatchRow> yearSuffixSecond = new ArrayList<>(rows.size());
        List<DuplicateMatchRow> others = new ArrayList<>(rows.size());
        for (DuplicateMatchRow row : rows) {
            if (hasExactPrimaryMatch(row)) {
                exactFirst.add(row);
            } else if (hasExactPrimaryMatchModuloYearSuffix(row)) {
                yearSuffixSecond.add(row);
            } else {
                others.add(row);
            }
        }
        List<DuplicateMatchRow> out = new ArrayList<>(rows.size());
        for (int i = 0; i < exactFirst.size(); i++) {
            DuplicateMatchRow row = exactFirst.get(i);
            out.add(new DuplicateMatchRow(row.primary(), row.matches(), "1." + (i + 1)));
        }
        for (int i = 0; i < yearSuffixSecond.size(); i++) {
            DuplicateMatchRow row = yearSuffixSecond.get(i);
            out.add(new DuplicateMatchRow(row.primary(), row.matches(), "2." + (i + 1)));
        }
        for (int i = 0; i < others.size(); i++) {
            DuplicateMatchRow row = others.get(i);
            out.add(new DuplicateMatchRow(row.primary(), row.matches(), "9." + (i + 1)));
        }
        return out;
    }

    private static boolean hasExactPrimaryMatch(DuplicateMatchRow row) {
        if (row == null || row.primary() == null || row.primary().title() == null || row.primary().title().isBlank()) {
            return false;
        }
        String primaryTitle = normalizeForRerankComparison(row.primary().title());
        if (primaryTitle.isEmpty()) {
            return false;
        }
        for (ScoredSearchResult match : row.matches() != null ? row.matches() : List.<ScoredSearchResult>of()) {
            if (match != null && match.result() != null && match.result().title() != null
                    && primaryTitle.equals(normalizeForRerankComparison(match.result().title()))) {
                return true;
            }
        }
        return false;
    }

    /** True if candidate's canonicalized title-core equals the primary's, ignoring an optional trailing year. */
    private static boolean isNearMatchModuloYear(SearchResult primary, SearchResult candidate) {
        if (primary == null || primary.title() == null || primary.title().isBlank()) {
            return false;
        }
        if (candidate == null || candidate.title() == null || candidate.title().isBlank()) {
            return false;
        }
        String primaryCore = normalizeForRerankComparison(parseTitleWithYear(primary.title()).core());
        if (primaryCore.isEmpty()) {
            return false;
        }
        String candidateCore = normalizeForRerankComparison(parseTitleWithYear(candidate.title()).core());
        return primaryCore.equals(candidateCore);
    }

    private static boolean hasExactPrimaryMatchModuloYearSuffix(DuplicateMatchRow row) {
        if (row == null || row.primary() == null || row.primary().title() == null || row.primary().title().isBlank()) {
            return false;
        }
        TitleWithYear primary = parseTitleWithYear(row.primary().title());
        String primaryCore = normalizeForRerankComparison(primary.core());
        String primaryFull = normalizeForRerankComparison(row.primary().title());
        if (primaryCore.isEmpty()) {
            return false;
        }
        for (ScoredSearchResult match : row.matches() != null ? row.matches() : List.<ScoredSearchResult>of()) {
            if (match == null || match.result() == null || match.result().title() == null || match.result().title().isBlank()) {
                continue;
            }
            String candidateFull = normalizeForRerankComparison(match.result().title());
            if (candidateFull.equals(primaryFull)) {
                continue;
            }
            TitleWithYear candidate = parseTitleWithYear(match.result().title());
            if (primaryCore.equals(normalizeForRerankComparison(candidate.core()))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Normalize for rerank exactness checks:
     * - lowercase
     * - strip accents
     * - replace any non-alphanumeric run with a single space
     */
    private static String normalizeForRerankComparison(String s) {
        if (s == null) {
            return "";
        }
        String t = s.trim();
        if (t.isEmpty()) {
            return "";
        }
        String nfd = Normalizer.normalize(t, Normalizer.Form.NFD);
        String noAccents = nfd.replaceAll("\\p{M}", "");
        String alnumSpaced = noAccents.replaceAll("[^\\p{L}\\p{N}]+", " ");
        return alnumSpaced.replaceAll("\\s+", " ").trim().toLowerCase();
    }

    /**
     * True if two title cores refer to the same item. Beyond exact equality / substring containment,
     * this is order-insensitive and tolerant of small extra tokens: the normalized token sets must
     * share at least {@code minSharedTokens} tokens and the smaller set must be at least
     * {@code overlapRatio} contained in the larger.
     */
    private static boolean coreTextMatch(String a, String b, double overlapRatio, int minSharedTokens) {
        String na = normalizeForComparison(a != null ? a : "");
        String nb = normalizeForComparison(b != null ? b : "");
        if (na.isEmpty() || nb.isEmpty()) {
            return false;
        }
        if (na.equals(nb) || nb.contains(na) || na.contains(nb)) {
            return true;
        }
        Set<String> ta = new HashSet<>(Arrays.asList(na.split(" ")));
        Set<String> tb = new HashSet<>(Arrays.asList(nb.split(" ")));
        ta.remove("");
        tb.remove("");
        if (ta.isEmpty() || tb.isEmpty()) {
            return false;
        }
        int inter = 0;
        for (String t : ta) {
            if (tb.contains(t)) {
                inter++;
            }
        }
        if (inter < minSharedTokens) {
            return false;
        }
        int smaller = Math.min(ta.size(), tb.size());
        return ((double) inter / smaller) >= overlapRatio;
    }

    /** Lowercase, strip accents, and normalize punctuation so "Léon" vs "Leon" and "2001-" vs "2001:" compare equal. */
    private static String normalizeForComparison(String s) {
        if (s == null) {
            return "";
        }
        String t = s.trim();
        if (t.isEmpty()) {
            return "";
        }
        String nfd = Normalizer.normalize(t, Normalizer.Form.NFD);
        String noAccents = nfd.replaceAll("\\p{M}", "");
        String noPunct = noAccents.replaceAll("\\p{P}", " ");
        String collapsed = noPunct.replaceAll("\\s+", " ").trim();
        return collapsed.toLowerCase();
    }

    /** Search for items similar to the given item, restricted to the given trove IDs. Returns top N by score. */
    private List<ScoredSearchResult> findSimilarInTroves(SearchResult similarTo, Set<String> troveIds, int topN) {
        String content = (similarTo.title() != null ? similarTo.title() : "") + " "
                + (similarTo.snippet() != null ? similarTo.snippet() : "");
        String queryStr = content.trim();
        if (queryStr.isEmpty()) {
            return List.of();
        }
        LuceneView view = luceneView;
        if (view == null) {
            return List.of();
        }
        IndexSearcher searcher = view.searcher();

        try {
            BooleanQuery.Builder bq = new BooleanQuery.Builder();
            List<BytesRef> terms = troveIds.stream().map(BytesRef::new).toList();
            bq.add(new TermInSetQuery("troveId", terms), BooleanClause.Occur.FILTER);
            Query textQuery = buildFuzzyQuery(queryStr, BooleanClause.Occur.SHOULD);
            if (textQuery == null) {
                QueryParser parser = new QueryParser("content", luceneAnalyzer);
                parser.setDefaultOperator(QueryParser.Operator.OR);
                textQuery = parser.parse(QueryParser.escape(queryStr));
            }
            bq.add(textQuery, BooleanClause.Occur.MUST);
            TopDocs topDocs = searcher.search(bq.build(), topN);
            List<ScoredSearchResult> out = new ArrayList<>(topDocs.scoreDocs.length);
            StoredFields storedFields = searcher.storedFields();
            for (ScoreDoc sd : topDocs.scoreDocs) {
                SearchResult r = view.resultFor(storedFields, sd.doc);
                if (r == null || Objects.equals(r.id(), similarTo.id())) {
                    continue;
                }
                out.add(new ScoredSearchResult(r, sd.score));
            }
            return out;
        } catch (ParseException | IOException e) {
            log.debug("Similar search failed for primary \"{}\": {}", similarTo.title(), e.getMessage());
            return List.of();
        }
    }

    /**
     * Returns the ephemeral trove ID currently registered as the local sister of the given
     * non-ephemeral trove ID, or {@code null} if none is registered.
     */
    /** Returns the ephemeral trove IDs for all sisters of the given non-ephemeral trove. */
    public List<String> getSisterEphemeralTroveIds(String nonEphemeralTroveId) {
        if (nonEphemeralTroveId == null || nonEphemeralTroveId.isBlank()) {
            return List.of();
        }
        List<SisterRegistration> regs = sisterToEphemeral.get(nonEphemeralTroveId.trim());
        if (regs == null || regs.isEmpty()) {
            return List.of();
        }
        return regs.stream().map(SisterRegistration::ephemeralTroveId).toList();
    }

    /** Returns all current sister registrations, sorted by companion trove ID then ephemeral ID. */
    public List<SisterRegistration> getAllSisterRegistrations() {
        return sisterToEphemeral.values().stream()
                .flatMap(List::stream)
                .sorted(java.util.Comparator.comparing(SisterRegistration::troveId)
                        .thenComparing(SisterRegistration::ephemeralTroveId))
                .toList();
    }

    /**
     * Returns the display name for an ephemeral trove (the first item's {@code trove()} label),
     * or the trove ID itself if the trove is not found or has no items.
     */
    public String getEphemeralTroveDisplayName(String ephemeralTroveId) {
        if (ephemeralTroveId == null) {
            return null;
        }
        List<SearchResult> items = ephemeralTroves.get(ephemeralTroveId);
        if (items == null || items.isEmpty()) {
            return ephemeralTroveId;
        }
        String name = items.get(0).trove();
        return name != null ? name : ephemeralTroveId;
    }

    /** Returns every trove ID currently searchable: persisted, ephemeral, and dynamic (including empty). */
    public Set<String> getAllKnownTroveIds() {
        Set<String> ids = new java.util.HashSet<>();
        allResults.stream()
                .filter(r -> r.troveId() != null && !r.troveId().isBlank())
                .map(SearchResult::troveId)
                .forEach(ids::add);
        ids.addAll(ephemeralTroves.keySet());
        ids.addAll(dynamicTroveNames.keySet());
        return Set.copyOf(ids);
    }

    /**
     * Returns the full trove document as originally loaded (id, name, items/titles, etc.),
     * plus {@code updateTimestamp} from the troves manifest when present.
     * Returns {@code null} if the trove is unknown.
     */
    public JsonNode getTroveSourceDocument(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            return null;
        }
        String id = troveId.trim();
        String stored = troveSourceDocuments.get(id);
        if (stored != null) {
            try {
                JsonNode doc = objectMapper.readTree(stored);
                if (doc.isObject()) {
                    mergeTroveMetadataInto(id, (ObjectNode) doc);
                }
                return doc;
            } catch (JsonProcessingException e) {
                log.warn("Failed to parse stored trove document for {}: {}", id, e.getMessage());
            }
        }
        List<SearchResult> ephemeral = ephemeralTroves.get(id);
        if (ephemeral != null) {
            ObjectNode doc = buildEphemeralTroveDocumentNode(id, ephemeral.isEmpty() ? id : ephemeral.get(0).trove(), ephemeral);
            mergeTroveMetadataInto(id, doc);
            return doc;
        }
        List<SearchResult> persisted = allResults.stream()
                .filter(r -> id.equals(r.troveId()))
                .toList();
        if (persisted.isEmpty()) {
            return null;
        }
        ObjectNode doc = buildReconstructedTroveDocumentNode(id, persisted);
        mergeTroveMetadataInto(id, doc);
        return doc;
    }

    /**
     * Returns the items for the given trove ID, or {@code null} if the trove is not known.
     * Ephemeral troves are checked first; falls back to persisted results.
     */
    public List<SearchResult> getTroveItems(String troveId) {
        if (troveId == null || troveId.isBlank()) {
            return null;
        }
        List<SearchResult> ephemeral = ephemeralTroves.get(troveId.trim());
        if (ephemeral != null) {
            return ephemeral;
        }
        List<SearchResult> persisted = allResults.stream()
                .filter(r -> troveId.trim().equals(r.troveId()))
                .toList();
        return persisted.isEmpty() ? null : persisted;
    }

    /** Reconstruct source-style JSON for items that have no stored rawSourceItem (e.g. CLI ephemeral troves). */
    public Map<String, Object> searchResultToSourceJson(SearchResult r) {
        Map<String, Object> m = new java.util.LinkedHashMap<>();
        if (r.id() != null) {
            m.put("id", r.id());
        }
        if (r.title() != null) {
            m.put("title", r.title());
        }
        if (r.itemType() != null) {
            m.put("itemType", r.itemType());
        }
        if (r.snippet() != null) {
            m.put("snippet", r.snippet());
        }
        if (r.files() != null && !r.files().isEmpty()) {
            m.put("files", r.files());
        }
        if (r.itemUrl() != null) {
            m.put("itemUrl", r.itemUrl());
        }
        if (r.extraFields() != null && !r.extraFields().isEmpty()) {
            m.putAll(r.extraFields());
        }
        return m;
    }

    public List<TroveOption> getTroveOptions() {
        Set<String> hiddenReferenceTroves = referenceTroveIdSet();
        Map<String, TroveOption> byId = new LinkedHashMap<>();
        allResults.stream()
                .filter(r -> r.troveId() != null && !r.troveId().isBlank())
                .filter(r -> !hiddenReferenceTroves.contains(r.troveId()))
                .collect(Collectors.groupingBy(SearchResult::troveId))
                .forEach((id, items) -> {
                    String name = items.isEmpty() ? id : (items.get(0).trove() != null ? items.get(0).trove() : id);
                    boolean dynamic = dynamicTroveNames.containsKey(id);
                    String updateTimestamp = dynamic
                            ? dynamicTroveUpdatedAt.getOrDefault(id, null)
                            : troveMetadata.getOrDefault(id, null);
                    byId.put(id, new TroveOption(
                            id,
                            name,
                            items.size(),
                            cliCreatedEphemeralTroveIds.contains(id),
                            updateTimestamp,
                            dynamic));
                });
        // Empty dynamic troves have no rows in allResults but must still appear in the picker.
        for (Map.Entry<String, String> e : dynamicTroveNames.entrySet()) {
            if (!byId.containsKey(e.getKey())) {
                byId.put(e.getKey(), new TroveOption(
                        e.getKey(),
                        e.getValue(),
                        0,
                        false,
                        dynamicTroveUpdatedAt.getOrDefault(e.getKey(), null),
                        true));
            }
        }
        return byId.values().stream()
                .sorted(java.util.Comparator.comparing(TroveOption::name, String.CASE_INSENSITIVE_ORDER))
                .toList();
    }

    private static String textOrNull(JsonNode node, String field) {
        if (node == null || !node.has(field)) return null;
        JsonNode v = node.get(field);
        return (v != null && v.isTextual()) ? v.asText() : null;
    }

    private static String troveIdFromCollectionNode(JsonNode collectionNode) {
        if (collectionNode == null || !collectionNode.isObject()) {
            return null;
        }
        String id = textOrNull(collectionNode, "id");
        if (id != null && !id.isEmpty()) {
            return id;
        }
        id = textOrNull(collectionNode, "troveId");
        if (id != null && !id.isEmpty()) {
            return id;
        }
        return textOrNull(collectionNode, "trove_id");
    }

    /** Display settings the trove declared, or null. */
    public TroveDisplaySchema getTroveDisplaySchema(String troveId) {
        return troveId != null ? troveDisplaySchemas.get(troveId) : null;
    }

    private void storeTroveSourceDocuments(JsonNode root, String fallbackTroveId) {
        if (root == null || root.isNull()) {
            return;
        }
        if (root.isArray()) {
            for (JsonNode node : root) {
                storeOneTroveSourceDocument(node, fallbackTroveId);
            }
        } else {
            storeOneTroveSourceDocument(root, fallbackTroveId);
        }
    }

    private void storeOneTroveSourceDocument(JsonNode collectionNode, String fallbackTroveId) {
        String troveId = troveIdFromCollectionNode(collectionNode);
        if (troveId == null || troveId.isEmpty()) {
            troveId = fallbackTroveId;
        }
        if (troveId == null || troveId.isEmpty()) {
            return;
        }
        TroveDisplaySchema schema = TroveDisplaySchema.fromCollectionNode(collectionNode);
        if (schema != null) {
            troveDisplaySchemas.put(troveId, schema);
        } else {
            troveDisplaySchemas.remove(troveId);
        }
        try {
            troveSourceDocuments.put(troveId, objectMapper.writerWithDefaultPrettyPrinter()
                    .writeValueAsString(collectionNode));
        } catch (JsonProcessingException e) {
            log.warn("Failed to store trove source document for {}: {}", troveId, e.getMessage());
        }
    }

    private void mergeTroveMetadataInto(String troveId, ObjectNode doc) {
        if (!doc.hasNonNull("id") || doc.get("id").asText().isBlank()) {
            doc.put("id", troveId);
        }
        String updateTimestamp = troveMetadata.get(troveId);
        if (updateTimestamp != null && !updateTimestamp.isBlank() && !doc.has("updateTimestamp")) {
            doc.put("updateTimestamp", updateTimestamp);
        }
    }

    private ObjectNode buildEphemeralTroveDocumentNode(String troveId, String displayName, List<SearchResult> items) {
        ObjectNode root = objectMapper.createObjectNode();
        root.put("id", troveId);
        root.put("name", displayName != null && !displayName.isBlank() ? displayName : troveId);
        ArrayNode itemsArr = root.putArray("items");
        for (SearchResult r : items) {
            itemsArr.add(objectMapper.valueToTree(searchResultToSourceJson(r)));
        }
        return root;
    }

    /** Best-effort rebuild when no stored source document exists (should be rare). */
    private ObjectNode buildReconstructedTroveDocumentNode(String troveId, List<SearchResult> items) {
        ObjectNode root = objectMapper.createObjectNode();
        root.put("id", troveId);
        String name = items.isEmpty() ? troveId : (items.get(0).trove() != null ? items.get(0).trove() : troveId);
        root.put("name", name);
        boolean titleOnly = items.stream().allMatch(r ->
                r.itemType() == null && r.snippet() != null && r.snippet().equals(r.title()));
        if (titleOnly) {
            ArrayNode titles = root.putArray("titles");
            for (SearchResult r : items) {
                if (r.title() != null) {
                    titles.add(r.title());
                }
            }
        } else {
            ArrayNode itemsArr = root.putArray("items");
            for (SearchResult r : items) {
                if (r.rawSourceItem() != null && !r.rawSourceItem().isBlank()) {
                    try {
                        itemsArr.add(objectMapper.readTree(r.rawSourceItem()));
                    } catch (JsonProcessingException e) {
                        itemsArr.add(objectMapper.valueToTree(searchResultToSourceJson(r)));
                    }
                } else {
                    itemsArr.add(objectMapper.valueToTree(searchResultToSourceJson(r)));
                }
            }
        }
        return root;
    }

    private record TroveS3Key(String troveId, String key) {}

    /**
     * Returns a snapshot of (troveId → change token) for change-detection polling.
     * <ul>
     *   <li>S3 mode: reads {@code troves.json} and extracts each entry's {@code updateTimestamp}.</li>
     *   <li>File mode: resolves {@code morsor.trove.source} resources and uses each file's
     *       last-modified timestamp (milliseconds as string) as the token.</li>
     * </ul>
     * Returns an empty map on any error (poller treats it as "no change").
     */
    public Map<String, String> readTroveManifestTimestamps() {
        boolean useS3 = troveSource().isS3();
        if (useS3) {
            return readS3ManifestTimestamps();
        } else {
            return readClasspathTimestamps();
        }
    }

    private Map<String, String> readS3ManifestTimestamps() {
        String region = System.getenv().getOrDefault("AWS_REGION", "us-west-2");
        try (S3Client s3 = S3Client.builder().region(Region.of(region)).build()) {
            String trovesContent;
            try (ResponseInputStream<GetObjectResponse> stream = s3.getObject(
                    GetObjectRequest.builder().bucket(troveSource().bucket()).key(TROVES_LIST_KEY).build())) {
                trovesContent = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
            }
            JsonNode root = objectMapper.readTree(trovesContent);
            List<JsonNode> troveEntries;
            if (root.has("troves") && root.get("troves").isArray()) {
                troveEntries = StreamSupport.stream(root.get("troves").spliterator(), false).toList();
            } else if (root.isArray()) {
                troveEntries = StreamSupport.stream(root.spliterator(), false).toList();
            } else {
                troveEntries = List.of(root);
            }
            Map<String, String> result = new HashMap<>();
            for (JsonNode entry : troveEntries) {
                String troveId = troveIdFromCollectionNode(entry);
                if (troveId == null || troveId.isEmpty()) {
                    continue;
                }
                String ts = textOrNull(entry, "updateTimestamp");
                result.put(troveId, ts != null ? ts : "");
            }
            return result;
        } catch (Exception e) {
            log.warn("readTroveManifestTimestamps (S3): could not read manifest: {}", e.getMessage());
            return Map.of();
        }
    }

    private Map<String, String> readClasspathTimestamps() {
        try {
            Resource[] resources = resourceResolver.getResources(troveSource().location());
            Map<String, String> result = new HashMap<>();
            for (Resource resource : resources) {
                try (InputStream in = resource.getInputStream()) {
                    JsonNode root = objectMapper.readTree(in);
                    String troveId = troveIdFromCollectionNode(root);
                    if (troveId == null || troveId.isEmpty()) {
                        troveId = resource.getFilename() != null ? resource.getFilename() : null;
                    }
                    if (troveId == null || troveId.isEmpty()) {
                        continue;
                    }
                    long lastMod;
                    try {
                        lastMod = resource.lastModified();
                    } catch (IOException ex) {
                        lastMod = 0L;
                    }
                    result.put(troveId, Long.toString(lastMod));
                } catch (Exception e) {
                    log.warn("readClasspathTimestamps: skipping resource {}: {}", resource.getDescription(), e.getMessage());
                }
            }
            return result;
        } catch (Exception e) {
            log.warn("readTroveManifestTimestamps (classpath): could not resolve resources: {}", e.getMessage());
            return Map.of();
        }
    }
}
