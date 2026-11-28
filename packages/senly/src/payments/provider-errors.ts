import {
	type PaymentErrorCode,
	type PaymentErrorSource,
	type ProviderErrorContext,
	type ProviderErrors,
	paymentErrorDefinitionFor,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import type { PaymentError, ProviderErrorCode } from "@senly/errors/types";
import { createPaymentLog, type PublicLogger } from "@senly/logger";
import * as z from "zod";

import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";

import type { NetworkMetaLookup } from "./payment-line";
import type { PaymentRoute } from "./payment-method-router";

export type PaymentErrorAdapter = {
	describe: () => { networks: readonly { id: string; name: string }[] };
	errors: ProviderErrors;
};

export type PaymentErrorRegistry = {
	errorWording: (id: string) => PaymentErrorAdapter | undefined;
	networkMeta?: NetworkMetaLookup;
};

export type PaymentErrorOwner = {
	provider: string;
	network?: string | null;
};

const NO_PROVIDER_CODES: ReadonlyMap<string, PaymentErrorCode> = new Map<
	string,
	PaymentErrorCode
>();

const NEUTRAL_ERROR_SOURCE: PaymentErrorSource = {
	networkName: "Payment network",
	errors: {
		codes: {
			collect: NO_PROVIDER_CODES,
			refund: NO_PROVIDER_CODES,
			payout: NO_PROVIDER_CODES,
			balance: NO_PROVIDER_CODES,
		},
		fallback: "unknown_error",
	},
};

type ResolvedErrorSource = {
	source: PaymentErrorSource;
	neutralReason: string | null;
};

const resolvePaymentErrorSource = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
): ResolvedErrorSource => {
	const adapter = registry.errorWording(owner.provider);
	if (adapter === undefined) {
		return {
			source: NEUTRAL_ERROR_SOURCE,
			neutralReason: `Payment provider ${owner.provider} is not in this server's provider catalogue.`,
		};
	}
	const networks = adapter.describe().networks;
	const storedNetwork = owner.network ?? null;
	const network =
		storedNetwork === null
			? networks.length === 1
				? networks[0]
				: undefined
			: networks.find(({ id }) => id === storedNetwork);
	if (network === undefined) {
		return {
			source: NEUTRAL_ERROR_SOURCE,
			neutralReason:
				storedNetwork === null
					? `Payment provider ${owner.provider} serves ${networks.length} networks and the record stores none.`
					: `Payment provider ${owner.provider} does not serve network ${storedNetwork}.`,
		};
	}
	return {
		source: { networkName: network.name, errors: adapter.errors },
		neutralReason: null,
	};
};

/** The wording source for a payment's errors: its provider's errors and its network's display name, or core wording when the provider or network is unknown. */
export const paymentErrorSource = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
): PaymentErrorSource => {
	const { source, neutralReason } = resolvePaymentErrorSource(registry, owner);
	if (neutralReason !== null) {
		createPaymentLog({
			action: "payment_error.neutral_wording",
			provider: { provider: owner.provider },
			details: { network: owner.network ?? null },
		}).warn(
			`${neutralReason} Senly worded the payment error with core wording and no network name.`,
		);
	}
	return source;
};

export const routeErrorSource = (route: PaymentRoute): PaymentErrorSource => ({
	networkName: route.network.name,
	errors: route.adapter.errors,
});

export const paymentErrorForOwner = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
	code: string,
	at: Date,
	providerCode: ProviderErrorCode | null = null,
): PaymentError =>
	paymentErrorFor(code, at, paymentErrorSource(registry, owner), providerCode);

type ServedPaymentError = z.infer<typeof lastErrorSchema>;

const storedPaymentErrorSchema = z.object({
	code: z.string(),
	timestamp: z.string(),
	provider_code: z.string().nullable().optional(),
	details: z.object({ field: z.string() }).optional(),
});

export const servedPaymentError = <Stored>(
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
	lastError: Stored,
): Stored | ServedPaymentError => {
	const stored = storedPaymentErrorSchema.safeParse(lastError);
	if (!stored.success) return lastError;
	const { code, timestamp } = stored.data;
	const { source, neutralReason } = resolvePaymentErrorSource(registry, owner);
	if (
		neutralReason !== null &&
		lastErrorSchema.safeParse(lastError).success &&
		paymentErrorDefinitionFor(code, source).code === code
	) {
		return lastError;
	}
	const resolved = paymentErrorFor(code, new Date(0), source);
	const served: ServedPaymentError = {
		type: resolved.type,
		code: resolved.code,
		message: resolved.message,
		action: resolved.action,
		agent: resolved.agent,
		url: resolved.url,
		...(stored.data.provider_code !== undefined && {
			provider_code: stored.data.provider_code,
		}),
		timestamp,
	};
	if (stored.data.details !== undefined) served.details = stored.data.details;
	return served;
};

export const withServedPaymentError = <
	T extends { provider: string; last_error: unknown },
>(
	registry: PaymentErrorRegistry,
	record: T,
	owner: PaymentErrorOwner = { provider: record.provider },
): T => ({
	...record,
	last_error: servedPaymentError(registry, owner, record.last_error),
});

export type PaymentErrorContext = {
	paymentRegistry: PaymentErrorRegistry;
	logger: Pick<PublicLogger, "warn">;
};

export const providerResultError = (
	context: PaymentErrorContext,
	owner: PaymentErrorOwner,
	operation: ProviderErrorContext,
	providerCode: ProviderErrorCode,
	at: Date,
): PaymentError => {
	const { error, unmapped } = providerPaymentError(
		operation,
		providerCode,
		at,
		paymentErrorSource(context.paymentRegistry, owner),
	);
	if (unmapped) {
		context.logger.warn(
			`Payment provider ${owner.provider} returned result code ${error.provider_code}, which its error map does not list. Senly recorded it as ${error.code}.`,
			{
				provider: { provider: owner.provider },
				error: { code: error.code },
				provider_operation: operation,
				provider_code: error.provider_code,
			},
		);
	}
	return error;
};
