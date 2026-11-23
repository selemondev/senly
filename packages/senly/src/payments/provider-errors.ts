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
import type * as z from "zod";

import { lastErrorSchema } from "@/core/schemas/versions/2026-08-27/api/payment-intent.schema";

import type { PaymentRoute } from "./payment-method-router";

export type PaymentErrorAdapter = {
	describe: () => { networks: readonly { id: string; name: string }[] };
	errors: ProviderErrors;
};

export type PaymentErrorRegistry = {
	errorWording: (id: string) => PaymentErrorAdapter | undefined;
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

const neutralErrorSource = (
	owner: PaymentErrorOwner,
	reason: string,
): PaymentErrorSource => {
	createPaymentLog({
		action: "payment_error.neutral_wording",
		provider: { provider: owner.provider },
		details: { network: owner.network ?? null },
	}).warn(
		`${reason} Senly worded the payment error with core wording and no network name.`,
	);
	return NEUTRAL_ERROR_SOURCE;
};

/** The wording source for a payment's errors: its provider's errors and its network's display name, or core wording when the provider or network is unknown. */
export const paymentErrorSource = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
): PaymentErrorSource => {
	const adapter = registry.errorWording(owner.provider);
	if (adapter === undefined) {
		return neutralErrorSource(
			owner,
			`Payment provider ${owner.provider} is not in this server's provider catalogue.`,
		);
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
		return neutralErrorSource(
			owner,
			storedNetwork === null
				? `Payment provider ${owner.provider} serves ${networks.length} networks and the record stores none.`
				: `Payment provider ${owner.provider} does not serve network ${storedNetwork}.`,
		);
	}
	return { networkName: network.name, errors: adapter.errors };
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

const servedPaymentError = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
	lastError: ServedPaymentError | null,
): ServedPaymentError | null => {
	const stored = lastErrorSchema.safeParse(lastError);
	if (!stored.success) return lastError;
	const { code, timestamp } = stored.data;
	const source = paymentErrorSource(registry, owner);
	if (paymentErrorDefinitionFor(code, source).code !== code) return lastError;
	const { type, message, action, agent, url } = paymentErrorFor(
		code,
		new Date(0),
		source,
	);
	const served: ServedPaymentError = {
		type,
		code,
		message,
		action,
		agent,
		url,
		timestamp,
	};
	if (stored.data.provider_code !== undefined) {
		served.provider_code = stored.data.provider_code;
	}
	return served;
};

export const withServedPaymentError = <
	T extends { provider: string; last_error: ServedPaymentError | null },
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
