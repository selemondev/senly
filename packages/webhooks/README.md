<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Webhooks</h1>

<p align="center">
  Runtime-neutral webhook signing, verification, and processing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/webhooks">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/webhooks">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Webhooks is an open-source toolkit for building authenticated,
secure, and idempotent webhook integrations in TypeScript.

It provides the cryptographic primitives, delivery contracts,
verification mechanisms, destination validation, and processing
utilities required to build event-driven systems.

The package supports symmetric HMAC-SHA256 signatures and asymmetric
Ed25519 signatures, with support for multiple signatures, key rotation,
timestamp validation, and endpoint-bound authentication.

Although Webhooks provides the security foundation for Senly's
event delivery infrastructure, it can be used independently
without initializing the billing engine.

## Features

- **Symmetric signing** — Authenticate webhook payloads using
  HMAC-SHA256 and shared signing secrets.
- **Asymmetric signing** — Sign webhook deliveries using Ed25519
  private keys and verify them using trusted public keys.
- **Standard Webhooks compatibility** — Use standardized webhook
  identifiers, timestamps, and signature headers for HMAC signing.
- **Endpoint-bound signatures** — Bind asymmetric signatures
  to a specific webhook endpoint identity.
- **Key rotation** — Support multiple signatures and trusted
  public keys during signing key transitions.
- **Timestamp validation** — Reject expired, excessively future-dated,
  and malformed webhook timestamps.
- **Payload integrity** — Verify signatures against the original
  request body before parsing its contents.
- **Structured verification errors** — Distinguish signature,
  timestamp, header, secret, and payload validation failures.
- **Deduplication** — Coordinate repeated and concurrent deliveries
  through storage-backed processing receipts and leases.
- **Destination validation** — Reject unsafe webhook destinations,
  including private and reserved network addresses.
- **Runtime neutrality** — Build on Web Crypto and standard
  web interfaces rather than framework-specific request APIs.
- **Independent usage** — Integrate webhook primitives into
  applications without depending on Senly Core.

## Architecture

Senly Webhooks separates webhook authentication, destination
validation, and event processing into composable primitives.

```mermaid
graph TD
    A[Application Events] --> B[Webhook Payload]
    B --> C[Signing]

    C --> D[HMAC-SHA256]
    C --> E[Ed25519]

    D --> F[Signed Delivery Headers]
    E --> F

    G[Destination URL] --> H[Destination Validation]

    F --> I[Application Delivery Transport]
    H --> I

    I --> J[Receiving Application]
    J --> K[Timestamp Validation]
    K --> L[Signature Verification]
    L --> M[Verified Event]
    M --> N[Application Schema Validation]
    N --> O[Deduplication]
    O --> P[Event Handler]
```

The package provides the reusable primitives for constructing
webhook systems.

Applications remain responsible for HTTP transport, durable
delivery scheduling, retry policies, event persistence, and
application-specific processing.

Senly Core builds its billing webhook delivery infrastructure
on top of these primitives.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install @senlys/webhooks
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add @senlys/webhooks

# Yarn
yarn add @senlys/webhooks

# Bun
bun add @senlys/webhooks
```

</details>

## Signing Webhooks

### Symmetric Signing

Create a signed webhook payload using a shared signing secret.

```ts
import { signPayload } from "@senlys/webhooks";

const body = JSON.stringify({
	type: "resource.created",
	data: {
		id: "resource_123",
	},
});

const headers = await signPayload(
	"delivery_123",
	body,
	process.env.WEBHOOK_SECRET!,
);
```

The resulting headers contain the webhook identifier,
timestamp, and HMAC-SHA256 signature.

Send the exact signed body together with these headers.
Modifying or reserializing the body after signing can
invalidate the signature.

### Signing Secrets

Symmetric signing secrets use base64 or base64url encoding,
with an optional `whsec_` prefix.

The package provides validation for secrets that decode
to between 24 and 64 bytes.

```ts
import { findWebhookSecretProblem } from "@senlys/webhooks";

const problem = findWebhookSecretProblem(process.env.WEBHOOK_SECRET!);

if (problem) {
	throw new Error(problem);
}
```

Generate signing secrets from a cryptographically secure
source of randomness and store them securely on the server.

Secret validation checks encoding and decoded length.
Applications remain responsible for generating secrets with
sufficient entropy and managing their lifecycle securely.

## Verifying Webhooks

Verify incoming requests using the original request body
and signature headers.

`src/webhook.ts`

```ts
import { verifyWebhookFromRequest } from "@senlys/webhooks";

