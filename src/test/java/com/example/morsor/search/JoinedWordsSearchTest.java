package com.example.morsor.search;

import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.StoredField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.apache.lucene.store.Directory;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** A query word matches the same two words written hyphenated or space-separated. */
class JoinedWordsSearchTest {

    private static final String CONTENT_FIELD = "content";
    private static final String IDX_FIELD = "idx";

    private IndexSearcher searcher;

    @BeforeEach
    void setUp() throws IOException {
        Directory directory = new ByteBuffersDirectory();
        IndexWriterConfig config = new IndexWriterConfig(AccentInsensitiveAnalyzer.forIndexing());
        try (IndexWriter writer = new IndexWriter(directory, config)) {
            addDoc(writer, 0, "Cry-Baby (1990)");
            addDoc(writer, 1, "Cry Baby Lane");
            addDoc(writer, 2, "Crybaby");
            addDoc(writer, 3, "Cry Freedom");
            writer.commit();
        }
        searcher = new IndexSearcher(DirectoryReader.open(directory));
    }

    private static void addDoc(IndexWriter writer, int idx, String content) throws IOException {
        Document doc = new Document();
        doc.add(new TextField(CONTENT_FIELD, content, Field.Store.NO));
        doc.add(new StoredField(IDX_FIELD, idx));
        writer.addDocument(doc);
    }

    private List<Integer> hits(String q) throws IOException {
        Query query = SearchQueryBuilder.buildQuery(q, AccentInsensitiveAnalyzer.forQuery(), CONTENT_FIELD);
        List<Integer> out = new ArrayList<>();
        for (ScoreDoc sd : searcher.search(query, 10).scoreDocs) {
            out.add(searcher.storedFields().document(sd.doc).getField(IDX_FIELD).numericValue().intValue());
        }
        return out;
    }

    @Test
    void joinedQueryMatchesHyphenatedAndSpaceSeparated() throws IOException {
        assertThat(hits("crybaby")).containsExactlyInAnyOrder(0, 1, 2);
    }

    @Test
    void separateWordsStillMatch() throws IOException {
        assertThat(hits("cry baby")).containsExactlyInAnyOrder(0, 1);
    }
}
