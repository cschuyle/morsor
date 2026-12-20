package com.example.morsor.search;

/**
 * Where trove JSON comes from, parsed from {@code morsor.trove.source} ({@code MORSOR_TROVE_SOURCE}):
 * {@code s3://<bucket>} (the bucket's {@code troves.json} manifest and the trove files it lists), or a Spring
 * resource pattern such as {@code file:./fixtures/data/*.json} or {@code classpath*:data/*.json}.
 */
public record TroveSource(String bucket, String location) {

    static final String ENV_VAR = "MORSOR_TROVE_SOURCE";
    private static final String S3_PREFIX = "s3://";

    public boolean isS3() {
        return bucket != null;
    }

    /** @throws IllegalStateException naming {@value #ENV_VAR} when the value is missing or not recognized */
    public static TroveSource parse(String spec) {
        String s = spec != null ? spec.trim() : "";
        if (s.isEmpty()) {
            throw new IllegalStateException(ENV_VAR + " is not set: give s3://<bucket> or a file pattern such as "
                    + "file:./fixtures/data/*.json");
        }
        if (s.regionMatches(true, 0, S3_PREFIX, 0, S3_PREFIX.length())) {
            String bucket = s.substring(S3_PREFIX.length()).replaceAll("/+$", "");
            if (bucket.isEmpty() || bucket.contains("/")) {
                throw new IllegalStateException(ENV_VAR + " must name just a bucket, as s3://<bucket>: " + s);
            }
            return new TroveSource(bucket, null);
        }
        if (s.startsWith("file:") || s.startsWith("classpath:") || s.startsWith("classpath*:")) {
            return new TroveSource(null, s);
        }
        throw new IllegalStateException(ENV_VAR + " must start with s3://, file:, classpath: or classpath*: " + s);
    }

    @Override
    public String toString() {
        return isS3() ? S3_PREFIX + bucket : location;
    }
}
