import { PaymentInstanceModeChangedError } from "@senly/errors";

import { queueAfterTransactionHook } from "@/core/context";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import type { PaymentInstanceStateRecord } from "@/core/types/context";

type InstanceMode = PaymentInstanceStateRecord["mode"];

export interface PaymentInstanceModeHelpers {
	guardPaymentInstanceMode(
		paymentIntentId: string | null | undefined,
	): Promise<void>;
}

export const createPaymentInstanceModeHelpers = (
	ctx: BaseHelpers,
): PaymentInstanceModeHelpers => {
	const { findOne, internalAdapter, options } = ctx;
	let committedMode: InstanceMode | null = null;

	return {
		guardPaymentInstanceMode: async (paymentIntentId) => {
			const running = options.runningPaymentMode?.() ?? "none";
			if (running === "none" || committedMode === running) return;
			if (paymentIntentId != null) {
				const intent = await findOne("payment_intents", [
					{ field: "id", value: paymentIntentId },
				]);
				if ((intent?.test_clock_id ?? null) !== null) return;
			}
			if (committedMode !== null) {
				throw new PaymentInstanceModeChangedError({
					stored: committedMode,
					running,
				});
			}
			const { mode: stored } =
				await internalAdapter.stampPaymentInstanceMode(running);
			if (stored !== running) {
				committedMode = stored;
				throw new PaymentInstanceModeChangedError({ stored, running });
			}
			await queueAfterTransactionHook(async () => {
				committedMode = stored;
			});
		},
	};
};
