import {
	IdempotencyKeyRequiredError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";

import type { IdempotencyStoreContext } from "@/core/idempotency";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	failIdempotencyRecord,
	hashIdempotencyRequest,
	readIdempotencyKey,
} from "@/core/idempotency";

type RouteIdempotencyContext = {
	context: IdempotencyStoreContext;
	getHeader: (name: string) => string | null | undefined;
	request?: Request;
};

// STRUCTURAL: routes store and replay their own response JSON, and any thrown value can fail a request.
export type RouteIdempotency = {
	replay: { body: Record<string, unknown>; status: number | null } | null;
	complete: (responseBody: unknown, responseStatus: number) => Promise<void>;
	fail: (error: unknown) => Promise<void>;
};

const unclaimed: RouteIdempotency = {
	replay: null,
	complete: async () => {},
	fail: async () => {},
};

export const claimOptionalIdempotencyKey = async (
	ctx: RouteIdempotencyContext,
	params: { scope: string; request: unknown },
): Promise<RouteIdempotency> => {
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
				// SAFETY: every route that claims a key completes it with the JSON object it returned.
				body: claim.response as Record<string, unknown>,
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
				await failIdempotencyRecord(ctx.context, {
					recordId,
					lockToken,
					errorBody: {
						message: error instanceof Error ? error.message : String(error),
					},
				});
			} catch (failure) {
				if (!(failure instanceof IdempotencyOwnershipLostError)) throw failure;
			}
		},
	};
};
