# Running the coreJ validator with Docker

The validator is two apps: `cumba-oss-corej-rest` (the validation service, Java) and this SPA
(`cumba-oss-corej-web`), run as two containers (PLAN-ci-snapshots-and-container-images D6). The
ready-to-run compose stacks live in the deploy repo
[`cumba-oss-corej-deploy`](https://github.com/cumba-oss/cumba-oss-corej-deploy) (`corej-web/`,
and `corej-rest/` for the service alone):

| container    | image             | what it does                                                                                                                            |
| ------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `corej-web`  | `p300/corej-web`  | nginx serves the built SPA and proxies `/api`, `/v3/api-docs`, `/swagger-ui*` to the rest container — the browser sees **one origin**   |
| `corej-rest` | `p300/corej-rest` | the API on `:8080` (not published); sessions, reports, the rule corpora, the metadata store and dictionaries on the `corej-data` volume |

## The images

CI builds both images (`.github/workflows/ci.yml`, job `publish-image`) from the release zip
its build job produced, so an image carries the same bytes as the release. They are pushed to
Docker Hub, namespace `p300` — `docker.io/p300/corej-web` and `docker.io/p300/corej-rest` — for
linux/amd64 and linux/arm64:

| pushed by      | tags                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------ |
| a tag `vX.Y.Z` | `X.Y.Z` and `latest` — `latest` only ever means a release                                        |
| a push to main | `X.Y.Z-SNAPSHOT`, the pom's `<revision>` (moves with main), and `sha-<short commit>` (immutable) |

Each image carries its own repo's versions: a release number or a `sha-` tag of `corej-rest`
names nothing in `corej-web`, so the stacks take one tag per image (`COREJ_REST_TAG`,
`COREJ_WEB_TAG`).

## Run it — the deploy repo

The deploy repo's `corej-web/compose.yaml` runs both containers; its
`compose.remote-rest.yaml` runs `corej-web` alone, its API on another host over HTTPS. Each
`.env.example` pins explicit image tags, never `latest`:

```bash
git clone https://github.com/cumba-oss/cumba-oss-corej-deploy.git
cd cumba-oss-corej-deploy/corej-web && cp .env.example .env     # the tags first
docker compose up -d                                            # Podman: podman-compose up -d
```

Open <http://127.0.0.1:8080/>. Stop with `docker compose down`; the `corej-data` volume survives
(`down -v` deletes it). The stack's README lists every variable.

## What the nginx in front does

[`nginx.conf`](nginx.conf) is the reference for **any** reverse proxy in front of the two apps
(what it forwards, on one origin). It was ported from `cumba-oss-corej-rule-editor-web`'s, with
different limits on `/api/` (review M1) — the rule editor's 4 MB body cap would refuse every
dataset upload:

- `client_max_body_size 512m` — **equal** to corej-rest's multipart limit
  (`spring.servlet.multipart.*`, 512 MB). Raise both together, or nginx answers `413` first.
- `proxy_request_buffering off` — the upload streams through instead of being spooled into the
  container first.
- `proxy_read_timeout 1800s` — sized for a validation run.

The SPA's own responses carry a `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and
`frame-ancestors 'none'`.

## The upstream — `API_UPSTREAM_URL`

nginx proxies `/api`, `/v3/api-docs` and `/swagger-ui*` to `API_UPSTREAM_URL`,
`http(s)://host[:port]` (default `http://corej-rest:8080`, the compose service):

- **`http`** to a corej-rest beside nginx.
- **`https`** to a corej-rest on **another host**, behind a TLS-terminating proxy of its own (the
  corej-rest image speaks plain HTTP). nginx sends the upstream's name as SNI and as `Host`, so
  that proxy serves the API as an ordinary named site — use a **DNS name** the certificate names,
  not an IP address; the browser's host travels in `X-Forwarded-Host`. The certificate is
  verified against `API_UPSTREAM_CA_FILE` (default `/etc/ssl/certs/ca-certificates.crt`, the
  system bundle); for a self-signed or private-CA certificate, mount it and point
  `API_UPSTREAM_CA_FILE` at it. nginx resolves the name once, at start: a changed address of the
  rest host needs a restart of `corej-web`. The deploy repo's `corej-web/compose.remote-rest.yaml`
  runs this shape.

[`20-cumba-upstream.sh`](20-cumba-upstream.sh) stops the container at start-up on a value nginx
would proxy wrongly: a scheme other than `http` / `https`, a missing host, **any path** — even a
trailing `/`, which would make nginx replace the `/api` prefix — a query, an empty or relative
`API_UPSTREAM_CA_FILE` (whatever the scheme), and for `https` a CA file that does not exist.

⚑ **Renamed:** up to `v0.1.3` the image read `API_UPSTREAM=host:port`. It is now
`API_UPSTREAM_URL` with the scheme (`API_UPSTREAM=corej-rest:8080` →
`API_UPSTREAM_URL=http://corej-rest:8080`); a leftover `API_UPSTREAM` stops the container with a
message naming the new variable, so nothing proxies to the default silently.

## The API on a host of its own — `API_BASE_URL`

