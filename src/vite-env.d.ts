/// <reference types="vite/client" />

declare module "*.css";

/**
 * The deployment's runtime configuration: `public/config.js`, loaded by index.html before the
 * bundle and rewritten by the nginx image at start-up (PLAN-feature-rest-report-surface.md RS4).
 */
interface CumbaCorejConfig {
  /** corej-rest's origin (`https://host[:port]`); empty = this page's origin. */
  apiBaseUrl?: string;
}

interface Window {
  __CUMBA_COREJ_CONFIG__?: CumbaCorejConfig;
}
