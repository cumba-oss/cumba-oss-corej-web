import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { fail, ok, toProblem } from "./client";

describe("client error normalisation", () => {
  it("toProblem reads status + detail from a ProblemDetail body", () => {
    const res = new Response(null, { status: 409, statusText: "Conflict" });
    expect(toProblem({ status: 409, detail: "dup" }, res)).toEqual({ status: 409, detail: "dup" });
  });

  it("toProblem falls back to title when detail is absent", () => {
    const res = new Response(null, { status: 400, statusText: "Bad Request" });
    expect(toProblem({ status: 400, title: "Bad Request" }, res)).toEqual({
      status: 400,
      detail: "Bad Request",
    });
  });

  it("toProblem falls back to the response status + statusText for a non-problem body", () => {
    const res = new Response(null, { status: 502, statusText: "Bad Gateway" });
    expect(toProblem("oops", res)).toEqual({ status: 502, detail: "Bad Gateway" });
  });

  it("toProblem synthesises a detail when nothing is available", () => {
    const res = new Response(null, { status: 500 });
    expect(toProblem(undefined, res)).toEqual({ status: 500, detail: "Request failed (500)" });
  });

  it("ok and fail build the discriminated result", () => {
    expect(ok(42)).toEqual({ data: 42 });
    const res = new Response(null, { status: 404, statusText: "Not Found" });
    expect(fail(undefined, res)).toEqual({ problem: { status: 404, detail: "Not Found" } });
  });
});

describe("the API origin from config.js (PLAN-feature-rest-report-surface.md RS4)", () => {
  const API = "https://corej-api.example.com";

  /**
   * A fresh client module under `apiBaseUrl` (the client is cached at module level), msw handlers
   * on both origins, and each request as the client hands it to fetch: its URL and credentials
   * mode. (Read at fetch, not in the handler: msw's copy of the request drops the credentials
   * mode.)
   */
  async function clientWith(apiBaseUrl: unknown) {
    window.__CUMBA_COREJ_CONFIG__ = { apiBaseUrl } as CumbaCorejConfig;
    const seen: { method: string; url: string; credentials: RequestCredentials }[] = [];
    vi.restoreAllMocks(); // one spy at a time: a second would wrap the first
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      // a Request openapi-fetch built (a PATCH with its body) is read as it is: wrapping it in
      // another Request would consume the body the real fetch still has to send
      const request = input instanceof Request ? input : new Request(input, init);
      seen.push({ method: request.method, url: request.url, credentials: request.credentials });
      return fetch(input, init);
    });
    for (const origin of [API, "http://localhost"]) {
      server.use(
        http.get(`${origin}/api/info`, () =>
          HttpResponse.json({ service: "corej-rest", version: "t" }),
        ),
        http.post(`${origin}/api/sessions`, () =>
          HttpResponse.json({ sessionId: "s-1" }, { status: 201 }),
        ),
        http.patch(`${origin}/api/sessions/:id`, () => new HttpResponse(null, { status: 204 })),
      );
    }
    vi.resetModules();
    const fresh = await import("./client");
    return { fresh, seen, warn };
  }

  afterEach(() => {
    delete window.__CUMBA_COREJ_CONFIG__;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("sends every request to the configured origin, never with credentials", async () => {
    const { fresh, seen } = await clientWith(API);
    expect((await fresh.api.GET("/api/info")).data?.service).toBe("corej-rest");
    await fresh.api.POST("/api/sessions");
    await fresh.api.PATCH("/api/sessions/{id}", {
      params: { path: { id: "s-1" } },
      body: { name: "n" },
    });
    // CL-O13-P5b M3: corej-rest sends no Access-Control-Allow-Credentials, so a credentialed
    // cross-origin request would be blocked by the browser - the mode stays fetch's default
    expect(seen).toEqual([
      { method: "GET", url: `${API}/api/info`, credentials: "same-origin" },
      { method: "POST", url: `${API}/api/sessions`, credentials: "same-origin" },
      { method: "PATCH", url: `${API}/api/sessions/s-1`, credentials: "same-origin" },
    ]);
    for (const s of seen) expect(s.credentials).not.toBe("include");
  });

  it("takes only the origin of a configured URL", async () => {
    const { fresh, seen } = await clientWith(`${API}/`);
    await fresh.api.GET("/api/info");
    expect(seen.map((s) => s.url)).toEqual([`${API}/api/info`]);
  });

  it("stays on the page's origin when the config names none", async () => {
    for (const none of [undefined, "", "not a url", "ftp://corej-api.example.com", 42]) {
      const { fresh, seen } = await clientWith(none);
      await fresh.api.GET("/api/info");
      expect(seen, String(none)).toEqual([
        { method: "GET", url: "http://localhost/api/info", credentials: "same-origin" },
      ]);
    }
  });

  it("warns once per client on a set value it cannot use, never on an empty one", async () => {
    for (const bad of ["not a url", "https://1.2.3.4.5", "ftp://corej-api.example.com", 42]) {
      const { fresh, warn } = await clientWith(bad);
      await fresh.api.GET("/api/info");
      await fresh.api.GET("/api/info");
      expect(warn, String(bad)).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(`apiBaseUrl ${JSON.stringify(bad)}`);
    }
    for (const none of [undefined, ""]) {
      const { fresh, warn } = await clientWith(none);
      await fresh.api.GET("/api/info");
      expect(warn, String(none)).not.toHaveBeenCalled();
    }
  });

  it("uses the page's origin when the configured one is the page's own", async () => {
    const { fresh, seen } = await clientWith("http://localhost/");
    await fresh.api.GET("/api/info");
    expect(seen).toEqual([
      { method: "GET", url: "http://localhost/api/info", credentials: "same-origin" },
    ]);
  });
});

describe("public/config.js", () => {
  it("ships the same-origin default, the global the client reads", () => {
    const source = readFileSync(resolve(__dirname, "../../public/config.js"), "utf8");
    const win: { __CUMBA_COREJ_CONFIG__?: CumbaCorejConfig } = {};
    new Function("window", source)(win);
    expect(win.__CUMBA_COREJ_CONFIG__).toEqual({ apiBaseUrl: "" });
  });
});
