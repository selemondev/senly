import * as z from "zod";

import { withSupersededChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { stripPrefix } from "@/core/db/utils";
import type { Metadata } from "@/core/utils/metadata";

const SUPERSEDED_KEY = "_senly_superseded_payment_intent_ids";

const supersededIdsSchema = z
	.looseObject({ [SUPERSEDED_KEY]: z.array(z.string()).catch([]) })
	.catch({ [SUPERSEDED_KEY]: [] });

const supersededIds = (metadata: Metadata | null | undefined): string[] =>
	supersededIdsSchema.parse(metadata ?? {})[SUPERSEDED_KEY];

export const withSupersededPaymentIntent = (
	metadata: Metadata,
	paymentIntentId: string,
): Metadata => {
	const ids = supersededIds(metadata);
	const id = stripPrefix(paymentIntentId);
	return {
		...withSupersededChargeSnapshot(metadata, id),
		[SUPERSEDED_KEY]: ids.includes(id) ? ids : [...ids, id],
	};
};

export const supersededCheckoutPaymentIntent = (
	metadata: Metadata | null | undefined,
	paymentIntentId: string,
): boolean => supersededIds(metadata).includes(stripPrefix(paymentIntentId));
