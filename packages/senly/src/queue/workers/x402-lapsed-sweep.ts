import { now } from "@/core/context/clock";
import type { PaymentAttemptRecord } from "@/core/types/context";

import {
	type NeutralJobDependencies,
	voidLapsedX402Payment,
} from "./neutral-payment-jobs";
import { sweepDueRows } from "./shared";

export const sweepLapsedX402Payments = async (
	deps: NeutralJobDependencies,
	limit: number,
) => {
	const asOf = now();
	const router = deps.context.paymentRegistry.router();
	const unreadable = new Set<string>();
	const outcomes = {
		voided: 0,
		kept: 0,
		used_unreceipted: 0,
		unavailable: 0,
		skipped: 0,
	};
	const { due } = await sweepDueRows<{
		id: string;
		attempt: PaymentAttemptRecord;
	}>(
		deps.context,
		"x402_lapsed",
		limit,
		async (page) =>
			(await deps.internalAdapter.findLapsedX402Payments(asOf, page)).map(
				({ payment, attempt }) => ({ id: payment.id, attempt }),
			),
		async ({ attempt }) => {
			if (unreadable.has(attempt.network)) {
				outcomes.skipped += 1;
				return;
			}
			const owner = router.byNetwork(attempt.network);
			const outcome =
				owner === null
					? "unavailable"
					: await voidLapsedX402Payment(deps, owner.adapter, attempt);
			if (outcome === "unavailable") unreadable.add(attempt.network);
			outcomes[outcome] += 1;
		},
	);
	return { due, ...outcomes };
};
