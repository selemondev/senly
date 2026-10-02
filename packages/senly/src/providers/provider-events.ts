import { hashIdempotencyRequest, stableStringify } from "../idempotency";

// STRUCTURAL: the payload is whatever the provider posted.
export const buildProviderEventFingerprint = (payload: unknown): string =>
	hashIdempotencyRequest(payload);

// STRUCTURAL: the payload is whatever the provider posted.
export const serializeProviderPayload = (payload: unknown): string =>
	stableStringify(payload);

// STRUCTURAL: the payload is whatever the provider posted.
export const hashProviderPayload = (payload: unknown): string =>
	hashIdempotencyRequest(payload);