For a corej-rest that must be served under its own hostname (its own TLS, WAF or scaling): the SPA
at `https://corej.example.com`, corej-rest at `https://corej-api.example.com`, and the browser calls
the API **directly** (PLAN-feature-rest-report-surface.md RS4, the rule editor's mechanism).
corej-rest carries no cookie and no session, so the two need not share a site and the browser
sends no credentials. Every other deployment leaves `API_BASE_URL` empty, the default.

`corej-web`:

- `API_BASE_URL=https://corej-api.example.com` — the API's **origin**, `https://host[:port]`
  (`http://` only for `localhost` / `127.0.0.1`: an https page cannot call plain http); a single
  trailing `/` is stripped, any path, query or fragment, user information or control character is
  refused. At every start [`20-cumba-api-base.envsh`](20-cumba-api-base.envsh) writes it to the
  SPA's `config.js` and allows it in the page's CSP `connect-src`; change it and restart the
  container, nothing is kept from an earlier start.
- `API_UPSTREAM_URL=https://corej-api.example.com` — **required** with `API_BASE_URL`: `/api` on
  the SPA's origin keeps working as a fallback through nginx (_The upstream_ above, CA file
  included), and the image default `http://corej-rest:8080` names a compose service a split
  deployment has not got — nginx would not start. The script refuses that default, and anything
  but `https://` — plain `http://` only beside a plain-http `localhost` / `127.0.0.1`
  `API_BASE_URL`, the local split test (e.g. `http://host.docker.internal:<port>`).

corej-rest, behind its own TLS proxy:

- `COREJ_CORS_ALLOWEDORIGINS=https://corej.example.com` — the SPA's origin, exactly (several:
  comma-separated). corej-rest then answers that origin's preflight and requests on `/api/**`
  (GET, POST, PATCH, DELETE; no credentials). Empty — the default — registers no CORS at all.
- ⚠ **Every browser origin that reaches corej-rest through a proxy must be listed — the API's own
  public origin included if Swagger UI is used.** Set, the list covers all of `/api/**`, and
  corej-rest trusts no forwarded header: behind its TLS proxy every browser origin is foreign to it,
  so a POST, PATCH or DELETE from an unlisted one is refused (`403 Invalid CORS request`). That
  includes the `/api` **fallback** (it carries `Origin: https://corej.example.com`, already listed
  above) and Swagger UI on `https://corej-api.example.com`:
  `COREJ_CORS_ALLOWEDORIGINS=https://corej.example.com,https://corej-api.example.com`.

The deploy repo's `corej-web/compose.split-origin.yaml` and its README walk through the shape.

## The brand

`BRAND=<name>` in the environment of `corej-web` selects the look (`neutral` by default, `p300`
ships too; `BRAND=p300` in the deploy stack's `.env` is enough). An unknown name stops the
container at start-up with the available names in its log ([`25-cumba-brand.sh`](25-cumba-brand.sh))
— the look is never silently the default. To add a brand of your own, mount its folder (the token
contract: [`brands/README.md`](../brands/README.md)) beside the shipped ones in a
`compose.override.yaml` next to the stack's `compose.yaml`:

```yaml
services:
  corej-web:
    volumes:
      - ./my-brands/acme:/usr/share/nginx/html/brands/acme:ro
```

and set `BRAND=acme`.

## Build the image yourself

The image has no Node stage: [`Dockerfile.runtime`](../Dockerfile.runtime) copies a built dist
from `image-ctx/corej-web/` (never the repo-root `dist/`, which `.dockerignore` excludes):

```bash
npm ci && npm run build
mkdir -p image-ctx && rm -rf image-ctx/corej-web && cp -a dist image-ctx/corej-web
docker build -f Dockerfile.runtime -t corej-web:local .
```

Then name `corej-web:local` as the service's `image:` in a `compose.override.yaml` of the deploy
stack. Without
Docker, `npm run dev` proxies `/api` to a corej-rest on `:8080` (`vite.config.ts`).

## Troubleshooting

| symptom                                                   | cause                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toomanyrequests` from Docker Hub                         | the anonymous pull rate limit — `docker login` with any Docker Hub account                                                                                                      |
| `manifest unknown`                                        | the tag in `.env` does not exist on Docker Hub — check it against the image's tags (above)                                                                                      |
| `413 Request Entity Too Large` on an upload               | the file is above nginx's 512m — raise `client_max_body_size` and corej-rest's limit together                                                                                   |
| `cumba brand: BRAND="…" has no …/brand.css; available: …` | a typo in `BRAND`, or a mounted brand without `brand.css`                                                                                                                       |
| `502 Bad Gateway` on `/api/…` right after `up`            | corej-rest is still starting (its healthcheck allows 60 s) — `docker compose logs -f corej-rest`                                                                                |
| `cumba upstream: …` and `corej-web` exits                 | `API_UPSTREAM_URL` / `API_UPSTREAM_CA_FILE` refused at start-up (above), or a leftover `API_UPSTREAM` — rename it                                                               |
| `502 Bad Gateway` on `/api/…` with an `https` upstream    | nginx could not verify the rest host's certificate (`upstream SSL certificate verify error` in its log): wrong `API_UPSTREAM_CA_FILE`, or a name the certificate does not carry |
