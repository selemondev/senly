import { ApiError } from "@senly/errors";
import type { Providers } from "@senly/shared";
import {
	AgentIdentityStatus,
	CheckoutSessionMode,
	Currency,
	Price,
} from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";

import type { AgentLineItemSnapshot } from "../schemas";
import type { PaymentContext } from "../types/context";

export const buildAgentQuoteSnapshot = async (
	context: PaymentContext,
	lineItems: Array<{ price_id: string; quantity: number }>,
): Promise<{
	mode: CheckoutSessionMode;
	currency: Currency;
	totalAmount: number;
	lineItems: AgentLineItemSnapshot[];
}> => {
	const snapshots: AgentLineItemSnapshot[] = [];

	for (const lineItem of lineItems) {
		const price = await context.internalAdapter.findPriceById(
			lineItem.price_id,
		);
		if (!price) {
			throw new ApiError(
				`Price ${lineItem.price_id} not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		if (!price.active) {
			throw new ApiError(
				`Price '${lineItem.price_id}' is not active`,
				"PRICE_NOT_ACTIVE",
				400,
			);
		}

		const product = await context.internalAdapter.findProductById(
			price.product_id,
		);
		if (!product) {
			throw new ApiError(
				`Product ${price.product_id} not found`,
				"PRODUCT_NOT_FOUND",
				404,
			);
		}

		if (price.unit_amount === null) {
			throw new ApiError(
				`Price ${lineItem.price_id} cannot be quoted without a fixed unit amount`,
				"PRICE_NOT_QUOTABLE",
				400,
			);
		}

		if (!product.type) {
			throw new ApiError(
				`Product ${price.product_id} is missing a type`,
				"PRODUCT_TYPE_REQUIRED",
				400,
			);
		}

		snapshots.push({
			price_id: stripPrefix(price.id),
			product_id: stripPrefix(product.id),
			quantity: lineItem.quantity,
			currency: price.currency as Currency,
			unit_amount: price.unit_amount,
			amount: price.unit_amount * lineItem.quantity,
			product_name: product.name,
			product_type: product.type,
			price_type: price.type,
		});
	}

	const priceTypes = new Set(snapshots.map((lineItem) => lineItem.price_type));
	if (priceTypes.has(Price.ONE_TIME) && priceTypes.size > 1) {
		throw new ApiError(
			"Agent commerce does not support mixed one-time and recurring quote items",
			"PRICE_TYPE_MISMATCH",
			400,
		);
	}

	const currencies = new Set(snapshots.map((lineItem) => lineItem.currency));
	if (currencies.size > 1) {
		throw new ApiError(
			"Agent commerce line items must share the same currency",
			"CURRENCY_MISMATCH",
			400,
		);
	}

	const mode =
		snapshots[0]?.price_type === Price.ONE_TIME
			? CheckoutSessionMode.PAYMENT
			: CheckoutSessionMode.SUBSCRIPTION;

	// Agent commerce starts with one-time payment orders only. That keeps
	// approval, checkout, and settlement on one deterministic path while the
	// broader checkout/subscription completion machine evolves.
	if (mode !== CheckoutSessionMode.PAYMENT) {
		throw new ApiError(
			"Agent commerce currently supports one-time payment orders only",
			"AGENT_COMMERCE_MODE_NOT_SUPPORTED",
			400,
		);
	}

	return {
		mode,
		currency: snapshots[0]?.currency ?? Currency.KES,
		totalAmount: snapshots.reduce((sum, lineItem) => sum + lineItem.amount, 0),
		lineItems: snapshots,
	};
};

export const assertActiveAgentIdentity = async (
	context: PaymentContext,
	agentIdentityId: string,
) => {
	const identity =
		await context.internalAdapter.findAgentIdentityById(agentIdentityId);

	if (!identity) {
		throw new ApiError(
			`Agent identity ${agentIdentityId} not found`,
			"AGENT_IDENTITY_NOT_FOUND",
			404,
		);
	}

	if (identity.status !== AgentIdentityStatus.ACTIVE) {
		throw new ApiError(
			`Agent identity ${agentIdentityId} is not active`,
			"AGENT_IDENTITY_NOT_ACTIVE",
			409,
		);
	}

	return identity;
};

export const evaluateAgentAuthorizationPolicy = (
	input: {
		totalAmount: number;
		currency: Currency;
		provider: Providers;
	},
	policy?: {
		active: boolean;
		max_amount: number;
		allowed_providers: Providers[];
	} | null,
) => {
	if (input.currency !== Currency.KES) {
		throw new ApiError(
			"Agent commerce supports KES only",
			"AGENT_COMMERCE_CURRENCY_NOT_SUPPORTED",
			400,
		);
	}
	if (!policy) {
		throw new ApiError(
			"Agent commerce requires an authorization policy",
			"AGENT_AUTHORIZATION_POLICY_REQUIRED",
			400,
		);
	}
	if (!policy.active) {
		throw new ApiError(
			"Agent authorization policy is inactive",
			"AGENT_AUTHORIZATION_POLICY_INACTIVE",
			409,
		);
	}
	if (!policy.allowed_providers.includes(input.provider)) {
		throw new ApiError(
			`Provider ${input.provider} is not allowed by the agent authorization policy`,
			"AGENT_POLICY_PROVIDER_NOT_ALLOWED",
			400,
		);
	}
	if (input.totalAmount > policy.max_amount) {
		throw new ApiError(
			"Agent authorization policy max amount exceeded",
			"AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
			403,
		);
	}

	// Senly records approval attestations but does not authenticate approvers.
	// The host must authorize a human before it calls the approval endpoint.
	return { approvalRequired: true as const };
};
