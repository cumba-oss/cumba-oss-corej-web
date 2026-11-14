import createClient, { type Client } from "openapi-fetch";
import type { paths } from "./schema";

/** This page's origin (jsdom and a non-browser caller: `http://localhost`). */
function pageOrigin(): string {
  return typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : "http://localhost";
}

/**
 * The API's origin from the deployment's runtime configuration (`public/config.js`, rewritten by
 * the nginx image from `API_BASE_URL`; PLAN-feature-rest-report-surface.md RS4, the rule editor's
 * SO1), or `null` when it names none — empty, absent, or not an http(s) URL. Only the origin is
 * taken: the API lives under `/api` of it. A set value that is unusable (one the browser's URL
 * parser refuses although the image let it through, e.g. `https://1.2.3.4.5`) falls back to this
 * page's origin with a console warning, so the operator's mistake is visible.
 */
function configuredOrigin(): string | null {
  const value: unknown =
    typeof window !== "undefined" ? window.__CUMBA_COREJ_CONFIG__?.apiBaseUrl : undefined;
  if (value === undefined || value === "") return null;
  try {
    if (typeof value === "string") {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    }
  } catch {
    // reported below
  }
  console.warn(
    `config.js: apiBaseUrl ${JSON.stringify(value)} is not an http(s) URL; the API is taken from this page's origin`,
  );
  return null;
}

/**
 * The base URL of every request: the configured API origin, else this page's origin. The usual
 * shapes are same-origin — in dev the Vite server proxies `/api` → the REST app; in prod nginx
 * proxies `/api`, or the SPA is served from the REST jar's `static/`. The split shape (SPA and API
 * at origins of their own) names the API's origin in `config.js`; corej-rest then lists the SPA's
 * origin in `corej.cors.allowed-origins`. We resolve to an absolute origin (never a bare "/")
 * because openapi-fetch builds requests with the WHATWG URL constructor, which rejects a relative
 * base.
 *
 * ⛔ No `credentials: "include"`, cross-origin either (PLAN-feature-rest-report-surface CL-O13-P5b
 * M3): corej-rest carries no cookie and sends no `Access-Control-Allow-Credentials`, so a
 * credentialed cross-origin request would be blocked by the browser. fetch's default
 * (`same-origin`) sends nothing cross-origin.
 */
function resolveBaseUrl(): string {
  return configuredOrigin() ?? pageOrigin();
}

/**
 * Lazily-created type-safe API client. Construction is deferred to first use
 * so the base URL is read after the document/window is ready (e.g. once the
 * app has mounted, or once the test environment's window is initialised)
 * rather than at module-import time. A Proxy forwards each method access to
 * the real client while preserving openapi-fetch's exact generic types.
 */
let client: Client<paths> | undefined;

function getClient(): Client<paths> {
  client ??= createClient<paths>({ baseUrl: resolveBaseUrl() });
  return client;
}

/** The shared type-safe API client (lazy proxy over the real openapi-fetch client). */
export const api: Client<paths> = new Proxy({} as Client<paths>, {
  get(_target, prop: keyof Client<paths>) {
    return getClient()[prop];
  },
});

/**
 * A normalised API error. The REST app reports failures as RFC-7807
 * `ProblemDetail` JSON `{ status, detail, ... }`; this collapses that (and
 * any non-conforming error body) into a small, predictable shape the UI
 * can render in a toast.
 */
export interface ProblemError {
  /** HTTP status code of the failed response. */
  status: number;
  /** Human-readable detail, best-effort extracted from the body. */
  detail: string;
}

/** RFC-7807 problem-detail body (the fields the UI cares about). */
interface ProblemDetailBody {
  status?: number;
  detail?: string;
  title?: string;
  [key: string]: unknown;
}

/**
 * Map an openapi-fetch error payload + Response into a {@link ProblemError}.
 * Falls back to the response status and a sensible message when the body
 * is not a ProblemDetail (or is absent).
 */
export function toProblem(error: unknown, response: Response): ProblemError {
  const body = (error ?? undefined) as ProblemDetailBody | undefined;
  const status = typeof body?.status === "number" ? body.status : response.status;
  const detail = body?.detail || body?.title || response.statusText || `Request failed (${status})`;
  return { status, detail };
}

/**
 * A discriminated result: either the typed `data`, or a normalised
 * `problem`. Helpers return this so callers never have to touch the raw
 * Response or guess at the error shape.
 */
export type ApiResult<T> =
  { data: T; problem?: undefined } | { data?: undefined; problem: ProblemError };

/** Build an ok result. */
export function ok<T>(data: T): ApiResult<T> {
  return { data };
}

/** Build an error result from an openapi-fetch error + Response. */
export function fail<T>(error: unknown, response: Response): ApiResult<T> {
  return { problem: toProblem(error, response) };
}
