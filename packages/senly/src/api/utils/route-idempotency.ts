import {
	IdempotencyKeyRequiredError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";

import type { IdempotencySettleContext } from "@/core/idempotency";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	idempotencyRequestHashes,
	readIdempotencyKey,
	renewIdempotencyLock,
	settleIdempotencyFailure,
} from "@/core/idempotency";

type RouteIdempotencyContext = {
	context: IdempotencySettleContext & { requestId?: string | undefined };
	getHeader: (name: string) => string | null | undefined;
	request?: Request;
};

// STRUCTURAL: routes store and replay their own response JSON, and any thrown value can fail a request.
export type RouteIdempotencyReplay<TResponse> = {
	body: TResponse;
	status: number | null;
};

export type RouteIdempotency<TResponse> = {
	hasKey: boolean;
	replay: RouteIdempotencyReplay<TResponse> | null;
	complete: (responseBody: TResponse, responseStatus: number) => Promise<void>;
	renew: () => Promise<void>;
	fail: (error: unknown) => Promise<unknown>;
};

const unclaimed = {
	hasKey: false,
	replay: null,
	complete: async () => {},
	renew: async () => {},
	fail: async (error: unknown) => error,
};

const readOptionalKey = (
	ctx: RouteIdempotencyContext,
	scope: string,
): string | null => {
	const header =
		ctx.getHeader("idempotency-key") ??
		ctx.request?.headers.get("idempotency-key");
	if (header == null) return null;
	const key = readIdempotencyKey(ctx);
	if (!key) throw new IdempotencyKeyRequiredError(scope);
	return key;
};

export const replayedBody = <TResponse>(response: unknown): TResponse =>
	// SAFETY: every route that claims a key completes it with the TResponse it returned.
	response as TResponse;

export const findOptionalIdempotencyReplay = async <TResponse>(
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotencyReplay<TResponse> | null> => {
	const key = readOptionalKey(ctx, params.scope);
	if (key == null) return null;

	const replay = await findIdempotencyReplay(ctx.context, {
		scope: params.scope,
		key,
		...idempotencyRequestHashes(params.request),
	});
	if (!replay) return null;
	return {
		// SAFETY: every route that claims a key completes it with the TResponse it returned.
		body: replay.response as TResponse,
		status: replay.responseStatus,
	};
};

export const claimOptionalIdempotencyKey = async <TResponse>(
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotency<TResponse>> => {
	const key = readOptionalKey(ctx, params.scope);
	if (key == null) return unclaimed;

	const claim = await claimIdempotencyRecord(ctx.context, {
		scope: params.scope,
		key,
		...idempotencyRequestHashes(params.request),
	});
	if (claim.kind === "replay") {
		return {
			...unclaimed,
			hasKey: true,
			replay: {
				// SAFETY: every route that claims a key completes it with the TResponse it returned.
				body: claim.response as TResponse,
				status: claim.responseStatus,
			},
		};
	}

	const { recordId } = claim;
	let { lockToken } = claim;
	return {
		hasKey: true,
		replay: null,
		complete: async (responseBody, responseStatus) => {
			await completeIdempotencyRecord(ctx.context, {
				recordId,
				lockToken,
				responseBody,
				responseStatus,
			});
		},
		renew: async () => {
			lockToken = await renewIdempotencyLock(ctx.context, {
				recordId,
				lockToken,
			});
		},
		fail: async (error) => {
			try {
				return await settleIdempotencyFailure(ctx.context, {
					recordId,
					lockToken,
					error,
					requestId: ctx.context.requestId,
				});
			} catch (failure) {
				if (!(failure instanceof IdempotencyOwnershipLostError)) throw failure;
				return error;
			}
		},
	};
};
