package com.example.morsor;

import com.example.morsor.MorsorDatasourceEnvironmentPostProcessor.JdbcSettings;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringApplication;
import org.springframework.mock.env.MockEnvironment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class MorsorDatasourceEnvironmentPostProcessorTest {

    private final MorsorDatasourceEnvironmentPostProcessor processor = new MorsorDatasourceEnvironmentPostProcessor();

    @Test
    void convertsLibpqUrlToJdbcWithDecodedCredentials() {
        JdbcSettings s = MorsorDatasourceEnvironmentPostProcessor.toJdbc("postgresql://u:p%40ss@h.example:5433/db?sslmode=require");
        assertThat(s).isEqualTo(new JdbcSettings("jdbc:postgresql://h.example:5433/db?sslmode=require", "u", "p@ss"));
    }

    @Test
    void defaultsPortAndAcceptsPostgresScheme() {
        JdbcSettings s = MorsorDatasourceEnvironmentPostProcessor.toJdbc("postgres://morsor:morsor@localhost/morsor");
        assertThat(s).isEqualTo(new JdbcSettings("jdbc:postgresql://localhost:5432/morsor", "morsor", "morsor"));
    }

    @Test
    void rejectsIncompleteUrlsWithoutEchoingThePassword() {
        assertThatThrownBy(() -> MorsorDatasourceEnvironmentPostProcessor.toJdbc("postgresql://localhost/db"))
                .hasMessageContaining("no user");
        assertThatThrownBy(() -> MorsorDatasourceEnvironmentPostProcessor.toJdbc("postgresql://u:secret@h:5432/"))
                .hasMessageContaining("no database")
                .hasMessageNotContaining("secret");
        assertThatThrownBy(() -> MorsorDatasourceEnvironmentPostProcessor.toJdbc("mysql://u:secret@h/db"))
                .hasMessageContaining("postgresql://")
                .hasMessageNotContaining("secret");
    }

    @Test
    void setsSpringDatasourceProperties() {
        MockEnvironment env = new MockEnvironment()
                .withProperty("MORSOR_DATABASE_URL", "postgresql://u:pw@h:5432/db");
        processor.postProcessEnvironment(env, new SpringApplication());
        assertThat(env.getProperty("spring.datasource.url")).isEqualTo("jdbc:postgresql://h:5432/db");
        assertThat(env.getProperty("spring.datasource.username")).isEqualTo("u");
        assertThat(env.getProperty("spring.datasource.password")).isEqualTo("pw");
    }

    @Test
    void requiredUnlessDatasourceAlreadyConfigured() {
        assertThatThrownBy(() -> processor.postProcessEnvironment(new MockEnvironment(), new SpringApplication()))
                .hasMessageContaining("MORSOR_DATABASE_URL is not set");
        MockEnvironment test = new MockEnvironment().withProperty("spring.datasource.url", "jdbc:h2:mem:x");
        processor.postProcessEnvironment(test, new SpringApplication());
        assertThat(test.getProperty("spring.datasource.url")).isEqualTo("jdbc:h2:mem:x");
    }
}
