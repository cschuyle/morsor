package com.example.morsor.auth;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * A demo instance: a guest link signs a visitor in as a guest, who reads the demo troves and changes nothing, and
 * there is no other way in. Not the "test" profile: its security lets every /api/** request through.
 */
@SpringBootTest(properties = {
        "MORSOR_DEMO=true",
        "morsor.guest.key=" + GuestAccessTest.KEY})
class GuestAccessTest {

    static final String KEY = "test guest key";

    @Autowired
    private WebApplicationContext context;

    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        // MockMvc adds no servlet filters of its own; the app registers this one before Spring Security.
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .addFilters(context.getBean(DemoModeFilter.class))
                .apply(springSecurity())
                .build();
    }

    private static String link(String nonce) {
        return GuestLinks.sign(KEY, System.currentTimeMillis() / 1000 + 60, nonce);
    }

    private MockHttpSession signInAsGuest(String nonce) throws Exception {
        return (MockHttpSession) mvc.perform(get("/login/guest").param("t", link(nonce)))
                .andExpect(status().isSeeOther())
                .andExpect(header().string("Location", "/"))
                .andReturn().getRequest().getSession(false);
    }

    @Test
    void theOnlyWayInIsAGuestLink() throws Exception {
        mvc.perform(get("/login"))
                .andExpect(status().isOk())
                .andExpect(content().string(containsString("guest link")));
        mvc.perform(post("/login").with(csrf()).param("username", "dev").param("password", "dev"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/auth/app-login").contentType("application/json")
                        .content("{\"username\":\"dev\",\"password\":\"dev\",\"device\":\"x\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void aLinkWorksOnce() throws Exception {
        String t = link("once");
        mvc.perform(get("/login/guest").param("t", t)).andExpect(status().isSeeOther());
        mvc.perform(get("/login/guest").param("t", t)).andExpect(status().isForbidden());
    }

    @Test
    void aBadLinkIsRefused() throws Exception {
        mvc.perform(get("/login/guest").param("t", GuestLinks.sign("wrong key", 4_000_000_000L, "bad")))
                .andExpect(status().isForbidden());
        mvc.perform(get("/login/guest")).andExpect(status().isForbidden());
    }

    @Test
    void aGuestReadsTheDemoTroves() throws Exception {
        MockHttpSession session = signInAsGuest("troves");
        mvc.perform(get("/api/auth/session").session(session))
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.guest").value(true));
        mvc.perform(get("/api/troves").session(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].id", hasItem("demo-dvds")))
                .andExpect(jsonPath("$[*].id", hasItem("demo-little-prince")));
        mvc.perform(get("/api/search").param("query", "paradiso").session(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results[*].troveId", hasItem("demo-blurays")));
    }

    @Test
    void aGuestChangesNothing() throws Exception {
        MockHttpSession session = signInAsGuest("writes");
        mvc.perform(post("/api/cache/clear").with(csrf()).session(session))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("not_in_demo"));
        mvc.perform(post("/api/troves/reload").with(csrf()).session(session)).andExpect(status().isForbidden());
        mvc.perform(post("/api/saved-queries").with(csrf()).session(session)
                        .contentType("application/json").content("{\"name\":\"x\",\"query\":\"y\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/tokens").with(csrf()).session(session)).andExpect(status().isForbidden());
        mvc.perform(get("/api/ephemeral-troves/sisters").session(session)).andExpect(status().isForbidden());
        mvc.perform(get("/api/saved-queries").session(session))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void anAppTradesAGuestLinkForAReadOnlyToken() throws Exception {
        String body = "{\"t\":\"" + link("app") + "\"}";
        String reply = mvc.perform(post("/api/auth/guest-token").contentType("application/json").content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value(Guests.USERNAME))
                .andReturn().getResponse().getContentAsString();
        String token = reply.replaceAll(".*\"token\":\"([^\"]+)\".*", "$1");
        mvc.perform(post("/api/auth/guest-token").contentType("application/json").content(body))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.username").value(Guests.USERNAME));
        mvc.perform(post("/api/dynamic-troves/demo-vids-wish-list/items").header("Authorization", "Bearer " + token)
                        .contentType("application/json").content("{\"title\":\"Stalker (1979)\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("not_in_demo"));
        mvc.perform(get("/api/auth/me").header("Authorization", "Bearer not-a-token"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void otherDemoAppsReadTheTrovesWithoutSigningIn() throws Exception {
        mvc.perform(get("/api/troves")).andExpect(status().isOk())
                .andExpect(jsonPath("$[*].id", hasItem("demo-vids-wish-list")));
        mvc.perform(get("/api/troves/imdb-demo-watchlist")).andExpect(status().isOk());
        mvc.perform(get("/api/search").param("query", "x")).andExpect(status().isUnauthorized());
    }
}
