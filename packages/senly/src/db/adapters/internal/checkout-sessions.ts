import { ApiError } from "@senly/errors";
import type { CheckoutSessionMode, Currency } from "@senly/shared";
import { CheckoutSessionStatus } from "@senly/shared";

import {
	type CheckoutPriceRows,
	computeCheckoutAlternateCurrencies,
	loadCheckoutSessionsPriceRows,
	withCheckoutDaysUntilDue,
} from "@/core/checkout/alternate-currencies";
import { withCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { withCheckoutEntitledBenefits } from "@/core/checkout/entitled-benefits";
import { withSupersededPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import { now } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	addDaysToDate,
	createTimestampPair,
} from "@/core/db/adapters/internal/adapter-shared";
import {
	COMPLETABLE_CHECKOUT_SESSION_STATUSES,
	EXPIRABLE_CHECKOUT_SESSION_STATUSES,
} from "@/core/db/adapters/internal/adapter-statuses";
import { agentOrderResponse } from "@/core/db/adapters/internal/responses/agents";
import {
	checkoutSessionLineItemResponse,
	checkoutSessionResponse,
	internalMetadataOf,
} from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	additionalSessionDiscountsColumn,
	sameDiscountStack,
} from "@/core/discounts/stored-stack";
import { calculateLineTax } from "@/core/ledger/tax-allocation";
import type {
	CheckoutSessionLineAmount,
	InternalAdapter,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbCheckoutSessionLineItem,
	DbPrice,
} from "@/core/types/db/schema/db";
import { productTaxPercent } from "@/core/utils/basis-points";
import {
	buildCheckoutSessionPath,
	buildCheckoutSessionUrl,
	generateCheckoutSessionPublicToken,
	normalizeCheckoutBasePath,
	normalizeCheckoutBaseUrl,
} from "@/core/utils/checkout-links";
import { type Metadata } from "@/core/utils/metadata";

import { type ListOrder, matchAny } from "./pagination";

type CheckoutSessionsMethodKeys =
	| "findAgentOrderByCheckoutSessionId"
	| "createCheckoutSession"
	| "findCheckoutSessionById"
	| "findCheckoutSessionInternalMetadata"
	| "findCheckoutSessionByPaymentIntentId"
	| "findCheckoutSessionByAgentOrderId"
	| "findCheckoutSessionByPublicToken"
	| "updateCheckoutSession"
	| "linkCheckoutSessionPaymentIntent"
	| "priceCheckoutSessionLineItems"
	| "expireCheckoutSession"
	| "completeOpenCheckoutSession"
	| "recordCheckoutEntitledBenefits"
	| "listCheckoutSessions"
	| "findExpiredCheckoutSessions"
	| "createCheckoutSessionLineItems"
	| "findCheckoutSessionLineItemsBySession"
	| "deleteCheckoutSessionLineItemsBySession";