export async function readEvent(request: Request, secret: string) {
	const result = await verifyWebhookFromRequest(request, {
		secret,
	});

	if (!result.ok) {
		throw result.error;
	}

	return result.event;
}
```

Verification checks the required headers, timestamp,
and signature before parsing the authenticated JSON body.

The original request is cloned during verification,
preserving the caller's ability to access its body.

A successful result contains:

| Property    | Description                                |
| ----------- | ------------------------------------------ |
| `ok`        | Indicates successful verification.         |
| `id`        | Authenticated webhook delivery identifier. |
| `timestamp` | Authenticated Unix timestamp.              |
| `signature` | Received signature header.                 |
| `body`      | Original signed request body.              |
| `event`     | Parsed JSON payload.                       |
| `headers`   | Required webhook signature headers.        |

Signature verification authenticates the payload but does
not validate its application-specific structure.

Validate the parsed event against your own event schema
before executing business logic.

## Signing Algorithms

Senly Webhooks supports two signature schemes.

| Algorithm   | Signature version | Verification material                    |
| ----------- | ----------------- | ---------------------------------------- |
| HMAC-SHA256 | `v1`              | Shared signing secret                    |
| Ed25519     | `v2a`             | Trusted public key and endpoint identity |

### HMAC-SHA256

Symmetric signatures authenticate the webhook identifier,
timestamp, and original payload.

The signed message is constructed as:

```text
deliveryId.timestamp.body
```

Both the sender and receiver require the shared signing secret.

HMAC signing follows the Standard Webhooks signature format.

### Ed25519

Asymmetric signatures allow receivers to authenticate webhook
deliveries without possessing the sender's private signing key.

Senly's `v2a` signature scheme also binds the signature
to a specific endpoint identity.

The authenticated message includes:

```text
endpointId.deliveryId.timestamp.body
```

This message is hashed using SHA-256 before being signed
with Ed25519.

The endpoint-bound signature scheme is specific to Senly
and should not be assumed to be interchangeable with
other Ed25519 webhook signature formats.

### Generate a Signing Key Pair

```ts
import { generateSigningKeyPair } from "@senlys/webhooks";

const { privateKey, publicKey } = await generateSigningKeyPair();
```

Generated keys use the following representations:

| Prefix  | Purpose                          |
| ------- | -------------------------------- |
| `whsk_` | Ed25519 private signing key.     |
| `whpk_` | Ed25519 public verification key. |

Store the private key securely on the sender.
Provision the public key and endpoint identity to trusted
receivers through an authenticated configuration channel.

### Sign with a Private Key

```ts
import { importSigningKey, signAsymmetric } from "@senlys/webhooks";

const key = await importSigningKey(process.env.WEBHOOK_PRIVATE_KEY!);

const body = JSON.stringify({
	type: "resource.created",
});

const timestamp = Math.floor(Date.now() / 1000);

const signature = await signAsymmetric(
	"endpoint_123",
	"delivery_123",
	timestamp,
	body,
	key,
);
```

### Verify with Public Keys

```ts
import { verifyWebhookFromRequest } from "@senlys/webhooks";

export async function readEvent(request: Request) {
	const result = await verifyWebhookFromRequest(request, {
		endpointId: "endpoint_123",
		publicKeys: [process.env.WEBHOOK_PUBLIC_KEY!],
	});

	if (!result.ok) {
		throw result.error;
	}

	return result.event;
}
```

The endpoint identity and public keys must originate from
trusted configuration, not from unverified request headers.

## Webhook Headers

### Standard Headers

| Header              | Responsibility                          |
| ------------------- | --------------------------------------- |
| `webhook-id`        | Unique delivery identifier.             |
| `webhook-timestamp` | Unix timestamp in seconds.              |
| `webhook-signature` | One or more space-separated signatures. |

### Senly Delivery Headers

Senly also provides delivery metadata for its event
delivery infrastructure.

| Header              | Responsibility                                                 |
| ------------------- | -------------------------------------------------------------- |
| `senly-event-type`  | Event classification.                                          |
| `senly-version`     | API version associated with the event.                         |
| `senly-trigger`     | Event trigger classification.                                  |
| `senly-attempt`     | Delivery attempt number.                                       |
| `senly-endpoint-id` | Endpoint identifier for deliveries without asymmetric signing. |

The `webhookDeliveryHeaders` utility constructs standard
signature headers alongside Senly-specific delivery metadata.

Additional delivery metadata headers are not independently
authenticated by the signature.

Applications should derive security-sensitive event information
from the verified payload and trusted configuration.

## Key Rotation

Webhook signing credentials should be replaceable without
requiring coordinated downtime across every receiver.

Senly Webhooks supports multiple signatures in a single
delivery header.

For symmetric signing, `webhookDeliveryHeaders` can sign
the same delivery using multiple shared secrets.

For asymmetric verification, receivers can configure
multiple trusted public keys.

```mermaid
graph TD
    A[Webhook Payload] --> B[Current HMAC Secret]
    A --> C[Previous HMAC Secret]

    B --> D[Signature Header]
    C --> D

    D --> E[Receiving Application]
    E --> F[Trusted Secret Verification]
    F --> G[Verified Event]
