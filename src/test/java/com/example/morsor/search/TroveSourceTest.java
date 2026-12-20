package com.example.morsor.search;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class TroveSourceTest {

    @Test
    void s3BucketWithOrWithoutTrailingSlash() {
        assertThat(TroveSource.parse("s3://moocho-test")).isEqualTo(new TroveSource("moocho-test", null));
        assertThat(TroveSource.parse(" s3://moocho-test/ ").isS3()).isTrue();
        assertThat(TroveSource.parse("s3://moocho-test").toString()).isEqualTo("s3://moocho-test");
    }

    @Test
    void resourcePatterns() {
        assertThat(TroveSource.parse("file:./fixtures/data/*.json")).isEqualTo(new TroveSource(null, "file:./fixtures/data/*.json"));
        assertThat(TroveSource.parse("classpath*:data/*.json").isS3()).isFalse();
        assertThat(TroveSource.parse("classpath:data/x.json").location()).isEqualTo("classpath:data/x.json");
    }

    @Test
    void rejectsMissingOrUnrecognized() {
        assertThatThrownBy(() -> TroveSource.parse(null)).hasMessageContaining("MORSOR_TROVE_SOURCE is not set");
        assertThatThrownBy(() -> TroveSource.parse("  ")).hasMessageContaining("MORSOR_TROVE_SOURCE is not set");
        assertThatThrownBy(() -> TroveSource.parse("s3://")).hasMessageContaining("just a bucket");
        assertThatThrownBy(() -> TroveSource.parse("s3://bucket/prefix")).hasMessageContaining("just a bucket");
        assertThatThrownBy(() -> TroveSource.parse("./fixtures/data/*.json")).hasMessageContaining("must start with");
    }
}
