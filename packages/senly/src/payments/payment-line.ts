import { type Money, PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { readNetworkDirectory } from "@/core/providers/load";
import type { NetworkDirectory } from "@/core/providers/types";
import type { InvoiceResponse, PaymentLineDisplay } from "@/core/schemas";
import { PUBLISHED_PROVIDER } from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

export interface PaymentLine {
	text: string;
	amount: Money;
	paidAt: number | null;
	recipient: string | null;
}

export interface NetworkMeta {
	name: string;
	explorerTxTemplate: string | null;
}

export type NetworkMetaLookup = (
	provider: string,
	network: string,
) => NetworkMeta | null;

export interface PaymentLineOptions {
	networkDirectory?: NetworkDirectory;
	networkMeta?: NetworkMetaLookup;
}

const DEFAULT_NETWORK_DIRECTORY = readNetworkDirectory();

const receiptMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().optional().catch(undefined),
		receipt: z.string().optional().catch(undefined),
		transaction: z.string().optional().catch(undefined),
	})
	.catch({});

const sendTransferActionSchema = z.object({
	type: z.literal("send_transfer"),
	recipient: z.string().min(1),
});

const trimNonEmpty = (value: string | null | undefined): string | null => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : null;
};

export const paymentLineOptionsFor = (
	registry?: { networkMeta?: NetworkMetaLookup } | null,
): PaymentLineOptions | undefined => {
	const lookup = registry?.networkMeta;
	if (!lookup) return undefined;
	return {
		networkMeta: (provider, network) =>
			lookup.call(registry, provider, network),
	};
};

const UNRESOLVED_NETWORK = "Payment network";

const SETTLED_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
	"SUCCEEDED",
	"SUCCEEDED_LATE",
]);

const formatExplorerUrl = (
	template: string | null | undefined,
	txId: string | null | undefined,
): string | null => {
	if (!template || !template.includes("{tx}") || !txId) return null;
	let url: URL;
	try {
		url = new URL(template.replaceAll("{tx}", encodeURIComponent(txId)));
	} catch {
		return null;
	}
	return url.protocol === "https:" ? url.href : null;
};

const resolveNetworkMeta = (
	provider: string,
	network: string | null,
	options?: PaymentLineOptions,
): NetworkMeta => {
	if (network && options?.networkMeta) {
		const resolved = options.networkMeta(provider, network);
		if (resolved) return resolved;
	}
	const directory = options?.networkDirectory ?? DEFAULT_NETWORK_DIRECTORY;
	const candidates =
		network === null || network === ""
			? directory.filter((entry) => entry.provider === provider)
			: directory.filter((entry) => entry.id === network);
	if (candidates.length === 1 && candidates[0]) {
		return {
			name: candidates[0].name,
			explorerTxTemplate: candidates[0].explorerTxTemplate ?? null,
		};
	}
	return { name: UNRESOLVED_NETWORK, explorerTxTemplate: null };
};

export const paymentLineForReceipt = (
	receipt: {
		provider?: string | null;
		network?: string | null;
		provider_transaction_id?: string | null;
		raw_payload?: unknown;
	},
	options?: PaymentLineOptions,
): PaymentLineDisplay => {
	const meta = resolveNetworkMeta(
		receipt.provider || PUBLISHED_PROVIDER,
		receipt.network || null,
		options,
	);
	const reference = trimNonEmpty(receipt.provider_transaction_id);
	const rawTx = trimNonEmpty(
		receiptMetadataSchema.parse(receipt.raw_payload).transaction,
	);
	return {
		text: reference ? `${meta.name} ${reference}` : meta.name,
		explorer_url: formatExplorerUrl(
			meta.explorerTxTemplate,
			rawTx ?? reference,
		),
	};
};

export const paymentLineForAttempt = (
	attempt: Pick<
		PaymentAttemptRecord,
		"status" | "provider" | "network" | "raw"
	> &
		Partial<Pick<PaymentAttemptRecord, "provider_reference" | "flow">>,
	options?: PaymentLineOptions,
): PaymentLineDisplay | null => {
	if (!SETTLED_ATTEMPT_STATUSES.has(attempt.status)) return null;
	const meta = resolveNetworkMeta(
		attempt.provider || PUBLISHED_PROVIDER,
		attempt.network || null,
		options,
	);
	const parsed = receiptMetadataSchema.parse(attempt.raw);
	const rawReceipt =
		trimNonEmpty(parsed.provider_receipt_number) ??
		trimNonEmpty(parsed.receipt);
	const rawTx = trimNonEmpty(parsed.transaction);
	const unsolicitedReference =
		attempt.flow === "UNSOLICITED"
			? trimNonEmpty(attempt.provider_reference)
			: null;
	const reference = rawReceipt ?? rawTx ?? unsolicitedReference;
	const txId = rawTx ?? reference;
	return {
		text: reference ? `${meta.name} ${reference}` : meta.name,
		explorer_url: formatExplorerUrl(meta.explorerTxTemplate, txId),
	};
};

export const paymentLines = async (
	context: {
		internalAdapter: Pick<
			InternalAdapter,
			"findPaymentIntentsByInvoice" | "findLatestPaymentAttempts"
		>;
		networkDirectory?: NetworkDirectory;
	},
	invoice: Pick<InvoiceResponse, "id">,
): Promise<PaymentLine[]> => {
	const settled = (
		await context.internalAdapter.findPaymentIntentsByInvoice(invoice.id)
	)
		.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
		.sort((a, b) => (a.completed_at ?? 0) - (b.completed_at ?? 0));
	if (settled.length === 0) return [];
	const networkDirectory =
		context.networkDirectory ?? DEFAULT_NETWORK_DIRECTORY;
	const attempts = await context.internalAdapter.findLatestPaymentAttempts(
		settled.map((intent) => intent.id),
	);
	return settled.map((intent) => {
		const attempt = attempts.get(intent.id);
		const line = attempt
			? paymentLineForAttempt(attempt, {
					networkDirectory,
				})
			: null;
		const fallbackMeta = resolveNetworkMeta(
			attempt?.provider ?? PUBLISHED_PROVIDER,
			null,
			{ networkDirectory },
		);
		return {
			text: line?.text ?? fallbackMeta.name,
			amount: { amount: intent.amount, currency: intent.currency },
			paidAt: intent.completed_at,
			recipient: attempt
				? (sendTransferActionSchema.safeParse(attempt.next_action).data
						?.recipient ?? null)
				: null,
		};
	});
};

export const emailPaymentLines = async (
	context: Parameters<typeof paymentLines>[0],
	invoice: Pick<InvoiceResponse, "id">,
): Promise<string[]> =>
	(await paymentLines(context, invoice)).map((line) =>
		line.recipient === null
			? line.text
			: `${line.text}, sent to ${line.recipient}`,
	);
