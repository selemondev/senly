import { now } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";

import {
	type NeutralJobDependencies,
	voidLapsedX402Payment,
} from "./neutral-payment-jobs";

export const sweepLapsedX402Payments = async (
	deps: NeutralJobDependencies,
	limit: number,
) => {
	const asOf = now();
	const router = deps.context.paymentRegistry.router();
	const outcomes = { voided: 0, kept: 0, unavailable: 0 };
	let after: string | undefined;
	for (;;) {
		const page = await deps.internalAdapter.findLapsedX402Payments(asOf, {
			limit,
			after,
		});
		for (const { attempt } of page) {
			const owner = router.byNetwork(attempt.network);
			const outcome =
				owner === null
					? "unavailable"
					: await voidLapsedX402Payment(deps, owner.adapter, attempt);
			outcomes[outcome] += 1;
		}
		const last = page.at(-1);
		if (last === undefined || page.length < limit) break;
		after = stripPrefix(last.payment.id);
	}
	return outcomes;
};
