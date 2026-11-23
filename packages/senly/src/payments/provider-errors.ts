import {
	type PaymentErrorSource,
	type ProviderErrorContext,
	type ProviderErrors,
	paymentErrorFor,
	providerPaymentError,
	SenlyError,
} from "@senly/errors";
import type { PaymentError, ProviderErrorCode } from "@senly/errors/types";
import type { PublicLogger } from "@senly/logger";

import type { PaymentRoute } from "./payment-method-router";

export type PaymentErrorAdapter = {
	describe: () => { networks: readonly { id: string; name: string }[] };
	errors: ProviderErrors;
};

export type PaymentErrorRegistry = {
	registeredAdapter: (id: string) => PaymentErrorAdapter | undefined;
};

export type PaymentErrorOwner = {
	provider: string;
	network?: string | null;
};

/** The wording source for a payment's errors: its provider's errors and its network's display name. */
export const paymentErrorSource = (
	registry: PaymentErrorRegistry,
	owner: PaymentErrorOwner,
): PaymentErrorSource => {
	const adapter = registry.registeredAdapter(owner.provider);
	if (adapter === undefined) {
		throw new SenlyError(
			`Payment provider ${owner.provider} is not registered on this server, so Senly cannot word its payment errors. Start the server with the provider's settings.`,
		);
	}
	const networks = adapter.describe().networks;
	const network =
		owner.network === undefined || owner.network === null
			? networks.length === 1
				? networks[0]
				: undefined
			: networks.find(({ id }) => id === owner.network);
	if (network === undefined) {
		throw new SenlyError(
			owner.network === undefined || owner.network === null
				? `Payment provider ${owner.provider} serves ${networks.length} networks, so a payment error needs the payment's network.`
				: `Payment provider ${owner.provider} does not serve network ${owner.network}.`,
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
