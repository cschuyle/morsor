package com.example.morsor.search;

import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.Tokenizer;
import org.apache.lucene.analysis.core.LowerCaseFilter;
import org.apache.lucene.analysis.miscellaneous.ASCIIFoldingFilter;
import org.apache.lucene.analysis.miscellaneous.WordDelimiterGraphFilter;
import org.apache.lucene.analysis.pattern.PatternReplaceCharFilter;
import org.apache.lucene.analysis.shingle.ShingleFilter;
import org.apache.lucene.analysis.standard.StandardTokenizer;

import java.io.Reader;
import java.util.regex.Pattern;

/**
 * Analyzer that normalizes text for accent-insensitive matching (e.g. "Léon" and "Leon" match).
 * Pipeline: StandardTokenizer → LowerCaseFilter → WordDelimiterGraphFilter → ASCIIFoldingFilter.
 * <p>
 * The indexing variant ({@link #forIndexing()}) also emits each pair of adjacent words joined
 * with no separator, so "cry baby" and "cry-baby" index "crybaby" too and a search for
 * "crybaby" finds them. Queries use {@link #forQuery()}, which does not join words.
 */
public final class AccentInsensitiveAnalyzer extends Analyzer {

    private static final Pattern APOSTROPHE_PATTERN = Pattern.compile("['’]");

    private final boolean joinAdjacentWords;

    /** Query-time analyzer (no joined adjacent words). */
    public AccentInsensitiveAnalyzer() {
        this(false);
    }

    private AccentInsensitiveAnalyzer(boolean joinAdjacentWords) {
        this.joinAdjacentWords = joinAdjacentWords;
    }

    public static AccentInsensitiveAnalyzer forIndexing() {
        return new AccentInsensitiveAnalyzer(true);
    }

    public static AccentInsensitiveAnalyzer forQuery() {
        return new AccentInsensitiveAnalyzer(false);
    }

    @Override
    protected Reader initReader(String fieldName, Reader reader) {
        // Normalize apostrophes so contractions index consistently (e.g. "Wayne's" -> "Waynes").
        return new PatternReplaceCharFilter(APOSTROPHE_PATTERN, "", reader);
    }

    @Override
    protected TokenStreamComponents createComponents(String fieldName) {
        Tokenizer source = new StandardTokenizer();
        TokenStream stream = new LowerCaseFilter(source);
        stream = new WordDelimiterGraphFilter(
                stream,
                WordDelimiterGraphFilter.GENERATE_WORD_PARTS
                        | WordDelimiterGraphFilter.SPLIT_ON_NUMERICS
                        | WordDelimiterGraphFilter.GENERATE_NUMBER_PARTS,
                null
        );
        stream = new ASCIIFoldingFilter(stream);
        if (joinAdjacentWords) {
            ShingleFilter shingles = new ShingleFilter(stream, 2, 2);
            shingles.setTokenSeparator("");
            shingles.setFillerToken("");
            shingles.setOutputUnigrams(true);
            stream = shingles;
        }
        return new TokenStreamComponents(source, stream);
    }
}
