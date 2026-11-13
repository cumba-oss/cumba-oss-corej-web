# cumba-oss-corej-web

The **CDISC validator SPA** — a React + TypeScript + Vite single-page UI over the coreJ
CDISC validation REST API. Create a session, upload study files, start a check run, and
page through the findings.

Part of the [cumba-oss](https://github.com/cumba-oss) set. The API it talks to is
[`cumba-oss-corej-rest`](https://github.com/cumba-oss/cumba-oss-corej-rest), in its own
repository.

## Layout

One Maven module: the root `pom.xml` **is** the artifact (`packaging=pom`), and it drives
the npm gate chain directly. There are no submodules.

| Path | What it is |
|---|---|
| `src/` | the SPA (React + TypeScript + Vite) |
| `scripts/gen-api.mjs` | generates `src/api/schema.d.ts` from the OpenAPI snapshot |
| `openapi.snapshot.json` | the committed copy of the REST API's OpenAPI document |
| `assembly/dist.xml` | descriptor for the release archive |
| `assembly/README.md` | ships **inside** the release archive — write it for a consumer who just unzipped it, not for this repository |
| `dist/` | `vite build` output: generated, git-ignored, and the input to the archive |

⚠ **The `dist/` rule inverted when this repository was flattened.** In the old two-module
layout `dist/` was a committed Maven *module* directory — a bare `dist/` ignore rule would
have dropped it from git — and the SPA's build output lived under `web/`. There is one
module now, `dist/` is only the vite output, and the `/dist/` rule in `.gitignore` is
exactly right. `assembly/` is committed; do not widen the rule to cover it.

## Building

```bash
mvn -B clean verify          # the whole gate, exactly what CI runs
```

`${revision}` falls back to `0.1.4-SNAPSHOT`. A release build sets it, and the archive is
named from it:

```bash
mvn -B -Drevision=0.1.0 clean verify    # → target/cumba-oss-corej-web-0.1.0.zip
```

Maven contributes only a pinned Node, the release assembly and `${revision}`;
`frontend-maven-plugin` runs the real gate:

```
prettier --check  →  eslint  →  tsc --noEmit  →  vitest (coverage thresholds)  →  vite build
```

Working on the UI alone is faster straight through npm, from the repository root:

```bash
npm ci
npm run dev        # vite dev server, proxying /api to http://localhost:8080
npm run verify     # the same chain the Maven build runs
```

⚠ `mvn package` deliberately produces **no** release archive. `vite build` is bound to
the `verify` phase, so the assembly is too — `verify` is the floor for producing a zip.

### What the build needs from the network

The test suite reads **nothing** licensed or machine-specific: every HTTP call is
intercepted by [MSW](https://mswjs.io/), and there are no external fixtures. The build
does need public registries — Node from nodejs.org (version pinned in `pom.xml`), npm
packages from registry.npmjs.org (pinned by `package-lock.json`), and Maven plugins from
Central. It also needs a real **git checkout**, because the schema drift check below shells
out to `git diff`; CI therefore checks out with `fetch-depth: 0`.

## The API contract

The typed API client (`src/api/schema.d.ts`) is **generated**, not written, from
`openapi.snapshot.json` — a committed copy of the REST API's OpenAPI document. Keeping that
copy in the repository is what makes the build hermetic: no network, no running API, and a
clean clone reproduces the same types.

`npm run gen:api:check` regenerates the types and fails if the result differs from the
committed file. It runs on every build, at `generate-sources`. Without it, the build would
rewrite `schema.d.ts` silently on each run and leave only an unstaged diff nobody has to
notice. To fix a reported drift, run the plain generator and stage the result:

```bash
npm run gen:api
git add src/api/schema.d.ts
```

To generate against a spec you dumped yourself rather than the committed snapshot:

```bash
COREJ_OPENAPI_SPEC=/path/to/openapi.json npm run gen:api
```

A path that is named but does not exist is a hard error — silently falling back to the
snapshot is the failure that option exists to prevent. If you use it and the API really did
change, refresh `openapi.snapshot.json` from the same file: the snapshot and `schema.d.ts`
are committed as a pair.

### ⛔ Known gap: nothing here detects drift against the *published* API

`gen:api:check` proves only that `schema.d.ts` matches the **committed snapshot**. It does
not, and cannot, tell you whether that snapshot is still the current published contract.

In the monorepo the other half of the guard was `OpenApiSnapshotDriftTest` in
`clients/corej-rest`, which pinned the snapshot against the live generated spec. It
could not survive the split into two repositories and was removed from `cumba-oss-clients`.

The agreed replacement — the REST API publishing its OpenAPI document as a real versioned
artifact, with the snapshot declaring which version it is a copy of — is **not implemented**.
Until it is, the snapshot is a pinned adoption with no expiry, and "is this current?" is
answered by a human. Treat a REST API change as requiring a deliberate snapshot refresh here.

## Releases

Tagging `vX.Y.Z` builds, signs and publishes one archive:

| Asset | What it is |
|---|---|
| `cumba-oss-corej-web-<version>.zip` | the built static site — `index.html`, `assets/`, and `assembly/README.md` as the archive's own `README.md` |
| `cumba-oss-corej-web-<version>.zip.asc` | its detached GPG signature |

⛔ **Nothing in this repository is published to Maven Central**, or to any Maven repository.
The single module is `packaging=pom`; the archive is the entire deliverable.

### Verifying a release asset

Each asset is signed with the same GPG key as the project's Maven Central artifacts — one
trust root, not two. A release asset **can be replaced in place** by anyone with write
access, so unlike an immutable Central artifact the signature is the only thing standing
between you and a swapped file:

```bash
curl -sLO <asset-url> && curl -sLO <asset-url>.asc
gpg --verify cumba-oss-corej-web-<version>.zip.asc cumba-oss-corej-web-<version>.zip
```

Key fingerprint: `AE5AA7685BED3FC5DF4AE8DD7727EF25F931AF6B`

### Serving it with the API on one origin

[`cumba-oss-corej-rest`](https://github.com/cumba-oss/cumba-oss-corej-rest) can bundle the
built site into its own jar, so the API serves the UI at `/` — same origin, and no CORS
configuration. Its opt-in `bundle-web` profile copies whatever `web.dist.dir` names into
the jar's `static/`. It is a single-module repository, so the build runs from its root:

```bash
unzip cumba-oss-corej-web-<version>.zip -d /tmp/web-dist
cd /path/to/cumba-oss-corej-rest
mvn -Pbundle-web clean package -Dweb.dist.dir=/tmp/web-dist
```

⚠ Give `web.dist.dir` an **absolute** path to a directory that exists. The profile's
default deliberately points at a path that does not, and a `web.dist.dir` that is missing
is *skipped with a warning* — you get a green build and an API-only jar, not an error.

Served standalone instead, it needs a static server that falls back unknown paths to
`index.html` (client-side routing), and the API reachable at `/api` on the same origin.

## Container image

CI publishes **`docker.io/p300/corej-web`** to Docker Hub, for linux/amd64 and linux/arm64. The
`publish-image` job of `.github/workflows/ci.yml` builds [`Dockerfile.runtime`](Dockerfile.runtime)
from the release zip the build job produced — the zip's dist under nginx, with `docker/nginx.conf`
and `docker/25-cumba-brand.sh` — so the image carries the release's bytes and no Maven or npm runs
inside the image build.

| pushed by      | tags                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------ |
| a tag `vX.Y.Z` | `X.Y.Z` and `latest` — `latest` only ever means a release                                        |
| a push to main | `X.Y.Z-SNAPSHOT`, the pom's `<revision>` (moves with main), and `sha-<short commit>` (immutable) |

The pair with `corej-rest` (one origin, `/api` proxied, a 512 MB upload limit equal to
corej-rest's): the deploy repo
[`cumba-oss-corej-deploy`](https://github.com/cumba-oss/cumba-oss-corej-deploy) (`corej-web/`)
and [`docker/DOCKER.md`](docker/DOCKER.md).

## Branding and the light/dark switch

The look is a **deployment choice**: a brand is a named folder under [`brands/`](brands/) —
`brand.css` with the design tokens for light **and** dark, an optional `brand.json` for a logo and
a kicker, fonts and images. Two ship: `neutral` (the default, the stock look plus a dark scheme)
and `p300` (the corej.p-300.com house style; its logo and wordmark are P300 trademarks, see
`brands/p300/NOTICE.md`). The SPA always loads `/brand/brand.css`; whatever serves it maps
`/brand/` to the chosen folder, selected **by name**: `BRAND=<name>` for `npm run dev` /
`vite preview`; `COREJ_BRAND_NAME=<name>` when bundled into `cumba-oss-corej-rest`
(`-Pbundle-web`); a plain static server serves `dist/brand/` (a copy of `neutral` — replace it to
pick another). An unknown name refuses to start and lists the available ones. The token contract
and how to add a brand of your own: [`brands/README.md`](brands/README.md).

The colour scheme follows the OS and the header's sun/moon toggle overrides it (a choice equal to
the OS preference is forgotten again); `public/theme-init.js` applies the stored choice before the
first paint. Code: `src/brand/` (the Mantine theme built from the tokens, the CodeMirror and
JSON-tree colours, the toggle, the logo) and `scripts/vite-brand-plugin.ts` (copies the brands
into `dist/`, serves `/brand/` in dev and preview, checks `BRAND`). The kit is shared byte for
byte with `cumba-oss-corej-rule-editor-web`.

## Licence

AGPL-3.0-only. See [LICENSE](LICENSE).
