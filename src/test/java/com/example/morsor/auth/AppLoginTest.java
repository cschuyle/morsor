package com.example.morsor.auth;

import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.cookie;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.SQLException;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.BadSqlGrammarException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * Apps sign in with one JSON request, no session or CSRF token, and get a token they can use as Bearer.
 * Not the "test" profile: its security lets every /api/** request through, and this must run the real chain.
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:morsor-app-login",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "morsor.trove.source=file:./fixtures/data/*.json"})
class AppLoginTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private TokenHashService tokenHashService;

    @MockitoBean
    private UserRepository users;

    @MockitoBean
    private ApiTokenRepository tokens;

    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
    }

    private User alice(boolean enabled) {
        User u = new User();
        u.setId(7L);
        u.setUsername("alice");
        u.setPasswordHash(passwordEncoder.encode("secret"));
        u.setEnabled(enabled);
        return u;
    }

    private static String body(String user, String pw, String device) {
        return "{\"username\":\"" + user + "\",\"password\":\"" + pw + "\",\"device\":\"" + device + "\"}";
    }

    @Test
    void rightPasswordGivesATokenNamedForTheDevice() throws Exception {
        when(users.findByUsername("alice")).thenReturn(Optional.of(alice(true)));

        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content(body("alice", "secret", "iPhone")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("alice"))
                .andExpect(jsonPath("$.token").isString())
                .andExpect(request().sessionAttributeDoesNotExist("SPRING_SECURITY_CONTEXT"))
                .andExpect(cookie().doesNotExist("JSESSIONID"));

        ArgumentCaptor<String> hash = ArgumentCaptor.forClass(String.class);
        verify(tokens).save(eq(7L), hash.capture(), eq("iPhone"));
    }

    @Test
    void wrongPasswordIsRefused() throws Exception {
        when(users.findByUsername("alice")).thenReturn(Optional.of(alice(true)));

        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content(body("alice", "nope", "iPhone")))
                .andExpect(status().isUnauthorized());
        verify(tokens, never()).save(anyLong(), anyString(), anyString());
    }

    @Test
    void unknownOrDisabledUserIsRefused() throws Exception {
        when(users.findByUsername("bob")).thenReturn(Optional.empty());
        when(users.findByUsername("alice")).thenReturn(Optional.of(alice(false)));

        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content(body("bob", "secret", "x")))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content(body("alice", "secret", "x")))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void missingPasswordIsABadRequest() throws Exception {
        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"alice\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void unreadableUsersTableIsAServerProblem() throws Exception {
        when(users.findByUsername(anyString())).thenThrow(
                new BadSqlGrammarException("query", "SELECT 1", new SQLException("relation does not exist")));

        mvc.perform(post("/api/auth/app-login").contentType(MediaType.APPLICATION_JSON)
                        .content(body("alice", "secret", "x")))
                .andExpect(status().isServiceUnavailable());
    }

    @Test
    void meNamesTheTokensUser() throws Exception {
        String token = "tok-123";
        when(tokens.findUserByTokenHash(tokenHashService.hash(token))).thenReturn(Optional.of(alice(true)));

        mvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("alice"));
    }

    @Test
    void meWithoutTokenIsUnauthorized() throws Exception {
        mvc.perform(get("/api/auth/me")).andExpect(status().isUnauthorized());
    }

    /** Guest links are only for demo instances (MORSOR_DEMO). */
    @Test
    void noGuestLinksOutsideADemo() throws Exception {
        mvc.perform(get("/login/guest").param("t", GuestLinks.sign("k", 4_000_000_000L, "n")))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/auth/guest-token").contentType(MediaType.APPLICATION_JSON).content("{\"t\":\"x.y\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/troves")).andExpect(status().isUnauthorized());
    }
}
