import { payoutLifecycle } from "@senly/machines/payout/payout.transition.machine";
import * as z from "zod";
export const PAYOUT_STATUS_STALE_AFTER_MS = 30 * 60_000;

export const FAILABLE_PAYOUT_STATUSES = payoutLifecycle.sources({
	type: "PAYOUT_FAILED",
});

const providerMetadataObjectSchema = z.looseObject({});

export const readPayoutMetadataObject = (metadata: unknown) => {
	const parsed = providerMetadataObjectSchema.safeParse(metadata);
	return parsed.success ? parsed.data : {};
};

const reconciliationSchema = z.object({
	reconciliation: z
		.looseObject({
			reason: z.string().optional().catch(undefined),
			pending: z.boolean().optional().catch(undefined),
		})
		.nullish()
		.catch(undefined),
});

export const payoutReconciliation = (payout: { provider_metadata: unknown }) =>
	reconciliationSchema.safeParse(payout.provider_metadata ?? {}).data
		?.reconciliation ?? undefined;

export const isPayoutReconciliationPending = (payout: {
	provider_metadata: unknown;
}) => payoutReconciliation(payout)?.pending === true;
