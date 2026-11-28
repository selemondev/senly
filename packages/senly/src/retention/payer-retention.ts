import type { RetentionPurgeStep } from "./index";

const DAY_MS = 24 * 60 * 60 * 1000;

export const payerAddressesStep: RetentionPurgeStep = {
	name: "payer_addresses",
	label: "payer addresses",
	purgeBatch: (ctx, params) => {
		if (params.retention.payerAddressDays === false) {
			return Promise.resolve(0);
		}
		return ctx.internalAdapter.purgeExpiredPayerAddresses(
			new Date(
				params.now.getTime() - params.retention.payerAddressDays * DAY_MS,
			),
			params.limit,
			params.now,
		);
	},
};
