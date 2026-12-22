<p align="center">
  <img src=".github/banner.png" width="100%" alt="Mongonaut" />
</p>

<p align="center">
  <strong>A modern, open source MongoDB web interface built for self hosted environments.</strong>
</p>

<p align="center">
  Browse databases, query collections, edit documents, and manage access directly from your browser.
</p>

<p align="center">
  <a href="https://mongonaut.org">Website</a>
  ·
  <a href="https://mongonaut.org">Documentation</a>
  ·
  <a href="https://mongonaut.org/installation">Installation</a>
  ·
  <a href="https://github.com/withzu/mongonaut/releases">Releases</a>
  ·
  <a href="https://github.com/withzu/mongonaut/issues">Issues</a>
</p>

<p align="center">
  <a href="https://github.com/withzu/mongonaut/releases">
    <img alt="Latest release" src="https://img.shields.io/github/v/release/withzu/mongonaut?display_name=tag" />
  </a>
  <a href="https://github.com/withzu/mongonaut/stargazers">
    <img alt="GitHub stars" src="https://img.shields.io/github/stars/withzu/mongonaut" />
  </a>
  <a href="LICENSE">
    <img alt="MIT License" src="https://img.shields.io/github/license/withzu/mongonaut" />
  </a>
</p>

<p align="center">
  <img width="2560" height="1436" alt="Mongonaut interface" src=".github/screenshot.png" />
</p>

## About Mongonaut

Mongonaut is a lightweight MongoDB management interface that runs as a web service alongside your database. It is designed for developers, small teams, internal tools, home labs, and other environments where a browser based MongoDB interface is more practical than a locally installed desktop client.

Mongonaut is built with Next.js, React, TypeScript, and the official MongoDB Node.js driver. It is distributed as a Docker image and licensed under the MIT License.

## Features

* Browse MongoDB databases and collections
* View server, database, and collection information
* Browse large collections with pagination and a selectable page size
* Filter and sort documents with MongoDB queries, and load only the fields you need
* Run aggregation pipelines
* Create, edit, and delete documents without losing BSON types
* Get a warning instead of a silent overwrite when someone else changed the same document
* Import documents from a JSON file and export a collection, or the current query result, as JSON
* View, create, and drop indexes
* Create, rename, duplicate, and delete collections
* Delete databases when write access is enabled
* Use a global read only mode for safer access
* Protect the interface with built in accounts
* Grant access per database and collection
* Use a shared static password for simple internal deployments
* Connect an OpenID Connect identity provider
* Restrict OIDC access with an email allowlist
* Map OIDC groups to administrator access and fine-grained database grants
* Configure session lifetime and login protection
* Recover administrator access with a temporary password
* Audit every data and account change to the container log
* Deploy through GitHub Container Registry on AMD64 and ARM64

## Document Format

