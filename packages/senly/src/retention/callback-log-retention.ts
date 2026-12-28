import type { RetentionPurgeStep } from "./index";

const DAY_MS = 24 * 60 * 60 * 1000;

export const providerCallbacksStep: RetentionPurgeStep = {
	name: "provider_callbacks",
	label: "Provider callback rows",
	purgeBatch: (ctx, params) =>
		ctx.internalAdapter.deleteProviderCallbacksBefore(
			new Date(
				params.now.getTime() - params.retention.callbackLogDays * DAY_MS,
			),
			params.limit,
		),
};
