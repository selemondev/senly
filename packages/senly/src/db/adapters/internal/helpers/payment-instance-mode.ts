import { PaymentInstanceModeChangedError } from "@senly/errors";

import { queueAfterTransactionHook } from "@/core/context";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import type { PaymentInstanceStateRecord } from "@/core/types/context";

type InstanceMode = PaymentInstanceStateRecord["mode"];

export interface PaymentInstanceModeHelpers {
	guardPaymentInstanceMode(
		paymentIntentId: string | null | undefined,
	): Promise<void>;
	checkPaymentInstanceMode(
		resolvePaymentIntentId: () => Promise<string | null | undefined>,
	): Promise<void>;
	stampTestOnTwinSettle(paymentIntentId: string): Promise<void>;
}

export const createPaymentInstanceModeHelpers = (
	ctx: BaseHelpers,
): PaymentInstanceModeHelpers => {
	const { findOne, internalAdapter, options } = ctx;
	let committedMode: InstanceMode | null = null;

	const onTestClock = async (paymentIntentId: string | null | undefined) => {
		if (paymentIntentId == null) return false;
		const intent = await findOne("payment_intents", [
			{ field: "id", value: paymentIntentId },
		]);
		return (intent?.test_clock_id ?? null) !== null;
	};

	const rememberCommitted = (mode: InstanceMode) =>
		queueAfterTransactionHook(async () => {
			committedMode = mode;
		});

	return {
		guardPaymentInstanceMode: async (paymentIntentId) => {
			const running = options.runningPaymentMode?.() ?? "none";
			if (running === "none" || committedMode === running) return;
			if (await onTestClock(paymentIntentId)) return;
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
			await rememberCommitted(stored);
		},

		checkPaymentInstanceMode: async (resolvePaymentIntentId) => {
			const running = options.runningPaymentMode?.() ?? "none";
			if (running === "none" || committedMode === running) return;
			let stored = committedMode;
			if (stored === null) {
				const state = await internalAdapter.findPaymentInstanceState();
				if (state === null) return;
				if (state.mode === running) {
					await rememberCommitted(state.mode);
					return;
				}
				stored = state.mode;
			}
			if (await onTestClock(await resolvePaymentIntentId())) return;
			committedMode = stored;
			throw new PaymentInstanceModeChangedError({ stored, running });
		},

		stampTestOnTwinSettle: async (paymentIntentId) => {
			if (committedMode !== null) return;
			if (!(await onTestClock(paymentIntentId))) return;
			const state =
				(await internalAdapter.findPaymentInstanceState()) ??
				(await internalAdapter.stampPaymentInstanceMode("test"));
			await rememberCommitted(state.mode);
		},
	};
};