Documents are shown and edited as
[MongoDB Extended JSON](https://www.mongodb.com/docs/manual/reference/mongodb-extended-json/), so
types survive editing. An ObjectId reference stays an ObjectId, a date stays a date, and a 64 bit
integer keeps its exact value.

```json
{
  "_id": { "$oid": "66b3f1c2a4e8d90f12345678" },
  "createdAt": { "$date": "2024-08-07T10:15:00.000Z" },
  "views": 42,
  "score": 1.5,
  "externalId": { "$numberLong": "9007199254740993" }
}
```

The same notation works in the query editor, so an `_id` copied out of a document can be pasted
into a filter unchanged. In the query builder a 24 character hex value is recognized as an ObjectId
automatically. Wrap a value in double quotes to force a literal string.

## Quick Start

Mongonaut uses the built in account system by default. The following example starts a temporary MongoDB container and Mongonaut on the same Docker network.

```bash
docker network create mongonaut-network

docker run -d \
  --name mongonaut-mongo \
  --network mongonaut-network \
  mongo:latest

export MONGONAUT_AUTH_SECRET="$(openssl rand -hex 32)"

docker run --rm \
  --name mongonaut \
  --network mongonaut-network \
  -p 8081:8081 \
  -e MONGO_CONNECTION_URL="mongodb://mongonaut-mongo:27017/" \
  -e MONGONAUT_AUTH_MODE="ACCOUNT" \
  -e MONGONAUT_AUTH_SECRET="$MONGONAUT_AUTH_SECRET" \
  ghcr.io/withzu/mongonaut:latest
```

Open `http://localhost:8081` and follow the initial setup to create the first administrator.

Replace `MONGO_CONNECTION_URL` with your own MongoDB URI when connecting to an existing deployment. The hostname must be reachable from inside the Mongonaut container.

> [!WARNING]
> Never expose Mongonaut to the public internet without authentication, TLS, and appropriate network controls. Mongonaut can read and modify the connected database unless read only mode is enabled.

## Docker Compose

Create a `.env` file next to your Compose file:

```dotenv
MONGONAUT_AUTH_SECRET=replace-with-a-random-secret-of-at-least-32-characters
```

You can generate a suitable value with:

```bash
openssl rand -hex 32
```

Create `compose.yml`:

```yaml
services:
  mongo:
    image: mongo:latest
    restart: unless-stopped
    volumes:
      - mongo-data:/data/db
    networks:
      - mongo-network

  mongonaut:
    image: ghcr.io/withzu/mongonaut:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:8081:8081"
    environment:
      MONGO_CONNECTION_URL: mongodb://mongo:27017/
      MONGONAUT_AUTH_MODE: ACCOUNT
      MONGONAUT_AUTH_SECRET: ${MONGONAUT_AUTH_SECRET}
      MONGONAUT_READONLY: "false"
    depends_on:
      - mongo
    networks:
      - mongo-network

volumes:
  mongo-data:

networks:
  mongo-network:
    driver: bridge
```

Start the services:

```bash
docker compose up -d
```

The example binds Mongonaut to localhost. Put a TLS enabled reverse proxy in front of it when remote access is required.

## Container Images

Mongonaut release images are published to GitHub Container Registry and Docker Hub for Linux on AMD64 and ARM64. Both registries carry the same images and tags, so use whichever suits your environment.

```text
ghcr.io/withzu/mongonaut:latest
thezucompany/mongonaut:latest
```

Available versions are listed on the [GitHub Releases page](https://github.com/withzu/mongonaut/releases).

Every release is tagged with its exact version, such as `1.4.2`, and additionally with `1.4`, `1` and `latest`, which always point to the newest matching release. Prereleases only receive their exact version tag.

Images in both registries are immutable: once a version tag is published it is never overwritten or rebuilt. Pin an exact version tag in production to get reproducible deployments and upgrade deliberately.

Release images carry a software bill of materials and a provenance attestation:

```bash
docker buildx imagetools inspect ghcr.io/withzu/mongonaut:latest
```

## Serving Under a Path Prefix

To serve Mongonaut under a path of a host shared with other applications, for example
`https://tools.example.com/mongonaut`, set `MONGONAUT_BASE_PATH` to that path. Every page, asset,
API route, redirect and cookie then lives under it, and the session cookie is scoped to it, so
several instances on one host keep separate sessions.

```bash
docker run --rm \
  -p 127.0.0.1:8081:8081 \
  -e MONGO_CONNECTION_URL="mongodb://host.docker.internal:27017/" \
  -e MONGONAUT_BASE_PATH="/mongonaut" \
  -e MONGONAUT_EXTERNAL_URL="https://tools.example.com" \
  -e MONGONAUT_TRUSTED_PROXY_HOPS="1" \
  -e MONGONAUT_AUTH_SECRET="$(openssl rand -hex 32)" \
  ghcr.io/withzu/mongonaut:latest
```

The reverse proxy forwards the path unchanged, prefix included:

```nginx
location /mongonaut {
    proxy_pass http://127.0.0.1:8081;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Next.js fixes its base path at build time. The image is built with a placeholder that the
container replaces with `MONGONAUT_BASE_PATH` when it starts, from a pristine copy of the files
concerned, so the same image serves any path. Without `MONGONAUT_BASE_PATH` nothing is written at
startup, which keeps read-only root file systems working; with it, the application directory has
to be writable. When building from source, set `MONGONAUT_BASE_PATH` for `pnpm build` instead.

The health check endpoints move under the prefix as well, for example `/mongonaut/api/ready`.

With OIDC, the default callback URL moves under the prefix too: register
`https://tools.example.com/mongonaut/api/auth/oidc/callback` at the identity provider, or set
`MONGONAUT_OIDC_REDIRECT_URL` explicitly.

The base path is applied by the image's start script (`scripts/start.mjs`). A container whose
command is overridden to run `node server.js` directly still works at the root, but ignores
`MONGONAUT_BASE_PATH`.

Scoping the session cookie to the base path keeps sessions apart, but it is not a security
boundary: another application on the same origin can still send same-origin requests to
Mongonaut with the user's cookie. When the other applications on the host are not trusted, serve
Mongonaut on a dedicated (sub)domain instead.

## Health Checks

Mongonaut exposes two unauthenticated endpoints for orchestrators. Both are excluded from the login redirect and neither returns data from your databases.

| Endpoint | Meaning | Status |
| --- | --- | --- |
| `/api/health` | Liveness. The process is up and answering. It does not contact MongoDB, so a slow database never triggers a restart loop. | Always `200` |
| `/api/ready` | Readiness. Reports the running version, whether MongoDB is reachable, and whether the authentication configuration is valid. | `200` when ready, `503` otherwise |

The container health check uses `/api/ready`, so `docker ps` reports unhealthy while MongoDB is unreachable or `MONGONAUT_AUTH_SECRET` is missing.

The response only says whether MongoDB is reachable. The reason for a failed connection is written to the container log, because it can contain internal host names.

```bash
curl -s http://localhost:8081/api/ready
```

```json
{
  "status": "ready",
  "version": "0.1.7",
  "mongo": "connected",
  "auth": { "mode": "ACCOUNT", "enabled": true, "misconfigured": false }
}
```

Use `/api/health` for a Kubernetes liveness probe and `/api/ready` for a readiness probe.

## Authentication

Mongonaut supports four authentication modes through `MONGONAUT_AUTH_MODE`.

| Mode | Description | Recommended use |
| --- | --- | --- |
| `ACCOUNT` | Built in user and administrator accounts stored in a dedicated MongoDB database | Most self hosted and team installations |
| `STATIC_PASSWORD` | One shared password for the entire instance | Small internal installations |
| `OIDC` | Authentication through an OpenID Connect provider | Organizations with an existing identity provider |
| `NONE` | No application level authentication | Local development or an independently protected network only |

Authentication modes other than `NONE` require `MONGONAUT_AUTH_SECRET`.

### Built In Accounts

Built in accounts are enabled by default.

```dotenv
MONGONAUT_AUTH_MODE=ACCOUNT
MONGONAUT_AUTH_SECRET=replace-with-a-random-secret-of-at-least-32-characters
```

On the first visit, Mongonaut asks you to create the initial administrator. Further accounts can then be managed inside Mongonaut.

Account records are stored in the hidden `__mongonaut` database by default. The database name can be changed with `MONGONAUT_SYSTEM_DB`.

### Static Password

```dotenv
MONGONAUT_AUTH_MODE=STATIC_PASSWORD
MONGONAUT_AUTH_SECRET=replace-with-a-random-secret-of-at-least-32-characters
MONGONAUT_AUTH_PASSWORD=replace-with-a-strong-password
```

Static password and account logins include configurable login attempt limits and lockout protection.

### OpenID Connect

```dotenv
MONGONAUT_AUTH_MODE=OIDC
MONGONAUT_AUTH_SECRET=replace-with-a-random-secret-of-at-least-32-characters
MONGONAUT_OIDC_ISSUER=https://identity.example.com
MONGONAUT_OIDC_CLIENT_ID=mongonaut
MONGONAUT_OIDC_CLIENT_SECRET=replace-with-the-client-secret
MONGONAUT_OIDC_SCOPES=openid profile email
```

Mongonaut automatically derives the callback URL from `MONGONAUT_EXTERNAL_URL`, or from the incoming request when it is not set:

```text
https://your-mongonaut-domain.example/api/auth/oidc/callback
```

You can set an explicit callback URL when automatic detection does not match your deployment:

```dotenv
MONGONAUT_OIDC_REDIRECT_URL=https://your-mongonaut-domain.example/api/auth/oidc/callback
```

Access can optionally be restricted to specific email addresses:

```dotenv
MONGONAUT_OIDC_ALLOWED_EMAILS=alice@example.com,bob@example.com
```

When the allowlist is set, the ID token must contain `email_verified: true` for the address. Sign in is refused when the claim is missing or false, so make sure your provider includes it (some providers, for example Microsoft Entra ID, omit it by default).

Leave the allowlist empty to permit every identity successfully authenticated by the configured provider.

#### Role and Group Mapping

By default, any user authenticated via OIDC is granted full administrative access. You can configure group-based authorization mapping using the user's OIDC token claims:

```dotenv
# Name of the claim in the ID token containing the user's groups (defaults to "groups")
MONGONAUT_OIDC_GROUP_CLAIM=groups

# Comma-separated list of OIDC groups that receive instance administrator access
MONGONAUT_OIDC_ADMIN_GROUPS=admins,devops

# JSON mapping of OIDC groups to specific database and collection grants
MONGONAUT_OIDC_GROUP_GRANTS={"developers":[{"database":"app","collection":"*","access":"readWrite"}],"analysts":[{"database":"analytics","collection":"reports","access":"read"}]}
```

When either `MONGONAUT_OIDC_ADMIN_GROUPS` or `MONGONAUT_OIDC_GROUP_GRANTS` is configured:
* Users belonging to an admin group receive full instance administrator access.
* Users belonging to a grant group receive access only to the specified databases and collections (`read` or `readWrite`). Permissions from multiple group memberships are combined.
* Users without any matching groups or grants are denied access.
* If neither variable is configured, all authenticated OIDC users retain full access (default backwards-compatible behavior).

### Disabling Authentication

```dotenv
MONGONAUT_AUTH_MODE=NONE
```

Only use this mode for local development or when access is fully protected by another trusted layer.

## Read Only Mode

Read only mode disables data modifications through Mongonaut.

```dotenv
MONGONAUT_READONLY=true
```

Use read only mode for observability, support access, demonstrations, and environments where users only need to inspect data.

For stronger protection, use a dedicated MongoDB account with only the required database permissions. Account mode also needs permission to store account data in the configured Mongonaut system database.

## Environment Variables

### MongoDB and Runtime

| Variable | Description | Default |
| --- | --- | --- |
| `MONGO_CONNECTION_URL` | MongoDB connection string used by Mongonaut | `mongodb://localhost:27017` |
| `MONGONAUT_READONLY` | Disables write operations when set to `true` | `false` |
| `MONGONAUT_TIMEOUT` | MongoDB connection and server selection timeout in milliseconds | `5000` |
| `MONGONAUT_QUERY_TIMEOUT` | Upper bound for a single query or pipeline in milliseconds | `15000` |
| `MONGONAUT_UPDATE_CHECK` | Checks GitHub for a newer release and shows a small hint to administrators | `true` |
| `MONGONAUT_BLOCK_BOTS` | Answers crawlers, scanners and HTTP clients without a browser User-Agent with `403` | `true` |
| `MONGONAUT_BASE_PATH` | Path prefix to serve Mongonaut under, for example `/mongonaut`. See [Serving Under a Path Prefix](#serving-under-a-path-prefix) | None, served at the root |

Set `MONGO_CONNECTION_URL` explicitly when running Mongonaut in a container. The fallback address points to the Mongonaut container itself.

The update check runs on the server at most every six hours and only contacts `api.github.com`. It sends no data about your databases, only the running version in the User-Agent. When a newer release exists, the About icon in the sidebar shows a small dot and the About page links to the release notes. Without internet access the check fails silently. Set `MONGONAUT_UPDATE_CHECK=false` to turn it off.

Mongonaut keeps itself out of search engines. Every response carries `X-Robots-Tag: noindex`, every page has a matching robots meta tag, and with `MONGONAUT_BLOCK_BOTS` enabled, requests whose User-Agent identifies a crawler, scanner or command line client such as `curl` are refused with `403`. Requests without a User-Agent are refused as well. `/api/health`, `/api/ready` and `/robots.txt` stay reachable for probes. Set `MONGONAUT_BLOCK_BOTS=false` if you call Mongonaut from scripts.

### Limits

| Variable | Description | Default |
| --- | --- | --- |
| `MONGONAUT_MAX_PAGE_SIZE` | Largest page size a user can request | `200` |
| `MONGONAUT_EXPORT_MAX_DOCUMENTS` | Maximum documents in a single JSON export | `50000` |
| `MONGONAUT_IMPORT_MAX_DOCUMENTS` | Maximum documents a single import inserts | `10000` |
| `MONGONAUT_ALLOW_SERVER_JS` | Allows `$where`, `$function`, and `$accumulator` | `false` |
| `MONGONAUT_SIDEBAR_STATS` | Reads per collection size and document count | `true` |
| `MONGONAUT_SIDEBAR_STATS_MAX_COLLECTIONS` | Skips those statistics above this collection count | `100` |
| `MONGONAUT_AUDIT_LOG` | Writes one JSON audit line per change to stdout | `true` |

`$where`, `$function`, and `$accumulator` execute JavaScript inside MongoDB. Any user with read
access could use them to occupy database CPU, so they stay disabled unless you enable them.

### Authentication

| Variable | Description | Default |
| --- | --- | --- |
| `MONGONAUT_AUTH_MODE` | Authentication mode: `NONE`, `STATIC_PASSWORD`, `OIDC`, or `ACCOUNT` | `ACCOUNT` |
| `MONGONAUT_AUTH_SECRET` | Secret used to protect authentication sessions. Required for every mode except `NONE`, minimum 32 characters | None |
| `MONGONAUT_SESSION_TTL` | Session lifetime in seconds | `86400` |
| `MONGONAUT_AUTH_PASSWORD` | Shared password used by `STATIC_PASSWORD` mode | None |
| `MONGONAUT_EXTERNAL_URL` | Public base URL of Mongonaut, for example `https://mongonaut.example.com`. Used for all redirects, the derived OIDC callback URL, and to decide whether cookies are marked `Secure` | Derived from the incoming request |

A secret shorter than 32 characters is rejected and logged as a misconfiguration. Mongonaut then
refuses all data access until it is replaced.

Behind a reverse proxy, the request URL Mongonaut sees can be its internal listen address, such as
`http://0.0.0.0:8081`, instead of the address in the browser. Set `MONGONAUT_EXTERNAL_URL` to the
public URL when redirects point to such an internal address, or when a proxy terminates TLS and
session cookies would otherwise be sent without the `Secure` flag.

### Login Protection

These settings apply to static password and account logins.

| Variable | Description | Default |
| --- | --- | --- |
| `MONGONAUT_LOGIN_MAX_ATTEMPTS` | Maximum login attempts per client within the configured window | `5` |
| `MONGONAUT_LOGIN_WINDOW_SECONDS` | Per client attempt window in seconds | `900` |
| `MONGONAUT_LOGIN_LOCKOUT_SECONDS` | Lockout duration in seconds | `900` |
| `MONGONAUT_LOGIN_GLOBAL_MAX_ATTEMPTS` | Maximum login attempts across the complete instance within the global window | `50` |
| `MONGONAUT_LOGIN_GLOBAL_WINDOW_SECONDS` | Global attempt window in seconds | `300` |
| `MONGONAUT_TRUSTED_PROXY_HOPS` | Number of trusted reverse proxies in front of Mongonaut | `0` |

Per client limits need a trustworthy client address. Since any caller can send an
`X-Forwarded-For` header, Mongonaut only reads it when `MONGONAUT_TRUSTED_PROXY_HOPS` is at least
`1`. Set it to the number of proxies you control, for example `1` behind a single nginx, Traefik,
or Cloudflare Tunnel.

* With the default of `0` the header is ignored and all callers share one limit. Five failed attempts
  by one person then lock everyone out for 15 minutes, so always set the value behind a proxy.
* Do not set it higher than the actual number of proxies. Mongonaut would then trust a part of the
  header that the caller controls, and the per client limit could be bypassed.
* Make sure Mongonaut is only reachable through the proxy, for example by publishing the port as
  `127.0.0.1:8081:8081`. Anyone who reaches it directly could forge the header.
* The proxy has to append the client address to `X-Forwarded-For`. nginx does not do this by default
  and passes on whatever the caller sent, so add this line to the `location` block:

```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

### OpenID Connect

| Variable | Description | Default |
| --- | --- | --- |
| `MONGONAUT_OIDC_ISSUER` | OIDC issuer URL | None |
| `MONGONAUT_OIDC_CLIENT_ID` | OIDC client identifier | None |
| `MONGONAUT_OIDC_CLIENT_SECRET` | OIDC client secret | None |
| `MONGONAUT_OIDC_SCOPES` | Space separated OIDC scopes | `openid profile email` |
| `MONGONAUT_OIDC_REDIRECT_URL` | Explicit OIDC callback URL | Derived from `MONGONAUT_EXTERNAL_URL` or the incoming request |
| `MONGONAUT_OIDC_ALLOWED_EMAILS` | Optional comma separated email allowlist | All authenticated identities |
| `MONGONAUT_OIDC_GROUP_CLAIM` | ID token claim name containing user group memberships | `groups` |
| `MONGONAUT_OIDC_ADMIN_GROUPS` | Optional comma separated list of groups granted instance administrator access | None |
| `MONGONAUT_OIDC_GROUP_GRANTS` | Optional JSON object mapping group names to database/collection grants | None |

### Account Mode

| Variable | Description | Default |
| --- | --- | --- |
| `MONGONAUT_SYSTEM_DB` | Internal database used to store Mongonaut accounts | `__mongonaut` |
| `MONGONAUT_RECOVERY_TTL_MINUTES` | Lifetime of temporary recovery passwords in minutes | `30` |

The system database carries a schema version in its `meta` collection. Mongonaut upgrades it automatically on startup. A release refuses to use a system database written by a newer release, so back up `MONGONAUT_SYSTEM_DB` before upgrading if you might need to roll back.

## Administrator Password Recovery

Account mode includes a server side recovery command. It creates a temporary password without replacing the existing password immediately. Signing in with the temporary password requires the user to choose a new password.

Recover a specific account from a running container:

```bash
docker exec -it mongonaut node scripts/recovery.mjs admin@example.com
```

Recover all administrator accounts:

```bash
docker exec -it mongonaut node scripts/recovery.mjs
```

The temporary password is printed in the container console and remains valid for the configured recovery period.

## Security Recommendations

Mongonaut provides direct access to MongoDB data. Treat it like any other administrative interface.

1. Keep application authentication enabled.
2. Use HTTPS through a trusted reverse proxy or secure access gateway.
3. Do not expose the MongoDB port publicly.
4. Restrict Mongonaut and MongoDB with container or host network rules.
5. Use a dedicated MongoDB account with only the permissions the deployment requires.
6. Enable read only mode when users do not need to modify data.
7. Store secrets outside the repository and rotate them when exposure is suspected.
8. Set `MONGONAUT_TRUSTED_PROXY_HOPS` when running behind a reverse proxy so per client login limits work.
9. Leave `MONGONAUT_ALLOW_SERVER_JS` disabled unless you need server side JavaScript in queries.
10. Collect the audit lines from the container log if you need to know who changed what.
11. Keep Mongonaut and MongoDB updated.

Mongonaut sends `X-Frame-Options: DENY`, a restrictive `Content-Security-Policy` with
`frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff` on
every response.

### Audit Log

Every change to data or accounts writes one JSON line to stdout:

```text
[mongonaut:audit] {"ts":"2024-08-07T10:15:00.000Z","action":"collection.drop","actor":"account:admin@example.com","outcome":"success","database":"shop","collection":"orders"}
```

Denied attempts are recorded as well. Set `MONGONAUT_AUDIT_LOG=false` to turn this off.

The documentation includes a guide for securing Mongonaut with [Cloudflare Zero Trust Tunnel](https://mongonaut.org/security/zero-trust-tunnel).

## Local Development

### Requirements

* Node.js 24
* pnpm 11
* A reachable MongoDB instance

### Setup

Clone the repository:

```bash
git clone https://github.com/withzu/mongonaut.git
cd mongonaut
```

Install dependencies:

```bash
pnpm install
```

Create a local environment file:

```bash
cp .env.example .env.local
```

At minimum, configure the MongoDB connection and authentication secret:

```dotenv
MONGO_CONNECTION_URL=mongodb://localhost:27017/
MONGONAUT_AUTH_MODE=ACCOUNT
MONGONAUT_AUTH_SECRET=replace-with-a-random-secret-of-at-least-32-characters
```

Start the development server:

```bash
pnpm dev
```

Open `http://localhost:3000`.

### Useful Commands

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the development server |
| `pnpm build` | Create a production build |
| `pnpm start` | Start the production server |
| `pnpm lint` | Run oxlint |
| `pnpm typecheck` | Run the TypeScript compiler without emitting output |
| `pnpm format` | Format supported source files with Prettier |
| `pnpm test:format` | Check source formatting |
| `pnpm recovery [email]` | Create a temporary password for an account or all administrators |

## Build the Docker Image Locally

```bash
docker build -t mongonaut:local .
```

Run the local image:

```bash
docker run --rm \
  --name mongonaut \
  -p 8081:8081 \
  -e MONGO_CONNECTION_URL="mongodb://host.docker.internal:27017/" \
  -e MONGONAUT_AUTH_MODE="ACCOUNT" \
  -e MONGONAUT_AUTH_SECRET="$(openssl rand -hex 32)" \
  mongonaut:local
```

Depending on the operating system and Docker configuration, the host address may need to be replaced with another address reachable from the container.

## Contributing

Contributions, bug reports, and feature ideas are welcome.

1. Search the existing [issues](https://github.com/withzu/mongonaut/issues) before opening a new one.
2. Open an issue before starting a large or behavior changing contribution.
3. Fork the repository and create a focused branch.
4. Keep changes small and document relevant behavior.
5. Run linting and formatting checks before opening a pull request.

```bash
pnpm lint
pnpm typecheck
pnpm test:format
pnpm build
```

## Project Status

Mongonaut is actively developed. Releases follow semantic versioning, so breaking changes to configuration or behavior only ship with a new major version.

See the [release history](https://github.com/withzu/mongonaut/releases) for current versions and changes.

## License

Mongonaut is licensed under the [MIT License](LICENSE).

Mongonaut is developed by [The Zu Company](https://thezucompany.com).
