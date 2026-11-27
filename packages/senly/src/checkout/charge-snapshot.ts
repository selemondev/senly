import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import type { Metadata } from "@/core/utils/metadata";

const CHARGE_SNAPSHOT_KEY = "_senly_charge";

const chargeSnapshotSchema = z.object({
	payment_intent_id: z.string(),
	net_amount: z.number().int().nonnegative(),
	tax_amount: z.number().int().nonnegative(),
	discount_amount: z.number().int().nonnegative().optional(),
	discounts: z
		.array(
			z.object({
				discount_id: z.string(),
				discount_code_id: z.string().nullable(),
				amount: z.number().int().positive(),
			}),
		)
		.optional(),
});

const metadataWithChargeSnapshotSchema = z.object({
	[CHARGE_SNAPSHOT_KEY]: chargeSnapshotSchema,
});

export type CheckoutChargeSnapshot = z.infer<typeof chargeSnapshotSchema>;

/** Session metadata that records the net and tax a payment intent charged. */
export const withCheckoutChargeSnapshot = (
	metadata: Metadata,
	snapshot: CheckoutChargeSnapshot,
): Metadata => ({ ...metadata, [CHARGE_SNAPSHOT_KEY]: snapshot });

export const withoutCheckoutChargeSnapshot = (metadata: Metadata): Metadata => {
	const next = { ...metadata };
	delete next[CHARGE_SNAPSHOT_KEY];
	return next;
};

/** The charge snapshot for this payment intent, or null when the session holds none for it. */
export const readCheckoutChargeSnapshot = (
	metadata: Metadata,
	paymentIntentId: string,
): CheckoutChargeSnapshot | null => {
	const parsed = metadataWithChargeSnapshotSchema.safeParse(metadata);
	if (!parsed.success) return null;
	const snapshot = parsed.data[CHARGE_SNAPSHOT_KEY];
	return stripPrefix(snapshot.payment_intent_id) ===
		stripPrefix(paymentIntentId)
		? snapshot
		: null;
};
