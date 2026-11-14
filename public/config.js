// The deployment's runtime configuration (PLAN-feature-rest-report-surface.md RS4, the rule
// editor's SO1), loaded by index.html before the bundle; src/api/client.ts reads it. apiBaseUrl
// "" = the API is on this page's origin: nginx proxying /api, or the SPA bundled into the REST jar.
// The nginx image rewrites this file at every container start from API_BASE_URL
// (docker/20-cumba-api-base.envsh), e.g. "https://corej-api.example.com" for an API on a host of
// its own.
window.__CUMBA_COREJ_CONFIG__ = { apiBaseUrl: "" };