```

Applications are responsible for securely provisioning
replacement keys, managing the rotation window, and
removing obsolete verification material.

Symmetric and asymmetric verification modes are explicit.
A receiver configured for asymmetric verification does not
fall back to symmetric verification.

## Timestamp Validation

Signed timestamps establish a freshness boundary for
incoming webhook deliveries.

The default tolerance is 300 seconds.

Verification rejects:

- Missing timestamp headers.
- Malformed or non-canonical timestamps.
- Timestamps older than the configured tolerance.
- Timestamps excessively far in the future.
- Invalid tolerance configuration.

The tolerance can be configured per verification operation.

```ts
const result = await verifyWebhookFromRequest(request, {
	secret: process.env.WEBHOOK_SECRET!,
	tolerance: 120,
});
```

Timestamp validation limits the replay window but does
not prevent repeated processing of a valid delivery
within that window.

Use deduplication alongside signature verification.

## Deduplication and Processing

Webhook deliveries may be repeated due to retries,
network failures, or interrupted acknowledgements.

Senly Webhooks provides `processWebhookOnce` to coordinate
event processing using delivery receipts and temporary
processing leases.

```ts
import {
	processWebhookOnce,
	verifyWebhookFromRequest,
	type WebhookReceiptStore,
} from "@senlys/webhooks";

export async function handleWebhook(
	request: Request,
	store: WebhookReceiptStore,
	secret: string,
	handle: (event: unknown) => Promise<void>,
) {
	const result = await verifyWebhookFromRequest(request, {
		secret,
	});

	if (!result.ok) {
		return new Response("Invalid webhook", {
			status: 400,
		});
	}

	const outcome = await processWebhookOnce(
		result,
		{
			store,
			scope: "billing-events",
			retentionMs: 30 * 86_400_000,
			leaseMs: 60_000,
		},
		handle,
	);

	if (outcome === "busy") {
		return new Response("Delivery is being processed", {
			status: 503,
		});
	}

	return new Response(null, { status: 204 });
}
```

### Processing Outcomes

| Outcome     | Description                                                      |
| ----------- | ---------------------------------------------------------------- |
| `processed` | The event handler completed and receipt recording was attempted. |
| `duplicate` | An existing processing receipt was found.                        |
| `busy`      | Another processing attempt currently holds the delivery lease.   |

A busy delivery should be retried rather than acknowledged
as successfully processed.

### Receipt Storage

The receipt store must provide atomic operations for
lease acquisition and conditional lease release.

| Operation     | Responsibility                                           |
| ------------- | -------------------------------------------------------- |
| `get`         | Retrieve an existing processing receipt.                 |
| `setIfAbsent` | Atomically create a lease or receipt with an expiration. |
| `delIfValue`  | Release a lease only when its ownership token matches.   |

Processing receipts are isolated by the configured scope
and authenticated delivery identifier.

The default receipt retention period is 30 days.
The default processing lease is 60 seconds.

### Delivery Guarantees

Deduplication reduces repeated processing but does not
provide unconditional exactly-once execution.

A process may fail after performing a side effect but before
recording its receipt. A processing lease may also expire
before the handler finishes.

Applications should:

- Make event handlers independently idempotent.
- Configure leases according to expected processing duration.
- Use durable, atomic storage where required.
- Scope receipts to the appropriate application or endpoint.
- Coordinate critical side effects with transactional
  persistence where possible.

See [Idempotency](https://senly.dev/docs/concepts/idempotency)
for additional guidance.

## Destination Validation

Applications accepting user-configured webhook destinations
must validate those destinations before making outbound requests.

Senly Webhooks provides URL and IP address validation
primitives designed to mitigate server-side request
forgery (SSRF) risks.

Destination validation includes:

- HTTPS-only destinations.
- Rejection of embedded URL credentials.
- Localhost and local hostname restrictions.
- Private and reserved IPv4 address restrictions.
- Private and reserved IPv6 address restrictions.
- IPv4-embedded IPv6 address inspection.
- Hostname resolution and validation of every returned address.

### Validate a Destination

```ts
import { lookup } from "node:dns/promises";

