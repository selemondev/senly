import * as z from "zod";

import { x402PaymentIdSchema, x402PaymentStatusSchema } from "./contract";
import type {
	ProviderReason,
	X402FacilitatorView,
	X402PaymentDetail,
	X402PaymentKeep,
	X402PaymentList,
	X402PaymentListQuery,
	X402PaymentStatus,
	X402PaymentSummary,
} from "./contract";
import { StudioDomainError, toX402PaymentDomainError } from "./errors";
import { isoFromUnix } from "./read";
import type { DomainContext, DomainPaymentRegistry } from "./read";
import type { DomainWriteCallables } from "./write";

const X402_HEALTH_PROVIDER = "X402";
const SUPPORTED_TIMEOUT_MS = 5_000;

const sdkX402PaymentSchema = z.object({
	id: z.string(),
	payment_intent_id: z.string(),
	customer_id: z.string().nullable(),
	agent_identity_id: z.string().nullable(),
	status: x402PaymentStatusSchema,
	network: z.string(),
	payer: z.object({ display: z.string() }),
	amount: z.number().int(),
	currency: z.string(),
	resource_url: z.string(),
	method: z.string(),
	facilitator_transaction: z.string().nullable(),
	delivered_at: z.number().nullable(),
	kept_at: z.number().nullable(),
	created_at: z.number(),
});
type SdkX402Payment = z.infer<typeof sdkX402PaymentSchema>;

const sdkX402PaymentListSchema = z.object({
	data: z.array(sdkX402PaymentSchema),
	has_more: z.boolean(),
});

type SdkX402PaymentListQuery = {
	limit: number;
	starting_after?: string;
	ending_before?: string;
	status?: X402PaymentStatus;
};

const x402Payments = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["x402Payments"]> => {
	if (api.x402Payments === undefined) {
		throw new StudioDomainError(
			"domain_unavailable",
			"This app's @senly/core is too old to list x402 payments. Upgrade @senly/core.",
		);
	}
	return api.x402Payments;
};

const networkMetaOf = (
	registry: DomainPaymentRegistry | undefined,
	network: string,
): { name: string; explorerTxTemplate: string | null } | null => {
	for (const provider of registry?.ids?.() ?? []) {
		const meta = registry?.networkMeta?.(provider, network) ?? null;
		if (meta !== null) return meta;
	}
	return null;
};

const networkNameOf = (
	registry: DomainPaymentRegistry | undefined,
	network: string,
): string | null => {
	for (const provider of registry?.activation?.providers ?? []) {
		const found = provider.networks.find(
			(item) => item.slug === network || item.id === network,
		);
		if (found !== undefined) return found.name;
	}
	return null;
};

export const toX402PaymentSummary = (
	payment: SdkX402Payment,
	registry: DomainPaymentRegistry | undefined,
): X402PaymentSummary => {
	const meta = networkMetaOf(registry, payment.network);
	const transaction = payment.facilitator_transaction;
	return {
		id: payment.id,
		paymentIntentId: payment.payment_intent_id,
		status: payment.status,
		network: payment.network,
		networkName:
			meta?.name ?? networkNameOf(registry, payment.network) ?? payment.network,
		resourceUrl: payment.resource_url,
		method: payment.method,
		payer: payment.payer.display,
		amount: payment.amount,
		currency: payment.currency,
		transaction,
		transactionUrl:
			transaction !== null && meta?.explorerTxTemplate
				? meta.explorerTxTemplate.replace(
						"{tx}",
						encodeURIComponent(transaction),
					)
				: null,
		agentIdentityId: payment.agent_identity_id,
		customerId: payment.customer_id,
		deliveredAt:
			payment.delivered_at === null ? null : isoFromUnix(payment.delivered_at),
		keptAt: payment.kept_at === null ? null : isoFromUnix(payment.kept_at),
		createdAt: isoFromUnix(payment.created_at),
	};
};

const unexpected = (): StudioDomainError =>
	new StudioDomainError(
		"domain_unavailable",
		"the instance answered an x402 payment read with an unexpected shape.",
	);