export const createCheckoutSessionsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, CheckoutSessionsMethodKeys> => {
	const {
		adapter,
		create,
		cursorPage,
		customerTestClockId,
		findCheckoutLineItems,
		findMany,
		findOne,
		licensedLineAmount,
		options,
		removeMany,
		update,
	} = ctx;

	const hydrateSession = async (
		session: Parameters<typeof checkoutSessionResponse>[0],
		lineItems: DbCheckoutSessionLineItem[],
		priceRows: CheckoutPriceRows | null = null,
	) =>
		checkoutSessionResponse(
			session,
			lineItems,
			await computeCheckoutAlternateCurrencies(
				adapter,
				session,
				lineItems,
				priceRows,
			),
		);

	return {
		findAgentOrderByCheckoutSessionId: async (checkoutSessionId) => {
			const result = await findOne("agent_orders", [
				{ field: "checkout_session_id", value: checkoutSessionId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		createCheckoutSession: async (session: {
			mode: string;
			customer_id: string;
			customer_email: string;
			currency: Currency;
			agent_order_id?: string;
			success_url: string;
			cancel_url: string;
			line_items: { price_id: string; quantity: number }[];
			payment_method_id?: string;
			metadata?: Metadata;
			trial_period_days?: number;
			days_until_due?: number;
			expires_in_minutes?: number;
			allow_promotion_codes?: boolean;
			discount_id?: string | null;
			additional_discount_ids?: string[];
			payment_link_id?: string | null;
			checkout?: {
				base_url: string;
				path?: string;
			};
		}) => {
			const expires_at = session.expires_in_minutes
				? new Date(now().getTime() + session.expires_in_minutes * 60_000)
				: addDaysToDate(now(), 1);
			const publicToken = session.checkout
				? generateCheckoutSessionPublicToken()
				: null;
			const checkoutBaseUrl = session.checkout
				? normalizeCheckoutBaseUrl(session.checkout.base_url)
				: null;
			const checkoutBasePath = session.checkout
				? normalizeCheckoutBasePath(session.checkout.path)
				: null;
			const checkoutPath =
				publicToken && checkoutBasePath
					? buildCheckoutSessionPath(checkoutBasePath, publicToken)
					: null;
			const checkoutUrl =
				checkoutBaseUrl && checkoutPath
					? buildCheckoutSessionUrl(checkoutBaseUrl, checkoutPath)
					: null;
			const timestamps = createTimestampPair();

			const result = await create("checkout_sessions", {
				customer_id: session.customer_id,
				test_clock_id: await customerTestClockId(session.customer_id),
				customer_email: session.customer_email,
				currency: session.currency,
				agent_order_id: session.agent_order_id,
				// SAFETY: checkout session creation schema validates mode against CheckoutSessionMode.
				mode: session.mode as CheckoutSessionMode,
				success_url: session.success_url,
				cancel_url: session.cancel_url,
				public_token: publicToken,
				checkout_path: checkoutPath,
				checkout_url: checkoutUrl,
				expires_at,
				metadata: session.metadata ?? {},
				internal_metadata: withCheckoutDaysUntilDue({}, session.days_until_due),
				trial_period_days: session.trial_period_days ?? null,
				allow_promotion_codes: session.allow_promotion_codes ?? false,
				discount_id: session.discount_id
					? stripPrefix(session.discount_id)
					: null,
				additional_discounts: additionalSessionDiscountsColumn(
					(session.additional_discount_ids ?? []).map((id) => ({
						discount_id: id,
						discount_code_id: null,
					})),
				),
				payment_link_id: session.payment_link_id
					? stripPrefix(session.payment_link_id)
					: null,
				...timestamps,
			});

			const createdLineItems: DbCheckoutSessionLineItem[] = [];
			for (const item of session.line_items) {
				const lineItem = await create("checkout_session_line_items", {
					session_id: result.id,
					price_id: item.price_id,
					quantity: item.quantity,
				});
				createdLineItems.push(lineItem);
			}

			return hydrateSession(result, createdLineItems);
		},

		findCheckoutSessionById: async (sessionId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			if (!result) return null;
			return hydrateSession(result, await findCheckoutLineItems([result.id]));
		},

		findCheckoutSessionInternalMetadata: async (sessionId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			return internalMetadataOf(result);
		},

		findCheckoutSessionByPaymentIntentId: async (paymentIntentId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return hydrateSession(result, lineItems);
		},

		findCheckoutSessionByAgentOrderId: async (agentOrderId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "agent_order_id", value: agentOrderId },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return hydrateSession(result, lineItems);
		},

		findCheckoutSessionByPublicToken: async (publicToken) => {
			const result = await findOne("checkout_sessions", [
				{ field: "public_token", value: publicToken },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return hydrateSession(result, lineItems);
		},

		updateCheckoutSession: async (
			sessionId: string,
			data: {
				status?: CheckoutSessionStatus;
				agent_order_id?: string | null;
				payment_intent_id?: string;
				subscription_id?: string;
				completed_at?: number;
				discount_id?: string | null;
			},
		) => {
			const result = await update(
				"checkout_sessions",
				[{ field: "id", value: sessionId }],
				{
					status: data.status,
					agent_order_id: data.agent_order_id,
					payment_intent_id: data.payment_intent_id,
					subscription_id: data.subscription_id,
					discount_id:
						data.discount_id === undefined
							? undefined
							: data.discount_id && stripPrefix(data.discount_id),
					completed_at: data.completed_at
						? new Date(data.completed_at * 1000)
						: undefined,
				},
			);

			if (!result) throw new Error(`Checkout session ${sessionId} not found`);

			const lineItems = await findCheckoutLineItems([sessionId]);

			return hydrateSession(result, lineItems);
		},

		linkCheckoutSessionPaymentIntent: async (
			sessionId,
			expectedPaymentIntentId,
			expectedDiscountIds,
			paymentIntentId,
			chargeSnapshot,
			expectedCurrency,
		) => {
			const current = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			if (!current) return null;
			const currentMetadata = internalMetadataOf(current);
			const internalMetadata = withCheckoutChargeSnapshot(
				expectedPaymentIntentId
					? withSupersededPaymentIntent(
							currentMetadata,
							expectedPaymentIntentId,
						)
					: currentMetadata,
				chargeSnapshot,
			);
			const where: Where[] = [
				{ field: "id", value: sessionId },
				{ field: "status", value: CheckoutSessionStatus.OPEN },
				{ field: "payment_intent_id", value: expectedPaymentIntentId },
				{
					field: "discount_id",
					value: expectedDiscountIds[0]
						? stripPrefix(expectedDiscountIds[0])
						: null,
				},
			];
			if (expectedCurrency !== undefined) {
				where.push({ field: "currency", value: expectedCurrency });
			}
			const result = await update("checkout_sessions", where, {
				payment_intent_id: paymentIntentId,
				internal_metadata: internalMetadata,
			});
			if (!result || !sameDiscountStack(result, expectedDiscountIds)) {
				return null;
			}

			return hydrateSession(result, await findCheckoutLineItems([result.id]));
		},

		priceCheckoutSessionLineItems: async (sessionId, currency) => {
			const session = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			const priced: Array<{ price: DbPrice; quantity: number }> = [];
			for (const item of await findCheckoutLineItems([sessionId])) {
				const price = await findOne("prices", [
					{ field: "id", value: item.price_id },
				]);
				if (!price) throw new Error(`Price ${item.price_id} not found`);
				priced.push({ price, quantity: item.quantity });
			}
			const productIds = [
				...new Set(priced.map(({ price }) => price.product_id)),
			];
			const products = new Map(
				(productIds.length
					? await findMany(
							"products",
							[{ field: "id", value: productIds, operator: "in" }],
							{ limit: productIds.length },
						)
					: []
				).map((product) => [product.id, product]),
			);

			const lines: CheckoutSessionLineAmount[] = [];
			for (const { price, quantity } of priced) {
				const product = products.get(price.product_id);
				if (!product) throw new Error(`Product ${price.product_id} not found`);
				const targetCurrency = currency ?? session?.currency ?? price.currency;
				const { unitAmount, amount } = await licensedLineAmount(
					price,
					quantity,
					targetCurrency,
				);
				const line = calculateLineTax(
					{
						amount,
						taxRate: productTaxPercent(product),
						taxBehavior: price.tax_behavior,
						productId: addPrefix("products", product.id),
						priceId: addPrefix("prices", price.id),
						currency: targetCurrency,
					},
					options.calculateLineTax,
				);
				lines.push({
					price_id: addPrefix("prices", price.id),
					description: product.name,
					type: price.type,
					currency: targetCurrency,
					quantity,
					unit_amount: unitAmount * quantity === amount ? unitAmount : null,
					price_amount: amount,
					amount: line.amount,
					tax_amount: line.taxAmount,
					tax_rate: productTaxPercent(product),
					tax_behavior: price.tax_behavior,
					product_id: product.id,
					trial_period_days: price.trial_period_days ?? null,
				});
			}
			return lines;
		},

		expireCheckoutSession: async (sessionId: string) => {
			const result = await update(
				"checkout_sessions",
				[
					{ field: "id", value: sessionId },
					{
						field: "status",
						value: EXPIRABLE_CHECKOUT_SESSION_STATUSES,
						operator: "in",
					},
				],
				{
					status: CheckoutSessionStatus.EXPIRED,
				},
			);

			if (!result) return null;

			const lineItems = await findCheckoutLineItems([sessionId]);

			return hydrateSession(result, lineItems);
		},

		completeOpenCheckoutSession: async (
			sessionId: string,
			completedAt: number,
			expectedDiscountIds,
			expectedCurrency,
			expectedPaymentIntentId,
		) => {
			const where: Where[] = [
				{ field: "id", value: sessionId },
				{
					field: "status",
					value: COMPLETABLE_CHECKOUT_SESSION_STATUSES,
					operator: "in",
				},
			];
			if (expectedDiscountIds !== undefined) {
				where.push({
					field: "discount_id",
					value: expectedDiscountIds[0]
						? stripPrefix(expectedDiscountIds[0])
						: null,
				});
			}
			if (expectedCurrency !== undefined) {
				where.push({ field: "currency", value: expectedCurrency });
			}
			if (expectedPaymentIntentId !== undefined) {
				where.push({
					field: "payment_intent_id",
					value: stripPrefix(expectedPaymentIntentId),
				});
			}
			const result = await update("checkout_sessions", where, {
				status: CheckoutSessionStatus.COMPLETE,
				completed_at: new Date(completedAt * 1000),
			});

			if (!result) return null;
			if (
				expectedDiscountIds !== undefined &&
				!sameDiscountStack(result, expectedDiscountIds)
			) {
				throw new ApiError(
					"The checkout session's promotion code changed while the payment was starting; read the session again and pay.",
					"CHECKOUT_SESSION_CHANGED",
					409,
				);
			}

			const lineItems = await findCheckoutLineItems([sessionId]);

			return hydrateSession(result, lineItems);
		},

		recordCheckoutEntitledBenefits: async (sessionId, benefitIds) => {
			const current = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			if (!current) throw new Error(`Checkout session ${sessionId} not found`);
			await update("checkout_sessions", [{ field: "id", value: sessionId }], {
				internal_metadata: withCheckoutEntitledBenefits(
					internalMetadataOf(current),
					benefitIds,
				),
			});
		},

		listCheckoutSessions: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						customer_id?: string;
						status?: CheckoutSessionStatus | readonly CheckoutSessionStatus[];
				  }
				| undefined,
			order?: ListOrder,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			filters.push(...matchAny("status", where?.status));
			const { rows: results, hasMore } = await cursorPage(
				"checkout_sessions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
					order,
				},
			);

			const sessionIds = results.map((s) => s.id);
			const allLineItems =
				sessionIds.length > 0 ? await findCheckoutLineItems(sessionIds) : [];

			const lineItemsBySession: Record<string, DbCheckoutSessionLineItem[]> =
				{};
			for (const item of allLineItems) {
				const existing = lineItemsBySession[item.session_id];
				if (existing) {
					existing.push(item);
				} else {
					lineItemsBySession[item.session_id] = [item];
				}
			}

			const priceRows = await loadCheckoutSessionsPriceRows(
				adapter,
				results.map((session) => ({
					session,
					lineItems: lineItemsBySession[session.id] ?? [],
				})),
			);
			const data = await Promise.all(
				results.map((session) =>
					hydrateSession(
						session,
						lineItemsBySession[session.id] ?? [],
						priceRows,
					),
				),
			);

			return {
				object: "list" as const,
				data,
				has_more: hasMore,
			};
		},

		findExpiredCheckoutSessions: async (before, limit) => {
			const sessions = await findMany(
				"checkout_sessions",
				[
					{ field: "status", value: "OPEN" },
					{ field: "expires_at", value: before, operator: "lte" },
					{ field: "test_clock_id", value: null },
				],
				{ limit, sortBy: { field: "expires_at", direction: "asc" } },
			);
			if (!sessions.length) return [];

			const sessionIds = sessions.map((s) => s.id);
			const lineItems = await findCheckoutLineItems(sessionIds);

			const lineItemsBySession = new Map<string, typeof lineItems>();
			for (const item of lineItems) {
				const existing = lineItemsBySession.get(item.session_id) ?? [];
				existing.push(item);
				lineItemsBySession.set(item.session_id, existing);
			}

			return Promise.all(
				sessions.map((session) => {
					const items = lineItemsBySession.get(session.id) ?? [];
					return hydrateSession(session, items);
				}),
			);
		},

		createCheckoutSessionLineItems: async (
			sessionId: string,
			lineItems: { price_id: string; quantity: number }[],
		) => {
			const created: DbCheckoutSessionLineItem[] = [];

			for (const item of lineItems) {
				const result = await create("checkout_session_line_items", {
					session_id: sessionId,
					price_id: item.price_id,
					quantity: item.quantity,
				});
				created.push(result);
			}

			return created.map(checkoutSessionLineItemResponse);
		},

		findCheckoutSessionLineItemsBySession: async (
			sessionId: string,
			limit: number | undefined,
			startingAfter: number | undefined,
			endingBefore: number | undefined,
		) => {
			const filters: Where[] = [];

			if (sessionId) filters.push({ field: "session_id", value: sessionId });
			const { rows: results, hasMore } = await cursorPage(
				"checkout_session_line_items",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(checkoutSessionLineItemResponse),
				has_more: hasMore,
				session_id: sessionId,
			};
		},

		deleteCheckoutSessionLineItemsBySession: async (sessionId) => {
			await removeMany("checkout_session_line_items", [
				{ field: "session_id", value: sessionId },
			]);
		},
	};
};