import { validateWebhookDestinationUrl } from "@senlys/webhooks";

await validateWebhookDestinationUrl("https://example.com/webhooks", {
	resolveHostname: async (hostname) => {
		const records = await lookup(hostname, {
			all: true,
		});

		return records.map((record) => record.address);
	},
});
```

Hostname-based destinations require a resolver.
Every returned IP address must satisfy the destination rules.

### Destination Utilities

| Export                           | Responsibility                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `findWebhookUrlProblem`          | Inspect URL syntax and static destination restrictions without DNS resolution. |
| `assertAllowedWebhookAddress`    | Validate an individual IPv4 or IPv6 address.                                   |
| `resolveAllowedWebhookAddresses` | Resolve a hostname and validate all returned addresses.                        |
| `validateWebhookDestinationUrl`  | Validate destination URLs and resolved addresses.                              |

### Transport Responsibilities

Destination validation is one part of secure outbound
webhook delivery.

Applications implementing their own delivery transport
must also account for DNS changes between validation and
connection, redirects, network routing, and request limits.

Connect using validated addresses while preserving
appropriate TLS hostname verification, and validate redirect
destinations before following them.

URL validation alone does not guarantee protection against
all SSRF attacks.

## Verification Errors

Webhook verification returns structured errors that allow
applications to distinguish authentication and payload failures.

| Error code            | Description                                       |
| --------------------- | ------------------------------------------------- |
| `MISSING_HEADERS`     | Required signature headers are missing.           |
| `INVALID_TIMESTAMP`   | Timestamp or tolerance configuration is invalid.  |
| `TIMESTAMP_TOO_OLD`   | Timestamp exceeds the allowed age.                |
| `TIMESTAMP_TOO_NEW`   | Timestamp exceeds the permitted future tolerance. |
| `INVALID_SECRET`      | Signing or verification material is invalid.      |
| `SIGNATURE_MISMATCH`  | No acceptable signature could be verified.        |
| `BODY_UNREADABLE`     | The request body could not be read.               |
| `INVALID_JSON`        | The authenticated body is not valid JSON.         |
| `VERIFICATION_FAILED` | Verification could not be completed.              |

Verification failures should not result in the execution
of application event handlers.

Applications can retain structured error information for
diagnostics while returning appropriately limited error
responses to external callers.

## Package API

### Signing

| Export                     | Responsibility                                                 |
| -------------------------- | -------------------------------------------------------------- |
| `sign`                     | Generate an HMAC-SHA256 signature using an explicit timestamp. |
| `signPayload`              | Generate standard symmetric signature headers.                 |
| `webhookDeliveryHeaders`   | Construct signed webhook delivery headers.                     |
| `generateSigningKeyPair`   | Generate an Ed25519 signing key pair.                          |
| `importSigningKey`         | Import an encoded Ed25519 private key.                         |
| `signAsymmetric`           | Generate an endpoint-bound Ed25519 signature.                  |
| `extractKey`               | Decode a symmetric signing secret.                             |
| `findWebhookSecretProblem` | Validate signing secret encoding and length.                   |

### Verification

| Export                     | Responsibility                                                    |
| -------------------------- | ----------------------------------------------------------------- |
| `verify`                   | Verify a symmetric webhook signature.                             |
| `verifyWithOptions`        | Verify a symmetric or asymmetric signature.                       |
| `verifyWebhookFromRequest` | Verify a Fetch API request and parse its authenticated JSON body. |
| `WebhookVerificationError` | Structured webhook verification error.                            |

### Processing

| Export                     | Responsibility                                       |
| -------------------------- | ---------------------------------------------------- |
| `processWebhookOnce`       | Coordinate deduplicated webhook processing.          |
| `WebhookReceiptStore`      | Storage contract for processing receipts and leases. |
| `WebhookProcessingOptions` | Scope, retention, storage, and lease configuration.  |

### Destination Validation

| Export                           | Responsibility                              |
| -------------------------------- | ------------------------------------------- |
| `findWebhookUrlProblem`          | Perform static destination URL inspection.  |
| `assertAllowedWebhookAddress`    | Validate a resolved network address.        |
| `resolveAllowedWebhookAddresses` | Resolve and validate destination addresses. |
| `validateWebhookDestinationUrl`  | Validate webhook destinations.              |
| `HostnameResolver`               | Hostname resolution contract.               |

### Constants

| Export                     | Value or responsibility                  |
| -------------------------- | ---------------------------------------- |
| `STANDARD_HEADERS`         | Standard webhook signature header names. |
| `SENLY_HEADERS`            | Senly delivery metadata header names.    |
| `SECRET_PREFIX`            | `whsec_`                                 |
| `TOLERANCE_SECONDS`        | `300`                                    |
| `WEBHOOK_SECRET_MIN_BYTES` | `24`                                     |
| `WEBHOOK_SECRET_MAX_BYTES` | `64`                                     |

## Design Principles

### Explicit Authentication

Webhook authentication is performed against the original
payload, delivery identity, timestamp, and trusted signing
material.

Authentication is separate from application event validation
and authorization.

### Cryptographic Portability

Signing and verification use Web Crypto through `uncrypto`,
avoiding unnecessary coupling to a particular server
framework or request implementation.

### Composability

Applications can use signing, verification, destination
validation, and processing utilities independently.

The package does not prescribe a particular database,
queue, HTTP server, or application architecture.

### Storage Independence

Deduplication relies on an explicit receipt storage contract
rather than requiring a particular database or caching service.

### Defense in Depth

Signature verification, timestamp validation, deduplication,
and destination validation address different security concerns.

No individual mechanism replaces the others.

## Use Cases

Senly Webhooks can serve as the event communication
foundation for:

- Billing and financial infrastructure.
- Commerce frameworks.
- Payment integrations.
- Authentication platforms.
- SaaS applications.
- Event-driven APIs.
- Developer platforms.
- Internal application integrations.
- Distributed software systems.

Its applicability is not limited to Senly or billing.

## Security

Webhook infrastructure crosses application and network
trust boundaries.

Applications integrating Senly Webhooks should:

- Generate signing secrets from a cryptographically secure
  source of randomness.
- Keep private signing keys and symmetric secrets on the server.
- Verify signatures against the original request body.
- Provision trusted verification keys independently of requests.
- Validate application-specific event schemas after authentication.
- Apply appropriate request body size limits.
- Use timestamp validation alongside persistent deduplication.
- Make critical event handlers independently idempotent.
- Validate outbound webhook destinations and delivery transports.
- Establish appropriate signing credential rotation procedures.
- Avoid exposing sensitive payload contents in logs.

Report security vulnerabilities privately through the
[security policy](../../SECURITY.md).

## Related Packages

| Package               | Description                                                            |
| --------------------- | ---------------------------------------------------------------------- |
| [Core](../senly)      | Billing events, webhook scheduling, delivery, and retry orchestration. |
| [Redis](../redis)     | Redis-backed caching and storage integration.                          |
| [Errors](../errors)   | Structured verification and delivery error contracts.                  |
| [Shared](../shared)   | Shared domain contracts and resource definitions.                      |
| [CLI](../cli)         | Local webhook testing and development tooling.                         |
| [Studio](../studio)   | Inspection of webhook deliveries and billing resources.                |
| [Sandbox](../sandbox) | Local simulation of financial network callbacks.                       |

## Documentation

- [Webhooks](https://senly.dev/docs/webhooks)
- [Idempotency](https://senly.dev/docs/concepts/idempotency)
- [Local Webhook Testing](https://senly.dev/docs/cli/local-webhooks)
- [Studio Webhook Inspection](https://senly.dev/docs/studio/webhooks)
- [Standard Webhooks](https://www.standardwebhooks.com/)

## Contributing

Senly Webhooks is free and open-source software.

Contributions to signing and verification, runtime compatibility,
destination validation, processing semantics, security testing,
and documentation are welcome.

Follow the [contributing guide](../../CONTRIBUTING.md)
to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
