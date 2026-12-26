# Roadmap

## Search: joined vs. separate words ("crybaby" / "cry-baby" / "cry baby")

**Today:** to make "crybaby" find "cry-baby" and "cry baby", the index stores every pair of adjacent words joined (`AccentInsensitiveAnalyzer.forIndexing()`, ShingleFilter with an empty separator). Estimated cost: 2–3× the in-memory index. It also joins words across field boundaries (end of the title + start of the snippet).

### Preferred: split or join words at query time

Leave the index alone and rewrite the query against the index's own vocabulary:

- **Split:** if a query word isn't in the index but splits into two words that are (Lucene `WordBreakSpellChecker`), also search for those two words as a phrase ("crybaby" → "cry baby"/"cry-baby").
- **Join:** if two adjacent query words joined form a word that is in the index, also search for the joined form ("cry baby" → "crybaby").

Why this is preferred:

- The index doesn't grow and nothing has to be rebuilt.
- It checks the index's own vocabulary, so it gets the "seen in the corpus" check below for free and needs no lexicon.
- It works in both directions.
- The cost per search is small: one term lookup per possible split point.

Where indexing joined pairs still wins:

- **Typos:** "crybabby" doesn't split into two real words. A joined token in the index would still be reached by the current fuzzy matching (up to 2 edits).
- **Prefix searches:** "cryb*" can't match "cry baby" unless "crybaby" is in the index.
- **Ambiguous splits:** "notable" → "no table", "therapist" → "the rapist". Split only when the whole word isn't in the index, or search for both forms. Indexing pairs has the mirror-image problem.

Suggested combination: split or join at query time, and also index joined forms of **hyphenated pairs** only (below). That catches typos and prefixes in the commonest case at little cost.

### Fallback: index only likely joined-word pairs

**Goal:** index a joined pair only when someone is likely to search for it as one word.

Ways to predict which pairs (cheapest first; they can be combined):

- **Hyphenated pairs:** always join words written with a hyphen ("cry-baby", "spider-man"). This is the strongest signal. Read it from the tokenizer's offsets: two adjacent tokens with exactly `-` between them.
- **Within a field only:** never join across field boundaries, and probably join only in the title.
- **Seen in the corpus:** join a pair only if the joined form already appears somewhere in the corpus as a single word (the index has "crybaby", so "cry baby" also gets "crybaby"). This needs two passes: collect the single-word vocabulary, then build the index.
  - **Or use a lexicon instead:** join a pair only if the joined form is in a wide-coverage word list (dictionary plus common compounds, names and slang), so "crybaby" qualifies even if no item spells it that way. This needs one pass, doesn't depend on what's in the corpus, and works the same for every trove. The cost is shipping the lexicon and keeping it current.
- **Word-shape filter:** skip pairs that include stopwords or numbers ("the", "of", "1990"), and pairs whose joined form is very short or very long.
- **Query-driven:** record searches that return no results. If such a word can be split into two indexed words that are adjacent somewhere, add that pair to a list of pairs to index.

**To measure:** index size (`ramBytesUsed()`) and build time, before and after, plus a few known pairs as test cases.

## Lucene: enable the Java Vector API

At startup Lucene warns: `Java vector incubator module is not readable. For optimal vector performance, pass '--add-modules jdk.incubator.vector'`. Add `--add-modules jdk.incubator.vector` to the JVM options wherever the app runs (Gradle `bootRun`/`application` JVM args and the Docker image's `JAVA_TOOL_OPTIONS` or entrypoint). It speeds up Lucene's vectorized code paths (mainly vector search, some scoring); expect little gain without vector fields, but it removes the warning. Java prints its own one-line "incubator module" notice instead.

## Dynamic trove ids: keep hyphens and underscores

Creating a dynamic trove by name builds its id with `SearchDataService.normalizeDynamicTroveName` (since 071ce1b, 2026-07-24): lowercase, drop everything but letters, digits and whitespace, then whitespace runs to `-`. So a typed hyphen or underscore is dropped: `vids-wishlist` becomes `vidswishlist`, while `Vids Wishlist` becomes `vids-wishlist`. Surprising, and clients that expect the typed id (e.g. brdzai's wish list) miss it.

Change: keep `-` and `_` (strip only other punctuation), still lowercase and turn whitespace into `-`. Existing ids stay as they are; only new troves are affected. Converted troves already keep their original id.


## Demo: let guests edit

Guests are read-only at first (the demo troves are canned, in the app's resources). Later: each
guest session gets its own in-memory H2 database, seeded from the demo troves, so a visitor can
edit troves and save searches without touching anyone else's. It goes when the session ends.

## Trove icons: map them outside the app and the troves

Default thumbnails come from hardwired heuristics on the trove id (`troveDefaultThumbnails.ts`):
"netflix" in the id gets the Netflix icon, and so on. The rules have to name some troves outright
to keep today's icons, which puts part of the trove inventory in this repo.

Instead, keep the trove-to-icon mapping outside both this app and whatever produces the troves
(moocho): its own file or source, loaded at startup like the troves, e.g. a list of id patterns and
the icon each gets. The app keeps only its icon set and the code that applies the mapping; the
troves stay independent of the app. Longer term, the trove schema could say explicitly what kind
of trove it is (source service, media type), and the mapping could key on that instead of on ids.
