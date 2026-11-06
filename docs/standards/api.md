# API standards

Last checked: 2026-11-05

Scope: the HTTP API in `packages/senly/src/api` (routes, middlewares, error serialization) and the error package `packages/errors`.

## Sources

| Source                                              | Version / edition                                                            | URL                                                                         | How currency was confirmed                                                                                                                                                                                                                      |
| --------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RFC 9110 HTTP Semantics (STD 97)                    | June 2022, Internet Standard                                                 | https://www.rfc-editor.org/rfc/rfc9110                                      | `rfc9110.json` on rfc-editor.org, 2026-11-05: `obsoleted_by` empty, `updated_by` empty. Newest.                                                                                                                                                 |
| RFC 6585 Additional HTTP Status Codes (428, 429)    | April 2012, Proposed Standard                                                | https://www.rfc-editor.org/rfc/rfc6585                                      | `rfc6585.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| RFC 9457 Problem Details for HTTP APIs              | July 2023, Proposed Standard (obsoletes RFC 7807)                            | https://www.rfc-editor.org/rfc/rfc9457                                      | `rfc9457.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| RFC 9651 Structured Field Values for HTTP           | Proposed Standard                                                            | https://www.rfc-editor.org/rfc/rfc9651                                      | `rfc9651.json`, 2026-11-05: not obsoleted, not updated. Syntax base for both drafts below.                                                                                                                                                      |
| RFC 6648 Deprecating the "X-" Prefix                | Best Current Practice                                                        | https://www.rfc-editor.org/rfc/rfc6648                                      | `rfc6648.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| RFC 9562 Universally Unique IDentifiers (UUIDs)     | Proposed Standard                                                            | https://www.rfc-editor.org/rfc/rfc9562                                      | `rfc9562.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| RFC 9745 The Deprecation HTTP Response Header Field | March 2025, Proposed Standard                                                | https://www.rfc-editor.org/rfc/rfc9745                                      | `rfc9745.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| RFC 8594 The Sunset HTTP Header Field               | May 2019, Informational                                                      | https://www.rfc-editor.org/rfc/rfc8594                                      | `rfc8594.json`, 2026-11-05: not obsoleted, not updated.                                                                                                                                                                                         |
| DRAFT: The Idempotency-Key HTTP Header Field        | draft-ietf-httpapi-idempotency-key-header-08, 2026-10-22, expires 2027-04-25 | https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/ | Datatracker, 2026-11-05: Active Internet-Draft, httpapi WG Document, IESG state "I-D Exists". Not an RFC.                                                                                                                                       |
| DRAFT: RateLimit header fields for HTTP             | draft-ietf-httpapi-ratelimit-headers-11, 2026-05-23, expires 2026-11-24      | https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/      | Datatracker, 2026-11-05: Active Internet-Draft, httpapi WG Document, IESG state "I-D Exists". HTTPDIR early review of -10: "Not ready". Not an RFC.                                                                                             |
| Stripe API reference: Idempotent requests           | Live page, API v1 section                                                    | https://docs.stripe.com/api/idempotent_requests                             | Fetched 2026-11-05. Stripe docs carry no edition number; only the v1 rules are used.                                                                                                                                                            |
| Stripe API reference: Pagination                    | Live page, API v1                                                            | https://docs.stripe.com/api/pagination                                      | Fetched 2026-11-05.                                                                                                                                                                                                                             |
| Stripe API reference: Errors                        | Live page                                                                    | https://docs.stripe.com/api/errors                                          | Fetched 2026-11-05.                                                                                                                                                                                                                             |
| Zalando RESTful API Guidelines                      | Page footer "Last updated 2026-09-29 15:36:07 UTC"                           | https://opensource.zalando.com/restful-api-guidelines/                      | Footer timestamp and changelog read 2026-11-05. Chosen style guide (see Project decisions).                                                                                                                                                     |
| better-call (router)                                | 1.4.4 (bun.lock)                                                             | https://github.com/better-auth/better-call/releases                         | npm registry 2026-11-05: `latest` is 1.4.5 (2026-11-03). A newer major exists: 2.x (2.0.6, dist-tag `release-2.0`). Release notes 1.4.0 to 1.4.5 read; no versioned docs site exists, so the installed `dist` code for 1.4.4 was read directly. |

