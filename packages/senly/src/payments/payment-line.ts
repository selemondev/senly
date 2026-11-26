import { type Money, PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import type { NetworkDirectory } from "@/core/providers/types";
import type { InvoiceResponse } from "@/core/schemas";
import { PUBLISHED_PROVIDER } from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

export interface PaymentLine {
	text: string;
	amount: Money;
	paidAt: number | null;
}

const receiptMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

const UNRESOLVED_NETWORK = "Payment network";

const networkName = (
	directory: NetworkDirectory,
	provider: string,
	attempt: PaymentAttemptRecord | undefined,
): string => {
	const stored = attempt?.status === "SUCCEEDED" ? attempt.network : null;
	const candidates =
		stored === null
			? directory.filter((network) => network.provider === provider)
			: directory.filter((network) => network.id === stored);
	return candidates.length === 1
		? (candidates[0]?.name ?? UNRESOLVED_NETWORK)
		: UNRESOLVED_NETWORK;
};

export const paymentLines = async (
	context: {
		internalAdapter: Pick<
			InternalAdapter,
			"findPaymentIntentsByInvoice" | "findLatestPaymentAttempts"
		>;
		networkDirectory: NetworkDirectory;
	},
	invoice: Pick<InvoiceResponse, "id">,
): Promise<PaymentLine[]> => {
	const settled = (
		await context.internalAdapter.findPaymentIntentsByInvoice(invoice.id)
	)
		.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
		.sort((a, b) => (a.completed_at ?? 0) - (b.completed_at ?? 0));
	const attempts = await context.internalAdapter.findLatestPaymentAttempts(
		settled.map((intent) => intent.id),
	);
	return settled.map((intent) => {
		const attempt = attempts.get(intent.id);
		const network = networkName(
			context.networkDirectory,
			attempt?.provider ?? PUBLISHED_PROVIDER,
			attempt,
		);
		const receipt = receiptMetadataSchema.parse(
			attempt?.raw,
		).provider_receipt_number;
		return {
			text: receipt ? `${network} ${receipt}` : network,
			amount: { amount: intent.amount, currency: intent.currency },
			paidAt: intent.completed_at,
		};
	});
};
