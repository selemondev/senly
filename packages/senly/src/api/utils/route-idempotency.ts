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
	replay: RouteIdempotencyReplay<TResponse> | null;
	complete: (responseBody: TResponse, responseStatus: number) => Promise<void>;
	renew: () => Promise<void>;
	// STRUCTURAL: catch-block failure settles any thrown value and returns it for re-throw.
	fail: (error: unknown) => Promise<unknown>;
};

const readRequiredKey = (
	ctx: RouteIdempotencyContext,
	scope: string,
): string => {
	const key = readIdempotencyKey(ctx);
	if (!key) throw new IdempotencyKeyRequiredError(scope);
	return key;
};

// STRUCTURAL: idempotency replay payload is stored as untyped JSON until cast to the route's TResponse.
export const replayedBody = <TResponse>(response: unknown): TResponse => {
	// SAFETY: every route that claims a key completes it with the TResponse it returned.
	return response as TResponse;
};

export const findIdempotencyReplayForRoute = async <TResponse>(
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotencyReplay<TResponse> | null> => {
	const key = readRequiredKey(ctx, params.scope);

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

export const claimRouteIdempotencyKey = async <TResponse>(
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotency<TResponse>> => {
	const key = readRequiredKey(ctx, params.scope);

	const claim = await claimIdempotencyRecord(ctx.context, {
		scope: params.scope,
		key,
		...idempotencyRequestHashes(params.request),
	});
	if (claim.kind === "replay") {
		return {
			replay: {
				// SAFETY: every route that claims a key completes it with the TResponse it returned.
				body: claim.response as TResponse,
				status: claim.responseStatus,
			},
			complete: async () => {},
			renew: async () => {},
			// STRUCTURAL: catch-block failure returns the original thrown value on replay.
			fail: async (error: unknown) => error,
		};
	}

	const { recordId } = claim;
	let { lockToken } = claim;
	return {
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
