import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import type { Metadata } from "@/core/utils/metadata";

const CHARGE_SNAPSHOT_KEY = "_senly_charge";
const SUPERSEDED_CHARGES_KEY = "_senly_superseded_charges";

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

const supersededChargesSchema = z
	.looseObject({
		[SUPERSEDED_CHARGES_KEY]: z.array(chargeSnapshotSchema).catch([]),
	})
	.catch({ [SUPERSEDED_CHARGES_KEY]: [] });

const sameIntent = (
	snapshot: CheckoutChargeSnapshot,
	paymentIntentId: string,
) => stripPrefix(snapshot.payment_intent_id) === stripPrefix(paymentIntentId);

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

export const withSupersededChargeSnapshot = (
	metadata: Metadata,
	paymentIntentId: string,
): Metadata => {
	const parsed = metadataWithChargeSnapshotSchema.safeParse(metadata);
	if (!parsed.success) return metadata;
	const snapshot = parsed.data[CHARGE_SNAPSHOT_KEY];
	const kept = supersededChargesSchema.parse(metadata)[SUPERSEDED_CHARGES_KEY];
	if (
		!sameIntent(snapshot, paymentIntentId) ||
		kept.some((entry) => sameIntent(entry, paymentIntentId))
	) {
		return metadata;
	}
	return { ...metadata, [SUPERSEDED_CHARGES_KEY]: [...kept, snapshot] };
};

/** The charge snapshot for this payment intent, or null when the session holds none for it. */
export const readCheckoutChargeSnapshot = (
	metadata: Metadata,
	paymentIntentId: string,
): CheckoutChargeSnapshot | null => {
	const parsed = metadataWithChargeSnapshotSchema.safeParse(metadata);
	if (
		parsed.success &&
		sameIntent(parsed.data[CHARGE_SNAPSHOT_KEY], paymentIntentId)
	) {
		return parsed.data[CHARGE_SNAPSHOT_KEY];
	}
	return (
		supersededChargesSchema
			.parse(metadata)
			[SUPERSEDED_CHARGES_KEY].find((entry) =>
				sameIntent(entry, paymentIntentId),
			) ?? null
	);
};