export const readX402Payments = async (
	api: DomainWriteCallables,
	registry: DomainPaymentRegistry | undefined,
	query: X402PaymentListQuery,
): Promise<X402PaymentList> => {
	const sdkQuery: SdkX402PaymentListQuery = { limit: query.limit };
	if (query.startingAfter !== undefined) {
		sdkQuery.starting_after = query.startingAfter;
	}
	if (query.endingBefore !== undefined) {
		sdkQuery.ending_before = query.endingBefore;
	}
	if (query.status !== undefined) sdkQuery.status = query.status;
	let raw: unknown;
	try {
		raw = await x402Payments(api).list({ query: sdkQuery });
	} catch (error) {
		throw toX402PaymentDomainError(error);
	}
	const answer = sdkX402PaymentListSchema.safeParse(raw);
	if (!answer.success) throw unexpected();
	return {
		data: answer.data.data.map((payment) =>
			toX402PaymentSummary(payment, registry),
		),
		hasMore: answer.data.has_more,
	};
};

const x402PaymentIdOrThrow = (paymentId: string): void => {
	if (!x402PaymentIdSchema.safeParse(paymentId).success) {
		throw new StudioDomainError(
			"unknown_x402_payment",
			`"${paymentId}" is not an x402 payment id.`,
		);
	}
};

export const readX402Payment = async (
	api: DomainWriteCallables,
	registry: DomainPaymentRegistry | undefined,
	paymentId: string,
): Promise<X402PaymentDetail> => {
	x402PaymentIdOrThrow(paymentId);
	let raw: unknown;
	try {
		raw = await x402Payments(api).retrieve({ params: { id: paymentId } });
	} catch (error) {
		throw toX402PaymentDomainError(error);
	}
	const answer = sdkX402PaymentSchema.safeParse(raw);
	if (!answer.success) throw unexpected();
	return { payment: toX402PaymentSummary(answer.data, registry) };
};

export const keepX402Payment = async (
	api: DomainWriteCallables,
	registry: DomainPaymentRegistry | undefined,
	paymentId: string,
	input: X402PaymentKeep,
): Promise<X402PaymentDetail> => {
	x402PaymentIdOrThrow(paymentId);
	let raw: unknown;
	try {
		raw = await x402Payments(api).keep({
			params: { id: paymentId },
			body: { actor: input.actor, note: input.note },
			headers: { "idempotency-key": input.idempotencyKey },
		});
	} catch (error) {
		throw toX402PaymentDomainError(error);
	}
	const answer = sdkX402PaymentSchema.safeParse(raw);
	if (!answer.success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a keep with something that is not an x402 payment.",
		);
	}
	return { payment: toX402PaymentSummary(answer.data, registry) };
};

export const readX402Facilitator = async (
	ctx: Pick<DomainContext, "paymentRegistry" | "x402Facilitator"> & {
		internalAdapter: Pick<
			DomainContext["internalAdapter"],
			"listProviderNetworkHealth"
		>;
	},
): Promise<X402FacilitatorView> => {
	const report = ctx.paymentRegistry?.activation?.x402 ?? {
		state: "unset" as const,
		origin: null,
		reasons: [],
	};
	const health =
		(await ctx.internalAdapter.listProviderNetworkHealth?.()) ?? [];
	const networks = health
		.filter((row) => row.provider === X402_HEALTH_PROVIDER)
		.map((row) => ({
			network: row.network,
			status: row.status,
			code: row.code,
			checkedAt: row.checked_at.toISOString(),
		}));
	const facilitator = ctx.x402Facilitator ?? null;
	const supported =
		report.state === "configured" && facilitator !== null
			? await facilitator
					.supported(AbortSignal.timeout(SUPPORTED_TIMEOUT_MS))
					.catch(() => ({ ok: false }) as const)
			: null;
	return {
		state: report.state,
		origin: report.origin,
		// SAFETY: the registry's x402 reasons are VariableIssue values, a subset of the provider report reason schema.
		reasons: report.reasons as ProviderReason[],
		answering: supported === null ? null : supported.ok,
		kinds:
			supported?.ok === true
				? supported.value.map((kind) => ({
						x402Version: kind.x402Version,
						scheme: kind.scheme,
						network: kind.network,
					}))
				: [],
		networks,
	};
};