## Checklist

### Methods and status codes

- GET, HEAD and OPTIONS handlers make no state change the client asked for; any action with a side effect is a POST. — https://www.rfc-editor.org/rfc/rfc9110#section-9.2.1 (RFC 9110)
- Sending the same PUT or DELETE twice creates no second event, ledger entry, webhook delivery or audit log. — https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2 (RFC 9110)
- Workers, SDKs and test helpers never retry a POST automatically unless it carries an `Idempotency-Key`. — https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2 (RFC 9110)
- A POST that creates a resource returns 201 with the created object in the body. — https://www.rfc-editor.org/rfc/rfc9110#section-15.3.2 (RFC 9110)
- A POST that only queues work (an STK prompt) returns 202, and the body names the GET that reports the final state. — https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3 (RFC 9110)
- Malformed JSON, failed schema validation and a missing required header return 400. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.1 (RFC 9110)
- An unknown id in the path returns 404 with code `<RESOURCE>_NOT_FOUND`. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.5 (RFC 9110)
- A request that conflicts with current state (lost status race, refund already in flight, invoice no longer payable) returns 409, and `error.context` names the current state. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.10 (RFC 9110)
- 422 is used only when the body parses and passes schema validation but cannot be carried out (for example `LEDGER_GROUP_UNBALANCED`). — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.21 (RFC 9110)
- A body with a Content-Type other than `application/json` (or `text/event-stream` on stream routes) returns 415, never 400 or 500. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.16 (RFC 9110)
- Every 503 `SERVICE_UNAVAILABLE` and `DATABASE_UNAVAILABLE` response sends `Retry-After` equal to `error.agent.wait_seconds` (30), as `serviceUnavailableResponse` documents. — https://www.rfc-editor.org/rfc/rfc9110#section-15.6.4 (RFC 9110)
- `Retry-After` is always an integer number of seconds of at least 1, never a date and never 0. — https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3 (RFC 9110)
- Request headers are read through the `Headers` API (case-insensitive), never by a raw object key. — https://www.rfc-editor.org/rfc/rfc9110#section-5.1 (RFC 9110)

### Error bodies

- `error.status` always equals the HTTP status of the response. — https://www.rfc-editor.org/rfc/rfc9457#section-3.1.2 (RFC 9457)
- Error bodies never carry stack traces, SQL, Postgres table or constraint names, or driver `detail` text; the 409/400 bodies built from Postgres errors (`23505`, `23514`, `23502`) return only the API field name. — https://www.rfc-editor.org/rfc/rfc9457#section-5 (RFC 9457)
- 500 responses carry the fixed message "An unexpected error occurred" and no other detail. — https://opensource.zalando.com/restful-api-guidelines/#177 (2026-09-29)
- Each error code is listed in the endpoint's OpenAPI responses with its HTTP status, and each listed code is one the server can emit (`INVALID_CURSOR` and `MUTUALLY_EXCLUSIVE_PARAMS` are documented but never thrown). — https://www.rfc-editor.org/rfc/rfc9457#section-4 (RFC 9457)
- Error `code` values are UPPER_SNAKE_CASE (`invalid_schema_version` in `utils/schemas.ts` is the one outlier). — https://opensource.zalando.com/restful-api-guidelines/#240 (2026-09-29)
- Adding a member to the error envelope is allowed in a version; renaming or removing one needs a new API version. — https://www.rfc-editor.org/rfc/rfc9457#section-3.2 (RFC 9457)
- Every error body carries `request_id` equal to the `X-Request-Id` response header. — https://www.rfc-editor.org/rfc/rfc9457#section-3.1.5 (RFC 9457)

### Idempotency-Key

