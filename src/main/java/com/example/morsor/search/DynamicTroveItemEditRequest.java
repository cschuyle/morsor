package com.example.morsor.search;

/** Change one dynamic-trove item's title: {@code title} identifies the item, {@code newTitle} replaces it. */
public record DynamicTroveItemEditRequest(String title, String newTitle) {}
