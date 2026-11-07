import {
	IdempotencyKeyRequiredError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";

import type { IdempotencySettleContext } from "@/core/idempotency";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	hashIdempotencyRequest,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";

type RouteIdempotencyContext = {
	context: IdempotencySettleContext & { requestId?: string | undefined };
	getHeader: (name: string) => string | null | undefined;
	request?: Request;
};

// STRUCTURAL: routes store and replay their own response JSON, and any thrown value can fail a request.
export type RouteIdempotency<TResponse> = {
	replay: { body: TResponse; status: number | null } | null;
	complete: (responseBody: TResponse, responseStatus: number) => Promise<void>;
	fail: (error: unknown) => Promise<unknown>;
};

const unclaimed = {
	replay: null,
	complete: async () => {},
	fail: async (error: unknown) => error,
};

export const claimOptionalIdempotencyKey = async <TResponse>(
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotency<TResponse>> => {
	const header =
		ctx.getHeader("idempotency-key") ??
		ctx.request?.headers.get("idempotency-key");
	if (header == null) return unclaimed;
	const key = readIdempotencyKey(ctx);
	if (!key) throw new IdempotencyKeyRequiredError(params.scope);

	const claim = await claimIdempotencyRecord(ctx.context, {
		scope: params.scope,
		key,
		requestHash: hashIdempotencyRequest(params.request),
	});
	if (claim.kind === "replay") {
		return {
			...unclaimed,
			replay: {
				// SAFETY: every route that claims a key completes it with the TResponse it returned.
				body: claim.response as TResponse,
				status: claim.responseStatus,
			},
		};
	}

	const { recordId, lockToken } = claim;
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
