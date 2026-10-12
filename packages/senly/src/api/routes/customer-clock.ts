import type { Clock } from "@/core/context/clock";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { InternalAdapter } from "@/core/types/context";

// Agent records and license keys have no test_clock_id column, so their clock comes from the customer.
export const resolveCustomerClock = async (
	internalAdapter: InternalAdapter,
	customerId: string,
): Promise<Clock> => {
	const customer = await internalAdapter.findCustomerById(customerId);
	return resolveRowClock(internalAdapter, customer?.test_clock_id ?? null);
};
