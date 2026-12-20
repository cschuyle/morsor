package com.example.morsor;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.context.annotation.Bean;
import org.springframework.core.annotation.Order;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class MorsorApplication {

    private static final Logger log = LoggerFactory.getLogger(MorsorApplication.class);

    public static void main(String[] args) {
        SpringApplication.run(MorsorApplication.class, args);
    }

    @Bean
    @Order(1)
    ApplicationRunner readyLog() {
        return (ApplicationArguments args) -> log.info("READY FOR CONNECTIONS");
    }

    /** Last startup line (after all runners): the local URL, with the port actually bound. */
    @EventListener(ApplicationReadyEvent.class)
    void logLocalUrl(ApplicationReadyEvent event) {
        Environment env = event.getApplicationContext().getEnvironment();
        String port = env.getProperty("local.server.port");
        if (port == null) {
            return;
        }
        String contextPath = env.getProperty("server.servlet.context-path", "");
        log.info("Morsor ready at http://localhost:{}{}/", port, contextPath.replaceAll("/+$", ""));
    }
}
