package com.example.morsor;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class DemoEnvironmentPostProcessorTest {

    private static MockEnvironment run(MockEnvironment env) {
        new DemoEnvironmentPostProcessor().postProcessEnvironment(env, null);
        return env;
    }

    @Test
    void aDemoGetsTheDemoTrovesAndAnInMemoryDatabase() {
        MockEnvironment env = run(new MockEnvironment().withProperty("MORSOR_DEMO", "true"));
        assertEquals(DemoEnvironmentPostProcessor.DEMO_TROVES, env.getProperty("MORSOR_TROVE_SOURCE"));
        assertEquals(DemoEnvironmentPostProcessor.DEMO_DATABASE, env.getProperty("spring.datasource.url"));
    }

    @Test
    void aDemoServesOnlyTheDemoTrovesWhateverIsSet() {
        MockEnvironment env = run(new MockEnvironment()
                .withProperty("MORSOR_DEMO", "true")
                .withProperty("MORSOR_TROVE_SOURCE", "file:./fixtures/data/*.json")
                .withProperty("morsor.trove.source", "s3://bucket"));
        assertEquals(DemoEnvironmentPostProcessor.DEMO_TROVES, env.getProperty("MORSOR_TROVE_SOURCE"));
        assertEquals(DemoEnvironmentPostProcessor.DEMO_TROVES, env.getProperty("morsor.trove.source"));
    }

    @Test
    void aDatabaseSetExplicitlyWins() {
        MockEnvironment env = run(new MockEnvironment()
                .withProperty("MORSOR_DEMO", "true")
                .withProperty("MORSOR_DATABASE_URL", "postgresql://u:p@h/db"));
        assertNull(env.getProperty("spring.datasource.url"));
    }

    @Test
    void notADemoChangesNothing() {
        MockEnvironment env = run(new MockEnvironment());
        assertNull(env.getProperty("MORSOR_TROVE_SOURCE"));
        assertNull(env.getProperty("spring.datasource.url"));
    }
}