- POSTs that move money or create billable objects (`/payment_intents`, `/payment_intents/:id/confirm`, `/refunds`, `/checkout/sessions`) reject a missing or blank `Idempotency-Key` with 400 `IDEMPOTENCY_KEY_REQUIRED`. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.7 (DRAFT -08)
- The same key with a different fingerprint fails and never replays the first response. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.2 (DRAFT -08)
- The same key sent while the first request is still running returns 409 `IDEMPOTENCY_IN_PROGRESS`. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.6 (DRAFT -08)
- The same key and body after completion returns the stored status and the stored body unchanged, with no second side effect. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.6 (DRAFT -08)
- The fingerprint covers every body field that changes the outcome; changing any one of them under the same key fails. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.4 (DRAFT -08)
- The API docs state the key lifetime (24 hours) and the in-flight lock (5 minutes). — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.5.2 (DRAFT -08)
- A key longer than 255 characters returns 400 before any database write (the `idempotency_records.key` column is 255 characters). — https://docs.stripe.com/api/idempotent_requests (Stripe API v1, fetched 2026-11-05)
- Validation and 404 lookups run before the key is claimed, so a request that fails them can be retried with the same key. — https://docs.stripe.com/api/idempotent_requests (Stripe API v1, fetched 2026-11-05)
- GET and DELETE never require an `Idempotency-Key`. — https://docs.stripe.com/api/idempotent_requests (Stripe API v1, fetched 2026-11-05)
- SDKs and examples generate keys as UUIDs, never from emails, phone numbers or other personal data. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-08#section-2.2 (DRAFT -08)

### Concurrency and conditional requests

- A status change runs as a compare-and-set on the expected statuses inside the same transaction; when the row changed first, the request returns 409 and makes no write. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.10 (RFC 9110)
- If an endpoint adds `ETag`, the value changes whenever any field of the representation changes. — https://www.rfc-editor.org/rfc/rfc9110#section-8.8.3 (RFC 9110)
- If an endpoint accepts `If-Match`, it compares entity tags strongly and checks the condition before doing any work. — https://www.rfc-editor.org/rfc/rfc9110#section-13.1.1 (RFC 9110)
- A false `If-Match` returns 412 and changes nothing. — https://www.rfc-editor.org/rfc/rfc9110#section-15.5.13 (RFC 9110)
- An endpoint that requires a conditional request returns 428 when `If-Match` is missing. — https://www.rfc-editor.org/rfc/rfc6585#section-3 (RFC 6585)

### Rate limiting

