import { hashIdempotencyRequest, stableStringify } from "../idempotency";

// STRUCTURAL: a provider event payload is whatever the provider posted, so the
// fingerprint is defined over any JSON value rather than a named shape.
export const buildProviderEventFingerprint = (payload: unknown): string =>
	hashIdempotencyRequest(payload);

// STRUCTURAL: stable serialization of a provider payload is defined over any
// JSON value — the payload is whatever the provider posted.
export const serializeProviderPayload = (payload: unknown): string =>
	stableStringify(payload);

// STRUCTURAL: the payload hashed here is whatever the provider posted, so the
// hash is defined over any JSON value.
export const hashProviderPayload = (payload: unknown): string =>
	hashIdempotencyRequest(payload);
