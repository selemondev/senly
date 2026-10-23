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

// The version bump and the event must commit or roll back with the change they describe.
export const emitCustomerStateChanged = async (
	ctx: CustomerStateChangedContext,
	customerId: string,
): Promise<number> => {
	if (!(await inTransaction())) {
		throw new Error(
			"emitCustomerStateChanged must run inside runWithTransaction, together with the change it reports.",
		);
	}

	const version =
		await ctx.internalAdapter.bumpCustomerStateVersion(customerId);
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