- A throttled request returns 429 with `Retry-After`, and `Retry-After`, `error.context.retry_after` and `error.agent.wait_seconds` hold the same integer. — https://www.rfc-editor.org/rfc/rfc6585#section-4 (RFC 6585)
- Admitted responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`, not only 429 responses. — https://opensource.zalando.com/restful-api-guidelines/#153 (2026-09-29)
- The OpenAPI description of `X-RateLimit-Reset` states its unit (epoch seconds, as sent today). — https://opensource.zalando.com/restful-api-guidelines/#153 (2026-09-29)
- If `RateLimit` / `RateLimit-Policy` are added, they use Structured Field syntax (`"create";r=12;t=40`), `t` in seconds, and never appear in trailers. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-11#section-4 (DRAFT -11)
- When `RateLimit` and `Retry-After` appear together, `Retry-After` is not earlier than the end of the `t` window. — https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-11#section-6 (DRAFT -11)

### Pagination

- List endpoints accept `limit` (1 to 100, default 10), `starting_after` and `ending_before`, and reject the last two together with 400. — https://docs.stripe.com/api/pagination (Stripe API v1, fetched 2026-11-05)
- List responses are `{ object: "list", data, has_more, url }`, and `url` equals the real route path under the base path (today `listCustomers` returns `/v1/customers` for a route served at `/api/billing/customers`). — https://docs.stripe.com/api/pagination (Stripe API v1, fetched 2026-11-05)
- Default list order is newest first. — https://docs.stripe.com/api/pagination (Stripe API v1, fetched 2026-11-05)
- Walking every page forward and then backward returns each row exactly once, including rows that share the same sort value; the keyset query orders by the sort field, then `id` (today `keysetPage` sorts by the field alone). — https://opensource.zalando.com/restful-api-guidelines/#160 (2026-09-29)
- A `starting_after` or `ending_before` id that matches no row returns 400 `INVALID_CURSOR`, not the first page. — https://opensource.zalando.com/restful-api-guidelines/#160 (2026-09-29)
- List responses carry no total count. — https://opensource.zalando.com/restful-api-guidelines/#254 (2026-09-29)

### Ids, names and fields

- JSON property names are snake_case. — https://opensource.zalando.com/restful-api-guidelines/#118 (2026-09-29)
- Query parameter names are snake_case. — https://opensource.zalando.com/restful-api-guidelines/#130 (2026-09-29)
- Enum values are UPPER_SNAKE_CASE strings (`SUCCEEDED`, `PROCESSING`). — https://opensource.zalando.com/restful-api-guidelines/#240 (2026-09-29)
- A null property and an absent property mean the same thing in requests and responses. — https://opensource.zalando.com/restful-api-guidelines/#123 (2026-09-29)
- Public ids are UUIDv7, so sorting by `id` gives creation order; client-supplied ids (`customerCreateSchema.id`) are accepted only as UUIDv7. — https://www.rfc-editor.org/rfc/rfc9562#section-6.11 (RFC 9562)
- API logic never reads a timestamp out of an id; ids are compared and sorted only. — https://www.rfc-editor.org/rfc/rfc9562#section-6.12 (RFC 9562)
- No id grants access on its own; public pay and checkout links use a separate random token, never a resource id. — https://www.rfc-editor.org/rfc/rfc9562#section-8 (RFC 9562)
- New custom headers carry no `X-` prefix. — https://www.rfc-editor.org/rfc/rfc6648#section-3 (RFC 6648)
- The OpenAPI common headers name the version header the server sends (`X-Senly-Version`; `commonHeaders` says `X-Api-Version`). — https://opensource.zalando.com/restful-api-guidelines/#101 (2026-09-29)

### Router library

- The router is created per request from a copy of the payment context (`router({ ...ctx })`) while better-call is below 1.4.5; 1.4.4 merges endpoint middleware results (`requestId`, `version`, `rateLimit`) into the shared `routerContext` object. — https://github.com/better-auth/better-call/releases/tag/v1.4.5 (better-call 1.4.4; fix in 1.4.5, PR #222)
- A request whose Content-Type only starts with an allowed type (for example `application/jsonx`) is rejected; better-call 1.4.5 fixed exact media-type matching, so this needs a test on 1.4.4. — https://github.com/better-auth/better-call/releases/tag/v1.4.5 (better-call 1.4.4; fix in 1.4.5)

## Project decisions

- Style guide: Zalando RESTful API Guidelines (2026-09-29) apply to anything this file and the code do not already decide. Zalando is the only one of the three candidates that requires snake_case JSON properties (#118) and query parameters (#130), documents the `X-RateLimit-*` trio the server already sends (#153) and prefers cursor pagination (#160). Microsoft's Azure and Graph guidelines require camelCase JSON fields; Google AIP-140 defines field names in protobuf and maps them to JSON. Existing conventions below override Zalando.
- Router: better-call `createRouter` with `routerMiddleware: []`, `allowedMediaTypes: ["application/json", "text/event-stream"]`, and all errors turned into the envelope in `onError`. — `packages/senly/src/api/index.ts`
- Router per request: `router({ ...ctx })` builds a fresh router from a shallow copy of the payment context for each request. — `packages/senly/src/init/base.ts`
- Base path: `/api/billing` unless `basePath` is set. — `packages/senly/src/context/create-payment-context.ts`
- Error envelope: `{ error: { type, code, status, message, param?, location?, errors?, plugin_id?, request_id, timestamp, context?, action?, agent? } }`, sent as `application/json`. — `packages/senly/src/errors/index.ts` (`ApiErrorEnvelope`)
- Error `type`: one of `invalid_request_error`, `payment_error`, `authentication_error`, `rate_limit_error`, `provider_error`, `api_error`, `plugin_error`; without an explicit type, 401 maps to `authentication_error`, 402 to `payment_error`, 429 to `rate_limit_error`, other 4xx to `invalid_request_error`, 5xx to `api_error`. — `packages/errors/src/types/index.ts`, `packages/senly/src/api/utils/error-type.ts`
- Errors are thrown as `new ApiError(message, CODE, status, context)`; `context.param`, `context.location` and `context.errors` are lifted to the top of the envelope, and the rest stays under `context`. — `packages/errors/src/index.ts`, `serializeApiError` in `packages/senly/src/api/index.ts`
- Guidance block: `action` is the next step for the app's engineers; `agent` is `{ retry: "same_request" | "new_payment" | "after_wait" | "none", wait_seconds?, needs_customer, instruction }` for automated clients. Both come from `error.guidance` or from `API_ERROR_GUIDANCE` by code. — `packages/errors/src/types/index.ts`, `packages/errors/src/api-error-agent.ts`
- Validation errors: 400 `VALIDATION_ERROR` with `param`, `location` (`body`, `query` or `path`) and `errors[]`, the top-level fields repeating the first item; unparseable JSON is 400 `INVALID_JSON`. — `packages/senly/src/api/index.ts`
- Postgres errors: `23505` becomes 409 `<RESOURCE>_ALREADY_EXISTS`, `23514` becomes 400 `DATABASE_CONSTRAINT_VIOLATION`, `23502` becomes 400 `REQUIRED_FIELD_MISSING`. — `createPersistenceApiError` in `packages/senly/src/api/index.ts`
- Unhandled errors: logged with `request_id` and route, returned as 500 `INTERNAL_SERVER_ERROR` with message "An unexpected error occurred". — `packages/senly/src/api/index.ts`
- Request id: the server generates `req_<uuid>` and sends it as `X-Request-Id` on every response; a client-sent value is ignored. — `packages/senly/src/api/middlewares/request-id.ts`
- API version: date-named versions (`2026-08-27`) from the schema registry, fixed by the server's `version` option and echoed as `X-Senly-Version`; a client cannot pick a version per request, and a deprecated version is refused with an error. — `packages/senly/src/api/middlewares/version.ts`, `packages/senly/src/utils/version.ts`, `packages/senly/src/utils/schemas.ts`
- Timestamps: resource fields (`created_at`, `updated_at`, `expires_at`) are integer epoch seconds; the error envelope `timestamp` is epoch milliseconds. — `toUnix` in `packages/senly/src/db/utils/index.ts`, `serializeApiError` in `packages/senly/src/api/index.ts`
- Money: `amount` is an integer in minor units with a separate `currency` (default `KES`). — `packages/senly/src/schemas/versions/2026-08-27/api/payment-intent.schema.ts`
- Paths: plural snake_case nouns (`/payment_intents`, `/invoice_line_items`, `/test_clocks`); actions are POST sub-paths (`/payment_intents/:id/confirm`, `/refunds/:id/process`, `/invoices/:id/void`). Outliers: `/webhook-endpoints`, `/webhook-deliveries` (kebab-case) and `/checkout/sessions` (nested). — `packages/senly/src/api/routes/`
- Methods: POST creates and runs actions; PUT updates with a partial body (every field optional, at least one required); PATCH is used only by agent identities, agent policies and license keys; DELETE returns `{ id, object, deleted: true }`. — `packages/senly/src/schemas/versions/2026-08-27/api/customer.schema.ts`, `packages/senly/src/api/routes/agents/index.ts`, `packages/senly/src/api/routes/license-keys/index.ts`
- 202: `POST /pay/:token` and `POST /checkout/sessions/public/:token/pay` return 202 after queuing the STK prompt. — `packages/senly/src/api/routes/pay/index.ts`, `packages/senly/src/api/routes/checkout-sessions/index.ts`
- Body ids that match no row return 404 `<RESOURCE>_NOT_FOUND` (for example `INVOICE_NOT_FOUND` on `POST /payment_intents`). — `packages/senly/src/api/routes/payment-intents/index.ts`
- Resource shape: every object carries an `object` literal (`"customer"`, `"payment_intent"`). — `packages/senly/src/db/adapters/internal-adapter.ts`
- Ids: public ids are `<prefix>_<uuidv7>` with prefixes from `PREFIXES` (`cus`, `pi`, `in`, `ref`, `sub` and others); the database stores the bare UUID, `addPrefix` adds the prefix on output and `stripPrefix` removes it on input; each id field is validated by `publicIdSchema(prefix)`. — `packages/senly/src/db/utils/index.ts`, `packages/senly/src/utils/public-id.ts`
- Pagination: `limit` 1 to 100 (default 10), `starting_after` / `ending_before` as public ids, mutual exclusion enforced by a schema refine (so it surfaces as `VALIDATION_ERROR`); `cursorPage` orders by `id` descending; `keysetPage` orders by a chosen field. — `packages/senly/src/db/adapters/internal/pagination.ts`, `packages/senly/src/schemas/versions/2026-08-27/api/customer.schema.ts`
- Idempotency header: `Idempotency-Key`, read case-insensitively and trimmed by `readIdempotencyKey`, required on `POST /payment_intents`, `POST /payment_intents/:id/confirm`, `POST /refunds` and `POST /checkout/sessions`; a blank key gives 400 `IDEMPOTENCY_KEY_REQUIRED` and a key over 255 characters gives 400 `IDEMPOTENCY_KEY_TOO_LONG`, both before any write. — `packages/senly/src/idempotency/index.ts`, `packages/senly/src/api/routes/payment-intents/index.ts`, `packages/senly/src/api/routes/refunds/index.ts`, `packages/senly/src/api/routes/checkout-sessions/index.ts`
- Idempotency key syntax: the server accepts the key both as a bare token (Stripe, `KG5LxwFBepaKHyUD`) and as a Structured Field String (DRAFT -08 §2.1, `"8e03978e-…"`); `readIdempotencyKey` strips one pair of surrounding double quotes, so `"abc"` and `abc` are the same key, and the 255-character limit applies after stripping. A lone or unbalanced quote stays part of the key. — `packages/senly/src/idempotency/index.ts`
- Idempotency scope and fingerprint: records are unique on `(scope, key)` with scope `<operation>:<parent id>` (`payment_intent.create:<customer_id>`, `refund.create:<payment_intent_id>`); the fingerprint is SHA-256 of a key-sorted JSON of the outcome fields. — `packages/senly/src/idempotency/index.ts`, `packages/senly/src/schema-registry/versions/2026-08-27/tables/idempotency-records.ts`
- Idempotency lifetimes: in-flight lock 5 minutes (a stale lock can be taken over), record TTL 24 hours. — `packages/senly/src/idempotency/index.ts`
- Idempotency responses: completed key replays the stored body and status (default 201); different body gives 400 `IDEMPOTENCY_KEY_REUSE`; in flight gives 409 `IDEMPOTENCY_IN_PROGRESS`; failed first attempt gives 409 `IDEMPOTENCY_REQUEST_FAILED`; expired record gives 409 `IDEMPOTENCY_RECORD_EXPIRED`; lost lock gives 409 `IDEMPOTENCY_OWNERSHIP_LOST`. — `packages/errors/src/index.ts`
- Event idempotency keys are generated by the server from event type and object id, never from client input. — `packages/senly/src/api/utils/generate-event-idempotency-key.ts`
- Concurrency control: no `ETag` or `If-Match`; state changes use `update<Resource>StatusIfCurrent(id, expectedStatuses, patch)` and a lost race throws 409 (for example `REFUND_ALREADY_PROCESSING`). — `packages/senly/src/db/adapters/internal-adapter.ts`, `packages/senly/src/api/routes/refunds/index.ts`
- Rate limits: sliding window per category (read 500, create 200, update 200, delete 100 requests per 60 s), keyed by the client IP from `trustedIpHeaders`; simulator requests are exempt. — `packages/senly/src/api/middlewares/rate-limit.ts`
- Rate-limit headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (epoch seconds) on admitted responses; 429 `RATE_LIMIT_EXCEEDED` adds `Retry-After` (seconds, minimum 1) and `context: { limit, remaining, reset, retry_after, category }`. — `packages/senly/src/api/middlewares/rate-limit.ts`, `packages/senly/src/api/constant/index.ts`
- OpenAPI: each endpoint declares its responses through `openapi({...})` with `errorSchema`, `rateLimitResponse`, `internalErrorResponse` and `serviceUnavailableResponse`. — `packages/senly/src/api/utils/openapi-responses.ts`

## Conflicts

- Error format: RFC 9457 defines `application/problem+json` with `type` (a URI), `title`, `detail`, `instance`, and Zalando #176 says MUST support it. Stripe's errors page and this repo use `{ error: { type, code, message, param } }` with `type` as a short class name. RFC 9457 §4 itself says problem details are "not to replace existing domain-specific formats".
- Key reused with a different body: DRAFT -08 §2.7 says 422. Stripe's errors page lists an `idempotency_error` type and describes 409 as a conflict "perhaps due to using the same idempotent key". The repo returns 400 `IDEMPOTENCY_KEY_REUSE`.
- Failed first attempt: Stripe v1 stores the first result, including a 500, and replays it for the same key. The repo returns 409 `IDEMPOTENCY_REQUEST_FAILED` and requires a new key. DRAFT -08 only says the retry gets a response "consistent with the request being completed".
- Expired key: Stripe treats a key reused after pruning (24 hours or more) as a new request. The repo returns 409 `IDEMPOTENCY_RECORD_EXPIRED` while the expired row still exists. DRAFT -08 §2.3 lets the server choose and asks it to publish the policy.
- Key syntax (resolved): DRAFT -08 §2.1 makes `Idempotency-Key` a Structured Field String, sent quoted (`"8e03978e-…"`). Stripe sends a bare token (`KG5LxwFBepaKHyUD`). The repo accepts both and treats them as one key (see Project decisions, "Idempotency key syntax"). It does not parse other Structured Field syntax (escapes, parameters).
- Rate-limit headers: Zalando #153 defines `X-RateLimit-Reset` as seconds until reset; the repo sends epoch seconds. DRAFT ratelimit-headers-11 replaces the trio with `RateLimit` and `RateLimit-Policy`, using delay seconds.
- `X-` headers: RFC 6648 §3 says new names SHOULD NOT start with `X-`. The repo sends `X-Request-Id`, `X-Senly-Version` and `X-RateLimit-*`, and Zalando #233 itself requires `X-Flow-ID`.
- PUT: RFC 9110 §9.3.4 and Zalando #148 describe PUT as replacing the whole resource. The repo uses PUT for partial updates and PATCH on three resources.
- Validation status: RFC 9110 §15.5.21 and the RFC 9457 validation example use 422 for content that parses but is invalid. Stripe's errors page and the repo use 400.
- Dates: Zalando #169 requires RFC 3339 strings and discourages numeric timestamps. Stripe's pagination example and the repo use epoch seconds.
- Money: Zalando #173 requires a money object with a decimal `amount`. The repo uses an integer amount in minor units next to `currency`.
- Path casing: Zalando #129 requires kebab-case path segments. The repo uses snake_case, with two kebab-case outliers.
- Cursors: Zalando #160 says cursors are opaque and never built by clients, and #161 / #248 ask for pagination links and a page object. Stripe and the repo use object ids as cursors with `has_more` and no links.
- Created resources: RFC 9110 §15.3.2 says a 201 without `Location` identifies the target URI as the created resource, and Zalando #180 says SHOULD use `Location`. Stripe and the repo return the created object in the body without `Location`.
- Deprecated versions: RFC 9745, RFC 8594 and Zalando #189 send `Deprecation` and `Sunset` headers while still serving the old version. The repo refuses a deprecated version with an error.
