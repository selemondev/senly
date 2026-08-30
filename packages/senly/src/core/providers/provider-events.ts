import { hashIdempotencyRequest, stableStringify } from "../idempotency";

export const buildProviderEventFingerprint = (payload: unknown): string =>
	hashIdempotencyRequest(payload);

export const serializeProviderPayload = (payload: unknown): string =>
	stableStringify(payload);

export const hashProviderPayload = (payload: unknown): string =>
	hashIdempotencyRequest(payload);
