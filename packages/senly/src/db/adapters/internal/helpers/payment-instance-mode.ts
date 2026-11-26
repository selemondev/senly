import {
	PaymentInstanceModeChangedError,
	ReceivingAccountChangedError,
} from "@senly/errors";

import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import { accountsMatch } from "@/core/providers/account-match";

export interface GuardNetworkAccount {
	provider: string;
	network: string;
	pinIfMissing?: boolean;
}

export interface PaymentInstanceModeHelpers {
	guardPaymentInstanceMode(
		paymentIntentId: string | null | undefined,
		networkAccount?: GuardNetworkAccount,
	): Promise<void>;
	checkPaymentInstanceMode(
		resolvePaymentIntentId: () => Promise<string | null | undefined>,
		resolveNetworkAccount?: () => Promise<GuardNetworkAccount | null>,
	): Promise<void>;
	stampTestOnTwinSettle(paymentIntentId: string): Promise<void>;
}

export const createPaymentInstanceModeHelpers = (
	ctx: BaseHelpers,
): PaymentInstanceModeHelpers => {
	const { findOne, internalAdapter, options } = ctx;

	const onTestClock = async (paymentIntentId: string | null | undefined) => {
		if (paymentIntentId == null) return false;
		const intent = await findOne("payment_intents", [
			{ field: "id", value: paymentIntentId },
		]);
		return (intent?.test_clock_id ?? null) !== null;
	};

	const verifyNetworkAccount = async (
		target: GuardNetworkAccount | null | undefined,
	): Promise<void> => {
		if (!target) return;
		const expected =
			options.runningNetworkAccount?.(target.provider, target.network) ?? null;
		if (expected === null) return;
		const stored = target.pinIfMissing
			? await internalAdapter.pinProviderNetworkAccount({
					provider: target.provider,
					network: target.network,
					account: expected,
				})
			: await internalAdapter.findProviderNetworkAccount(
					target.provider,
					target.network,
				);
		if (stored !== null && !accountsMatch(stored.account, expected)) {
			throw new ReceivingAccountChangedError({
				provider: target.provider,
				network: target.network,
			});
		}
	};

	return {
		guardPaymentInstanceMode: async (paymentIntentId, networkAccount) => {
			const running = options.runningPaymentMode?.() ?? "none";
			const expectedAccount = networkAccount
				? (options.runningNetworkAccount?.(
						networkAccount.provider,
						networkAccount.network,
					) ?? null)
				: null;
			if (running === "none" && expectedAccount === null) return;
			if (await onTestClock(paymentIntentId)) return;
			if (running !== "none") {
				const { mode: stored } =
					await internalAdapter.stampPaymentInstanceMode(running);
				if (stored !== running) {
					throw new PaymentInstanceModeChangedError({ stored, running });
				}
			}
			await verifyNetworkAccount(networkAccount);
		},

		checkPaymentInstanceMode: async (
			resolvePaymentIntentId,
			resolveNetworkAccount,
		) => {
			const running = options.runningPaymentMode?.() ?? "none";
			const target = resolveNetworkAccount
				? await resolveNetworkAccount()
				: null;
			const expectedAccount = target
				? (options.runningNetworkAccount?.(target.provider, target.network) ??
					null)
				: null;
			if (running === "none" && expectedAccount === null) return;

			let testClockChecked: boolean | null = null;
			const isOnTestClock = async () => {
				if (testClockChecked === null) {
					testClockChecked = await onTestClock(await resolvePaymentIntentId());
				}
				return testClockChecked;
			};

			if (running !== "none") {
				const state = await internalAdapter.findPaymentInstanceState();
				if (state !== null && state.mode !== running) {
					if (await isOnTestClock()) return;
					throw new PaymentInstanceModeChangedError({
						stored: state.mode,
						running,
					});
				}
			}

			if (target !== null && expectedAccount !== null) {
				const stored = await internalAdapter.findProviderNetworkAccount(
					target.provider,
					target.network,
				);
				if (
					stored !== null &&
					!accountsMatch(stored.account, expectedAccount)
				) {
					if (await isOnTestClock()) return;
					throw new ReceivingAccountChangedError({
						provider: target.provider,
						network: target.network,
					});
				}
			}
		},

		stampTestOnTwinSettle: async (paymentIntentId) => {
			if (!(await onTestClock(paymentIntentId))) return;
			if ((await internalAdapter.findPaymentInstanceState()) === null) {
				await internalAdapter.stampPaymentInstanceMode("test");
			}
		},
	};
};
