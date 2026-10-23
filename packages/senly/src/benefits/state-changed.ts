import { ApiError } from "@senly/errors";
import { EventsEnum } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { getCurrentDBAdapterAsyncLocalStorage } from "@/core/context/transaction";
import type { InternalAdapter } from "@/core/types/context";

export interface CustomerStateChangedContext {
	internalAdapter: InternalAdapter;
	version: string;
	requestId?: string;
}

const inTransaction = async (): Promise<boolean> => {
	const als = await getCurrentDBAdapterAsyncLocalStorage().catch(() => null);
	return als?.getStore()?.inTransaction === true;
};

const bumpStateVersion = async (
	internalAdapter: InternalAdapter,
	customerId: string,
): Promise<number | null> => {
	try {
		return await internalAdapter.bumpCustomerStateVersion(customerId);
	} catch (error) {
		if (error instanceof ApiError && error.errorCode === "CUSTOMER_NOT_FOUND") {
			return null;
		}
		throw error;
	}
};

// The version bump and the event must commit or roll back with the change they describe.
// A deleted customer has no state to signal; failing here would undo the change itself (e.g. a revoke).
export const emitCustomerStateChanged = async (
	ctx: CustomerStateChangedContext,
	customerId: string,
): Promise<number | null> => {
	if (!(await inTransaction())) {
		throw new Error(
			"emitCustomerStateChanged must run inside runWithTransaction, together with the change it reports.",
		);
	}

	const version = await bumpStateVersion(ctx.internalAdapter, customerId);
	if (version === null) return null;
	await ctx.internalAdapter.createEvent({
		type: EventsEnum.CUSTOMER_STATE_CHANGED,
		data: { customer_id: customerId, version },
		object_type: "customer",
		object_id: customerId,
		api_version: ctx.version,
		request_id: ctx.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.CUSTOMER_STATE_CHANGED,
			customerId,
		),
	});
	return version;
};
