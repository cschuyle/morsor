package com.example.morsor.auth;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.redirectedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.SQLException;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.BadSqlGrammarException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** The login page can only say what went wrong if the server tells refused credentials from its own failure. */
@SpringBootTest
@ActiveProfiles("test")
class LoginFailureTest {

    @Autowired
    private WebApplicationContext context;

    @MockitoBean
    private UserRepository users;

    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
    }

    @Test
    void unknownUserIsRefused() throws Exception {
        when(users.findByUsername(anyString())).thenReturn(Optional.empty());

        mvc.perform(post("/login").with(csrf()).param("username", "alice").param("password", "x"))
                .andExpect(status().isFound())
                .andExpect(redirectedUrl("/login?error"));
    }

    @Test
    void missingUsersTableIsAServerProblem() throws Exception {
        when(users.findByUsername(anyString())).thenThrow(
                new BadSqlGrammarException("query", "SELECT 1", new SQLException("relation does not exist")));

        mvc.perform(post("/login").with(csrf()).param("username", "alice").param("password", "x"))
                .andExpect(status().isServiceUnavailable());
    }
}
