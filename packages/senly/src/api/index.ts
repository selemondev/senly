import { ApiError, EndpointError } from "@senly/errors";
import type { ErrorContext, ErrorContextValue } from "@senly/errors/types";
import { trimTrailing } from "@senly/shared";
import { isProductionEnv } from "@senly/std-env";
import type {
	EndpointContext,
	EndpointOptions,
	Status,
	StrictEndpoint,
} from "better-call";
import {
	APIError,
	createEndpoint,
	createMiddleware,
	createRouter,
	generator,
	getHTML,
} from "better-call";
import * as z from "zod";

import { runWithEndpointContext } from "../context/endpoint-context";
import type { PaymentMethodRouter } from "../payments/payment-method-router";
import { createRateLimiters } from "../redis/rate-limit";
import { recordRoute } from "../tracing";
import type {
	PaymentContext,
	PaymentEndpointContext,
	PaymentRequestContext,
} from "../types/context";
import type { Awaitable } from "../types/helper";
import type { SenlyOptions } from "../types/init";
import type { RateLimiters } from "../types/redis";
import {
	getSchemaNameForValue,
	resolveResponseSchemaForVersion,
	resolveSchemaValueForVersion,
} from "../utils/schemas";
import type { ApiVersion } from "../utils/version";
import {
	createMissingSchemaApiError,
	createPersistenceApiError,
	createUnavailableApiError,
	errorResponse,
	logPersistenceRefusal,
	parseValidationError,
	StoredErrorResponse,
} from "./error-response";
import {
	createPaymentMiddleware,
	optionsMiddleware,
} from "./middlewares/middleware";
import { withPublicNoStore } from "./middlewares/public-no-store";
import { requestIdFor, withRequestIdHeader } from "./middlewares/request-id";
import { toPaymentEndpoints } from "./payment-endpoints";
import { isHiddenFromReference } from "./reference-visibility";
import {
	approveAgentOrder,
	cancelAgentOrder,
	cancelAgentQuote,
	createAgentAuthorizationPolicy,
	createAgentIdentity,
	createAgentOrder,
	createAgentOrderCheckoutSession,
	createAgentQuote,
	listAgentAuthorizationPolicies,
	listAgentIdentities,
	listAgentOrderApprovals,
	listAgentOrders,
	listAgentQuotes,
	rejectAgentOrder,
	retrieveAgentAuthorizationPolicy,
	retrieveAgentIdentity,
	retrieveAgentOrder,
	retrieveAgentQuote,
	updateAgentAuthorizationPolicy,
	updateAgentIdentity,
} from "./routes/agents";
import {
	createBenefitGrant,
	listBenefitGrants,
	retrieveBenefitGrant,
	revokeBenefitGrant,
} from "./routes/benefit-grants";
import {
	attachProductBenefit,
	createBenefit,
	deleteBenefit,
	deleteBenefitFile,
	detachProductBenefit,
	listBenefitFiles,
	listBenefits,
	listProductBenefits,
	retrieveBenefit,
	updateBenefit,
	uploadBenefitFile,
} from "./routes/benefits";
import {
	createBenefitPortalSession,
	retrieveBenefitPortal,
	retrieveBenefitPortalFileDownload,
	revokeBenefitPortalSession,
} from "./routes/benefits-portal";
import {
	applyCheckoutSessionDiscountByPublicToken,
	createCheckoutSession,
	expireCheckoutSession,
	listCheckoutSessionLineItems,
	listCheckoutSessions,
	payCheckoutSessionByPublicToken,
	reportCheckoutSessionTransactionByPublicToken,
	retrieveCheckoutSession,
	retrieveCheckoutSessionAttemptByPublicToken,
	retrieveCheckoutSessionByPublicToken,
	retrieveCheckoutSessionPaymentOptionsByPublicToken,
	switchCheckoutSessionCurrencyByPublicToken,
} from "./routes/checkout-sessions";
import {
	createCreditNote,
	listCreditNotes,
	retrieveCreditNote,
	retrieveCreditNotePdf,
	voidCreditNote,
} from "./routes/credit-notes";
import {
	createCustomerBalanceTransaction,
	listCustomerBalanceTransactions,
	retrieveCustomerBalanceTransaction,
} from "./routes/customer-balance-transactions";
import {
	cancelCustomerPortalSubscription,
	changeCustomerPortalPlan,
	createCustomerPortalPaymentMethod,
	createCustomerPortalSession,
	listCustomerPortalInvoices,
	listCustomerPortalPaymentMethods,
	listCustomerPortalSessions,
	listCustomerPortalSubscriptions,
	listCustomerPortalUsage,
	payCustomerPortalInvoice,
	resumeCustomerPortalSubscription,
	retrieveCustomerPortal,
	retrieveCustomerPortalInvoicePdf,
	retrieveCustomerPortalSession,
	revokeAllCustomerPortalSessions,
	revokeCustomerPortalSession,
	setCustomerPortalDefaultPaymentMethod,
} from "./routes/customer-portal";
import {
	createCustomer,
	deleteCustomer,
	listCustomers,
	retrieveCustomer,
	retrieveCustomerState,
	retrieveCustomerStateByExternalId,
	updateCustomer,
} from "./routes/customers";
import { changeLimitUsage } from "./routes/customers/limit-usage";
import { anonymizeCustomer, exportCustomer } from "./routes/customers/privacy";
import {
	createDiscountCodes,
	listDiscountCodes,
	listDiscountRedemptions,
} from "./routes/discount-codes";
import {
	createDiscount,
	deleteDiscount,
	listDiscounts,
	retrieveDiscount,
	updateDiscount,
} from "./routes/discounts";
import { listEvents, retrieveEvent, streamEvents } from "./routes/events";
import {
	createInvoiceItem,
	deleteInvoiceItem,
	listInvoiceItems,
	retrieveInvoiceItem,
	updateInvoiceItem,
} from "./routes/invoice-items";
import {
	applyInvoiceBalance,
	createInvoice,
	finalizeInvoice,
	listInvoices,
	markUncollectible,
	payInvoice,
	recordVatBadDebtRelief,
	retrieveInvoice,
	updateInvoice,
	voidInvoice,
} from "./routes/invoices";
import { retrieveInvoicePdf } from "./routes/invoices/documents";
import { sendInvoice } from "./routes/invoices/send";
import {
	exportLedgerEntries,
	listLedgerEntries,
	listLedgerFindings,
	retrieveLedgerBalances,
} from "./routes/ledger";
import {
	deactivateLicenseKeyActivation,
	listLicenseKeyActivations,
	listLicenseKeys,
	reissueLicenseKey,
	retrieveLicenseKey,
	updateLicenseKey,
	validateLicenseKey,
} from "./routes/license-keys";
import { streamLogs } from "./routes/logs";
import {
	cancelMeterEvent,
	createMeter,
	createMeterEvent,
	createMeterEventBatch,
	getMeterUsage,
	listMeterEvents,
	listMeters,
	rebuildMeterUsage,
	retrieveMeter,
	retrieveMeterEvent,
	updateMeter,
} from "./routes/meters";
import {
	approveOperatorApproval,
	cancelOperatorApproval,
	listOperatorApprovals,
	retrieveOperatorApproval,
} from "./routes/operator-approvals";
import {
	initiatePaymentByToken,
	reportPaymentTransactionByToken,
	retrievePaymentAttemptByToken,
	retrievePaymentByToken,
	retrievePaymentOptionsByToken,
} from "./routes/pay";
import { retrieveCreditNotePdfByToken } from "./routes/pay/credit-note";
import { retrieveReceiptPdfByToken } from "./routes/pay/receipt";
import {
	cancelPaymentIntent,
	confirmPaymentIntent,
	createExternalReversal,
	createPaymentIntent,
	listPaymentIntents,
	retrievePaymentIntent,
	updatePaymentIntent,
} from "./routes/payment-intents";
import {
	createPaymentLink,
	createPaymentLinkSession,
	listPaymentLinks,
	retrievePaymentLink,
	retrievePaymentLinkByPublicToken,
	updatePaymentLink,
} from "./routes/payment-links";
import {
	attachPaymentMethod,
	createPaymentMethod,
	deletePaymentMethod,
	detachPaymentMethod,
	listPaymentMethods,
	retrievePaymentMethod,
	updatePaymentMethod,
} from "./routes/payment-methods";
import {
	creditPaymentReceipt,
	listPaymentReceipts,
	reassignPaymentReceiptCredit,
	resolvePaymentReceipt,
	retrievePaymentReceipt,
} from "./routes/payment-receipts";
import {
	cancelPayout,
	createPayout,
	listPayouts,
	processPayout,
	requestAccountBalance,
	retrieveLatestAccountBalance,
	retrievePayout,
} from "./routes/payouts";
import {
	createPriceTiers,
	deletePriceTiers,
	listPriceTiers,
	replacePriceTiers,
} from "./routes/price-tiers";
import {
	archivePrice,
	createPrice,
	listPrices,
	retrievePrice,
	updatePrice,
} from "./routes/prices";
import {
	createProduct,
	deleteProduct,
	listProducts,
	retrieveProduct,
	updateProduct,
} from "./routes/products";
import {
	listProviderCallbacks,
	retrieveProviderCallback,
} from "./routes/provider-callbacks";
import {
	cancelRefund,
	createRefund,
	listRefunds,
	processRefund,
	retrieveRefund,
} from "./routes/refunds";
import {
	deleteCreditNoteReporting,
	deleteInvoiceReporting,
	deletePaymentIntentReporting,
	deletePayoutReporting,
	deleteRefundReporting,
	setCreditNoteReporting,
	setInvoiceReporting,
	setPaymentIntentReporting,
	setPayoutReporting,
	setRefundReporting,
} from "./routes/reporting";
import {
	exportChurnReport,
	exportMrrReport,
	exportRevenueReport,
	exportUsageRevenueReport,
	retrieveChurnReport,
	retrieveMrrReport,
	retrieveRevenueReport,
	retrieveUsageRevenueReport,
} from "./routes/reports";
import {
	createSubscriptionItem,
	deleteSubscriptionItem,
	listSubscriptionItems,
	retrieveSubscriptionItem,
	updateSubscriptionItem,
} from "./routes/subscription-items";
import {
	cancelSubscriptionSchedule,
	createSubscriptionSchedule,
	listSubscriptionSchedules,
	retrieveSubscriptionSchedule,
	updateSubscriptionSchedule,
} from "./routes/subscription-schedules";
import {
	assignSubscriptionSeat,
	listSubscriptionSeats,
	revokeSubscriptionSeat,
} from "./routes/subscription-seats";
import {
	cancelSubscription,
	createSubscription,
	listSubscriptions,
	pauseSubscription,
	resumeSubscription,
	retrieveSubscription,
	updateSubscription,
} from "./routes/subscriptions";
import {
	deleteEntitlementOverride,
	listEntitlementOverrides,
	setEntitlementOverride,
} from "./routes/subscriptions/entitlement-overrides";
import {
	advanceTestClock,
	createTestClock,
	deleteTestClock,
	listTestClocks,
	queueTestClockOutcomes,
	retrieveTestClock,
	simulateTestClockTransfer,
} from "./routes/test-clocks";
import {
	createUsageAlert,
	deleteUsageAlert,
	listUsageAlerts,
	retrieveUsageAlert,
	updateUsageAlert,
} from "./routes/usage-alerts";
import {
	cancelUsageRecord,
	createUsageRecord,
	listUsageRecords,
	retrieveUsageRecord,
} from "./routes/usage-records";
import {
	listWebhookDeliveries,
	replayFailedWebhookDeliveries,
	replayWebhookDelivery,
	retrieveWebhookDelivery,
} from "./routes/webhook-deliveries";
import {
	createWebhookEndpoint,
	deleteWebhookEndpoint,
	listWebhookEndpoints,
	retrieveWebhookEndpoint,
	retrieveWebhookEndpointSecret,
	rotateWebhookEndpointSecret,
	sendWebhookEndpointTest,
	updateWebhookEndpoint,
} from "./routes/webhooks";
import {
	keepX402Payment,
	listX402Payments,
	retrieveX402Payment,
} from "./routes/x402-payments";
import {
	type InputLocation,
	rejectRouterValidation,
	validationFailure,
} from "./utils/validation-errors";

const createEndpointWithOptions = createEndpoint.create({
	use: [optionsMiddleware],
});

// STRUCTURAL: request bodies have route-specific shapes normalized into ErrorContext for persistence error reporting.
const toErrorContextValue = (
	value: unknown,
	seen: Set<unknown>,
): ErrorContextValue => {
	if (value === null || value === undefined || value instanceof Date) {
		return value;
	}
	const tag = Object.prototype.toString.call(value);
	if (
		tag === "[object String]" ||
		tag === "[object Number]" ||
		tag === "[object Boolean]" ||
		tag === "[object BigInt]"
	) {
		// SAFETY: Object.prototype.toString tag verified the primitive type above.
		return value as string | number | boolean | bigint;
	}
	if (Array.isArray(value)) {
		if (seen.has(value)) return "[Circular]";
		seen.add(value);
		return value.map((item) => toErrorContextValue(item, seen));
	}
	if (value instanceof Object) {
		if (seen.has(value)) return "[Circular]";
		seen.add(value);
		const result: Record<string, ErrorContextValue> = {};
		for (const [key, entryValue] of Object.entries(value)) {
			result[key] = toErrorContextValue(entryValue, seen);
		}
		return result;
	}
	return String(value);
};

// STRUCTURAL: normalizes an arbitrary parsed request body object into an ErrorContext dictionary.
const toErrorContext = (value: unknown): ErrorContext | undefined => {
	if (!(value instanceof Object) || Array.isArray(value)) {
		return undefined;
	}
	const seen = new Set<unknown>([value]);
	const result: Record<string, ErrorContextValue> = {};
	for (const [key, entryValue] of Object.entries(value)) {
		result[key] = toErrorContextValue(entryValue, seen);
	}
	return result;
};

// STRUCTURAL: catch-block error normalizer accepts any thrown value and returns non-API causes unchanged.
export const toCallError = (thrown: unknown) => {
	const error = thrown instanceof EndpointError ? thrown.cause : thrown;
	if (error instanceof StoredErrorResponse) return error;

	const persistenceError = createPersistenceApiError(thrown);
	if (persistenceError) return persistenceError;

	const unavailable = createUnavailableApiError(thrown);
	if (unavailable) return unavailable;

	const missingSchema = createMissingSchemaApiError(thrown);
	if (missingSchema) return missingSchema;

	if (!(error instanceof APIError)) return error;

	const validation = parseValidationError(error);
	if (validation) {
		return new ApiError(validation.message, "VALIDATION_ERROR", 400, {
			param: validation.param,
			location: validation.location,
			errors: validation.errors,
		});
	}
	return new ApiError(
		error.body?.message ?? error.message,
		String(error.body?.code ?? error.status),
		// SAFETY: better-call derives `statusCode` from the same HTTP status table `Status` lists.
		error.statusCode as Status,
	);
};

const parseVersionedInput = (
	location: InputLocation,
	schema: z.ZodTypeAny,
	value: unknown,
) => {
	const result = schema.safeParse(value, { reportInput: true });

	if (result.success) {
		return result.data;
	}

	throw validationFailure(location, result.error.issues, true);
};

type VersionedInput = { body?: unknown; query?: unknown };

const parseVersionedInputs = (
	options: EndpointOptions,
	version: ApiVersion,
	input: { body: unknown; query: unknown },
): VersionedInput => {
	const parsed: VersionedInput = {};

	if (options.body) {
		const bodySchema = resolveSchemaValueForVersion(version, options.body);
		if (bodySchema instanceof z.ZodType) {
			parsed.body = parseVersionedInput("body", bodySchema, input.body);
		}
	}

	if (options.query) {
		const querySchema = resolveSchemaValueForVersion(version, options.query);
		if (querySchema instanceof z.ZodType) {
			parsed.query = parseVersionedInput("query", querySchema, input.query);
		}
	}

	return parsed;
};

const hasVersionedInputs = (options: EndpointOptions) =>
	Boolean(
		getSchemaNameForValue(options.body) || getSchemaNameForValue(options.query),
	);

const buildVersionedValidationMiddleware = (options: EndpointOptions) => {
	if (!hasVersionedInputs(options)) {
		return null;
	}

	return createPaymentMiddleware(async (ctx) => {
		parseVersionedInputs(options, ctx.context.options.version!, ctx);
		return {};
	});
};

const buildRuntimeEndpointOptions = <Opts extends EndpointOptions>(
	options: Opts,
): Opts => {
	const versionedValidationMiddleware =
		buildVersionedValidationMiddleware(options);
	if (!versionedValidationMiddleware) {
		return options;
	}

	const bodySchemaName = getSchemaNameForValue(options.body);
	const querySchemaName = getSchemaNameForValue(options.query);

	return {
		...options,
		body: bodySchemaName ? z.any() : options.body,
		query: querySchemaName ? z.any() : options.query,
		metadata: {
			...options.metadata,
			senly: {
				...(bodySchemaName && { bodySchemaName }),
				...(querySchemaName && { querySchemaName }),
			},
		},
		use: [...(options.use || []), versionedValidationMiddleware],
	};
};

type EndpointFactory = (rateLimiters: RateLimiters) => object;

type EndpointFactoryTree = {
	readonly [name: string]: EndpointFactory | EndpointFactoryTree;
};

type EndpointTreeOf<T> = {
	readonly [K in keyof T]: T[K] extends EndpointFactory
		? ReturnType<T[K]>
		: EndpointTreeOf<T[K]>;
};

const endpointFactories = () =>
	({
		agents: {
			identities: {
				create: createAgentIdentity,
				retrieve: retrieveAgentIdentity,
				update: updateAgentIdentity,
				list: listAgentIdentities,
			},
			policies: {
				create: createAgentAuthorizationPolicy,
				retrieve: retrieveAgentAuthorizationPolicy,
				update: updateAgentAuthorizationPolicy,
				list: listAgentAuthorizationPolicies,
			},
			quotes: {
				create: createAgentQuote,
				retrieve: retrieveAgentQuote,
				list: listAgentQuotes,
				cancel: cancelAgentQuote,
			},
			orders: {
				create: createAgentOrder,
				retrieve: retrieveAgentOrder,
				list: listAgentOrders,
				approve: approveAgentOrder,
				reject: rejectAgentOrder,
				cancel: cancelAgentOrder,
				listApprovals: listAgentOrderApprovals,
				createCheckoutSession: createAgentOrderCheckoutSession,
			},
		},
		customers: {
			create: createCustomer,
			retrieve: retrieveCustomer,
			update: updateCustomer,
			delete: deleteCustomer,
			anonymize: anonymizeCustomer,
			export: exportCustomer,
			list: listCustomers,
			state: retrieveCustomerState,
			stateByExternalId: retrieveCustomerStateByExternalId,
			limitUsage: { change: changeLimitUsage },
			balanceTransactions: {
				list: listCustomerBalanceTransactions,
				create: createCustomerBalanceTransaction,
			},
		},
		customerBalanceTransactions: {
			retrieve: retrieveCustomerBalanceTransaction,
		},
		creditNotes: {
			create: createCreditNote,
			retrieve: retrieveCreditNote,
			pdf: retrieveCreditNotePdf,
			list: listCreditNotes,
			void: voidCreditNote,
			reporting: {
				set: setCreditNoteReporting,
				delete: deleteCreditNoteReporting,
			},
		},
		checkout: {
			sessions: {
				create: createCheckoutSession,
				retrieve: retrieveCheckoutSession,
				retrieveByPublicToken: retrieveCheckoutSessionByPublicToken,
				paymentOptionsByPublicToken:
					retrieveCheckoutSessionPaymentOptionsByPublicToken,
				attemptByPublicToken: retrieveCheckoutSessionAttemptByPublicToken,
				reportTransactionByPublicToken:
					reportCheckoutSessionTransactionByPublicToken,
				payByPublicToken: payCheckoutSessionByPublicToken,
				switchCurrencyByPublicToken: switchCheckoutSessionCurrencyByPublicToken,
				applyDiscountByPublicToken: applyCheckoutSessionDiscountByPublicToken,
				list: listCheckoutSessions,
				expire: expireCheckoutSession,
				listLineItems: listCheckoutSessionLineItems,
			},
		},
		products: {
			create: createProduct,
			retrieve: retrieveProduct,
			update: updateProduct,
			delete: deleteProduct,
			list: listProducts,
			benefits: {
				attach: attachProductBenefit,
				detach: detachProductBenefit,
				list: listProductBenefits,
			},
		},
		benefits: {
			create: createBenefit,
			retrieve: retrieveBenefit,
			update: updateBenefit,
			delete: deleteBenefit,
			list: listBenefits,
			files: {
				upload: uploadBenefitFile,
				list: listBenefitFiles,
				delete: deleteBenefitFile,
			},
		},
		benefitGrants: {
			list: listBenefitGrants,
			retrieve: retrieveBenefitGrant,
			create: createBenefitGrant,
			revoke: revokeBenefitGrant,
		},
		benefitsPortal: {
			retrieve: retrieveBenefitPortal,
			fileDownload: retrieveBenefitPortalFileDownload,
			sessions: {
				create: createBenefitPortalSession,
				revoke: revokeBenefitPortalSession,
			},
		},
		customerPortal: {
			sessions: {
				create: createCustomerPortalSession,
				list: listCustomerPortalSessions,
				retrieve: retrieveCustomerPortalSession,
				revoke: revokeCustomerPortalSession,
				revokeAll: revokeAllCustomerPortalSessions,
			},
			retrieve: retrieveCustomerPortal,
			invoices: {
				list: listCustomerPortalInvoices,
				pay: payCustomerPortalInvoice,
				pdf: retrieveCustomerPortalInvoicePdf,
			},
			subscriptions: {
				list: listCustomerPortalSubscriptions,
				changePlan: changeCustomerPortalPlan,
				cancel: cancelCustomerPortalSubscription,
				resume: resumeCustomerPortalSubscription,
			},
			paymentMethods: {
				list: listCustomerPortalPaymentMethods,
				create: createCustomerPortalPaymentMethod,
				setDefault: setCustomerPortalDefaultPaymentMethod,
			},
			usage: listCustomerPortalUsage,
		},
		licenseKeys: {
			validate: validateLicenseKey,
			retrieve: retrieveLicenseKey,
			list: listLicenseKeys,
			update: updateLicenseKey,
			reissue: reissueLicenseKey,
			listActivations: listLicenseKeyActivations,
			deactivateActivation: deactivateLicenseKeyActivation,
		},
		discounts: {
			create: createDiscount,
			retrieve: retrieveDiscount,
			update: updateDiscount,
			delete: deleteDiscount,
			list: listDiscounts,
			createCodes: createDiscountCodes,
			listCodes: listDiscountCodes,
			listRedemptions: listDiscountRedemptions,
		},
		subscriptions: {
			create: createSubscription,
			retrieve: retrieveSubscription,
			update: updateSubscription,
			cancel: cancelSubscription,
			pause: pauseSubscription,
			resume: resumeSubscription,
			list: listSubscriptions,
			entitlementOverrides: {
				set: setEntitlementOverride,
				list: listEntitlementOverrides,
				delete: deleteEntitlementOverride,
			},
		},
		subscriptionItems: {
			create: createSubscriptionItem,
			retrieve: retrieveSubscriptionItem,
			update: updateSubscriptionItem,
			delete: deleteSubscriptionItem,
			list: listSubscriptionItems,
			seats: {
				assign: assignSubscriptionSeat,
				revoke: revokeSubscriptionSeat,
				list: listSubscriptionSeats,
			},
		},
		subscriptionSchedules: {
			create: createSubscriptionSchedule,
			retrieve: retrieveSubscriptionSchedule,
			list: listSubscriptionSchedules,
			update: updateSubscriptionSchedule,
			cancel: cancelSubscriptionSchedule,
		},
		prices: {
			create: createPrice,
			retrieve: retrievePrice,
			update: updatePrice,
			archive: archivePrice,
			list: listPrices,
			tiers: {
				create: createPriceTiers,
				replace: replacePriceTiers,
				list: listPriceTiers,
				delete: deletePriceTiers,
			},
		},
		paymentMethods: {
			create: createPaymentMethod,
			retrieve: retrievePaymentMethod,
			update: updatePaymentMethod,
			attach: attachPaymentMethod,
			detach: detachPaymentMethod,
			delete: deletePaymentMethod,
			list: listPaymentMethods,
		},
		invoices: {
			create: createInvoice,
			retrieve: retrieveInvoice,
			pdf: retrieveInvoicePdf,
			update: updateInvoice,
			finalize: finalizeInvoice,
			pay: payInvoice,
			send: sendInvoice,
			void: voidInvoice,
			markUncollectible: markUncollectible,
			vatBadDebtRelief: recordVatBadDebtRelief,
			applyBalance: applyInvoiceBalance,
			list: listInvoices,
			reporting: {
				set: setInvoiceReporting,
				delete: deleteInvoiceReporting,
			},
		},
		invoiceItems: {
			create: createInvoiceItem,
			retrieve: retrieveInvoiceItem,
			update: updateInvoiceItem,
			delete: deleteInvoiceItem,
			list: listInvoiceItems,
		},
		pay: {
			retrieve: retrievePaymentByToken,
			paymentOptions: retrievePaymentOptionsByToken,
			attempt: retrievePaymentAttemptByToken,
			reportTransaction: reportPaymentTransactionByToken,
			receipt: retrieveReceiptPdfByToken,
			creditNotePdf: retrieveCreditNotePdfByToken,
			initiate: initiatePaymentByToken,
		},
		paymentLinks: {
			create: createPaymentLink,
			retrieve: retrievePaymentLink,
			update: updatePaymentLink,
			list: listPaymentLinks,
			retrieveByPublicToken: retrievePaymentLinkByPublicToken,
			createSession: createPaymentLinkSession,
		},
		paymentIntents: {
			create: createPaymentIntent,
			retrieve: retrievePaymentIntent,
			update: updatePaymentIntent,
			list: listPaymentIntents,
			confirm: confirmPaymentIntent,
			cancel: cancelPaymentIntent,

			externalReversals: {
				create: createExternalReversal,
			},
			reporting: {
				set: setPaymentIntentReporting,
				delete: deletePaymentIntentReporting,
			},
		},
		paymentReceipts: {
			list: listPaymentReceipts,
			retrieve: retrievePaymentReceipt,
			credit: creditPaymentReceipt,
			resolve: resolvePaymentReceipt,
			reassignCredit: reassignPaymentReceiptCredit,
		},
		operatorApprovals: {
			list: listOperatorApprovals,
			retrieve: retrieveOperatorApproval,
			approve: approveOperatorApproval,
			cancel: cancelOperatorApproval,
		},
		refunds: {
			create: createRefund,
			retrieve: retrieveRefund,
			list: listRefunds,
			process: processRefund,
			cancel: cancelRefund,
			reporting: {
				set: setRefundReporting,
				delete: deleteRefundReporting,
			},
		},
		x402Payments: {
			retrieve: retrieveX402Payment,
			list: listX402Payments,
			keep: keepX402Payment,
		},
		payouts: {
			create: createPayout,
			retrieve: retrievePayout,
			list: listPayouts,
			process: processPayout,
			cancel: cancelPayout,
			reporting: {
				set: setPayoutReporting,
				delete: deletePayoutReporting,
			},
		},
		accountBalance: requestAccountBalance,
		latestAccountBalance: retrieveLatestAccountBalance,
		webhooks: {
			create: createWebhookEndpoint,
			retrieve: retrieveWebhookEndpoint,
			update: updateWebhookEndpoint,
			delete: deleteWebhookEndpoint,
			list: listWebhookEndpoints,
			retrieveSecret: retrieveWebhookEndpointSecret,
			rotateSecret: rotateWebhookEndpointSecret,
			test: sendWebhookEndpointTest,
			replayFailed: replayFailedWebhookDeliveries,
		},
		webhookDeliveries: {
			retrieve: retrieveWebhookDelivery,
			list: listWebhookDeliveries,
			replay: replayWebhookDelivery,
		},
		providerCallbacks: {
			retrieve: retrieveProviderCallback,
			list: listProviderCallbacks,
		},
		events: {
			retrieve: retrieveEvent,
			list: listEvents,
			stream: streamEvents,
		},
		logs: {
			stream: streamLogs,
		},
		reports: {
			mrr: retrieveMrrReport,
			churn: retrieveChurnReport,
			revenue: retrieveRevenueReport,
			usageRevenue: retrieveUsageRevenueReport,
			exportMrr: exportMrrReport,
			exportChurn: exportChurnReport,
			exportRevenue: exportRevenueReport,
			exportUsageRevenue: exportUsageRevenueReport,
		},
		ledgerEntries: {
			list: listLedgerEntries,
			export: exportLedgerEntries,
		},
		ledgerBalances: {
			retrieve: retrieveLedgerBalances,
		},
		ledgerFindings: {
			list: listLedgerFindings,
		},
		usageRecords: {
			create: createUsageRecord,
			retrieve: retrieveUsageRecord,
			cancel: cancelUsageRecord,
			list: listUsageRecords,
		},
		meters: {
			create: createMeter,
			retrieve: retrieveMeter,
			update: updateMeter,
			list: listMeters,
			usage: getMeterUsage,
			rebuildUsage: rebuildMeterUsage,
		},
		meterEvents: {
			create: createMeterEvent,
			batch: createMeterEventBatch,
			retrieve: retrieveMeterEvent,
			list: listMeterEvents,
			cancel: cancelMeterEvent,
		},
		usageAlerts: {
			create: createUsageAlert,
			retrieve: retrieveUsageAlert,
			update: updateUsageAlert,
			list: listUsageAlerts,
			delete: deleteUsageAlert,
		},
		testClocks: {
			create: createTestClock,
			list: listTestClocks,
			retrieve: retrieveTestClock,
			delete: deleteTestClock,
			advance: advanceTestClock,
			queueOutcomes: queueTestClockOutcomes,
			simulateTransfer: simulateTestClockTransfer,
		},
	}) as const satisfies EndpointFactoryTree;

export type SenlyEndpointTree = EndpointTreeOf<
	ReturnType<typeof endpointFactories>
>;

const buildEndpointTree = <T extends EndpointFactoryTree>(
	factories: T,
	rateLimiters: RateLimiters,
): EndpointTreeOf<T> =>
	// SAFETY: each entry keeps its key and becomes its factory's endpoint or its subtree built the same way, which is the shape EndpointTreeOf derives.
	Object.fromEntries(
		Object.entries(factories).map(([name, value]) => [
			name,
			value instanceof Function
				? value(rateLimiters)
				: buildEndpointTree(value, rateLimiters),
		]),
	) as EndpointTreeOf<T>;

export const createEndpointTree = (
	rateLimiters: RateLimiters,
): SenlyEndpointTree => buildEndpointTree(endpointFactories(), rateLimiters);

export type FlattenedEndpointEntry =
	| RouterEndpoints[string]
	| {
			readonly path?: string;
			readonly options?: {
				readonly method?: unknown;
				readonly body?: unknown;
				readonly params?: unknown;
				readonly query?: unknown;
				readonly operationId?: string;
				readonly metadata?: unknown;
			};
	  };

export interface FlattenedEndpointMap {
	[key: string]: FlattenedEndpointEntry;
}

type EndpointTreeNode = {
	readonly [key: string]: FlattenedEndpointEntry | EndpointTreeNode;
};

const isEndpointTreeNode = (
	value: FlattenedEndpointEntry | EndpointTreeNode,
): value is EndpointTreeNode => value instanceof Object && !("path" in value);

const flattenEndpoints = (
	tree: EndpointTreeNode,
	prefix = "",
): FlattenedEndpointMap => {
	const result: FlattenedEndpointMap = {};

	for (const [key, value] of Object.entries(tree)) {
		const flatKey = prefix ? `${prefix}.${key}` : key;

		if (isEndpointTreeNode(value)) {
			Object.assign(result, flattenEndpoints(value, flatKey));
		} else {
			result[flatKey] = value;
		}
	}

	return result;
};

type PaymentEndpointSet = {
	api: SenlyEndpointTree;
};

export const getEndpoints = <O extends SenlyOptions>(
	ctx: Awaitable<PaymentContext<O>> | (() => Promise<PaymentContext<O>>),
	rateLimiters: RateLimiters,
): PaymentEndpointSet => {
	const endpoints = createEndpointTree(rateLimiters);
	const api = toPaymentEndpoints(endpoints, ctx);

	// SAFETY: toPaymentEndpoints keeps every key of the tree and only wraps each endpoint's handler.
	return { api: api as SenlyEndpointTree };
};

export const getRouterEndpoints = <O extends SenlyOptions>(
	ctx: PaymentContext<O>,
): FlattenedEndpointMap => {
	const limits = createRateLimiters(ctx.options);
	return flattenEndpoints({
		...createEndpointTree(limits),
		...ctx.pluginNamespaces,
	});
};

const REFERENCE_PAGE = {
	title: "Senly API",
	description: "Senly API Description",
	theme: "dark",
};

const createReferenceEndpoint = (flat: FlattenedEndpointMap) => {
	const documentedEntries = Object.entries(flat).filter(([, endpoint]) => {
		const metadata = endpoint.options?.metadata;
		return !isHiddenFromReference(metadata);
	});
	// SAFETY: flat contains only better-call endpoints from createEndpointTree, pluginNamespaces, and router endpoints.
	const documented = Object.fromEntries(documentedEntries) as Parameters<
		typeof generator
	>[0];

	return createEndpoint("/reference", { method: "GET" }, async () =>
		isProductionEnv()
			? new Response("The API reference is served outside production.", {
					headers: { "Content-Type": "text/plain; charset=utf-8" },
				})
			: new Response(getHTML(await generator(documented), REFERENCE_PAGE), {
					headers: { "Content-Type": "text/html" },
				}),
	);
};

/**
 * Serves the full Senly OpenAPI 3.x document as JSON so tools such as the
 * Senly MCP server can discover core and plugin operations. Like `/reference`,
 * it is served outside production only.
 */
const createOpenApiDocumentEndpoint = <O extends SenlyOptions>(
	ctx: PaymentContext<O>,
) =>
	createEndpoint(
		"/openapi.json",
		{ method: "GET", metadata: { hideFromReference: true } },
		async () => {
			if (isProductionEnv()) {
				return new Response(
					JSON.stringify({
						error: {
							message: "The OpenAPI document is served outside production.",
						},
					}),
					{
						status: 404,
						headers: { "Content-Type": "application/json" },
					},
				);
			}
			const { buildOpenApiDocument } = await import("./openapi/generate");
			const document = await buildOpenApiDocument({ ctx });
			return new Response(JSON.stringify(document), {
				headers: { "Content-Type": "application/json" },
			});
		},
	);

const routeMatches = (routePath: string, segments: string[]) => {
	const routeSegments = routePath.split("/").slice(1);
	return (
		routeSegments.length === segments.length &&
		routeSegments.every(
			(segment, index) =>
				segment === segments[index] || /^:[\w-]+$/.test(segment),
		)
	);
};

type RouterEndpoints = Parameters<typeof createRouter>[0];

const requestSegments = (basePath: string, request: Request) => {
	const pathname = new URL(request.url).pathname;
	const base = trimTrailing(basePath, "/");
	if (base && !pathname.startsWith(`${base}/`)) return null;
	const path = pathname.slice(base.length);
	if (path.length === 0 || /\/{2,}/.test(path) || path.endsWith("/")) {
		return null;
	}
	return { path, segments: path.split("/").slice(1) };
};

const matchedEndpoint = (
	endpoints: RouterEndpoints,
	basePath: string,
	request: Request,
) => {
	const target = requestSegments(basePath, request);
	if (!target) return null;
	let best: {
		path: string;
		literals: number;
		endpoint: RouterEndpoints[string];
	} | null = null;
	for (const endpoint of Object.values(endpoints)) {
		if (!endpoint.path || !routeMatches(endpoint.path, target.segments)) {
			continue;
		}
		const served = [endpoint.options.method]
			.flat()
			.some((method) => method === request.method || method === "*");
		if (!served) continue;
		const literals = endpoint.path
			.split("/")
			.filter((segment) => segment && !segment.startsWith(":")).length;
		if (!best || literals > best.literals) {
			best = { path: endpoint.path, literals, endpoint };
		}
	}
	return best;
};

const loggedRoute = (
	endpoints: RouterEndpoints,
	basePath: string,
	request: Request,
): string => {
	const best = matchedEndpoint(endpoints, basePath, request);
	return best
		? `${request.method} ${best.path}`
		: `${request.method} (unmatched route)`;
};

const methodNotAllowedResponse = (
	endpoints: RouterEndpoints,
	basePath: string,
	request: Request,
	response: Response,
): Response | null => {
	if (response.status !== 404 || response.body !== null) return null;
	const target = requestSegments(basePath, request);
	if (!target) return null;
	const { segments } = target;
	const allowed = new Set<string>();
	let bestMatch: { path: string; literals: number } | null = null;
	for (const endpoint of Object.values(endpoints)) {
		if (!endpoint.path || endpoint.options.metadata?.SERVER_ONLY) continue;
		if (!routeMatches(endpoint.path, segments)) continue;
		const literals = endpoint.path
			.split("/")
			.filter((segment) => segment && !segment.startsWith(":")).length;
		if (!bestMatch || literals > bestMatch.literals) {
			bestMatch = { path: endpoint.path, literals };
		}
		for (const method of [endpoint.options.method].flat()) {
			if (method !== "*") allowed.add(method);
		}
	}
	if (allowed.size === 0 || allowed.has(request.method)) return null;
	const allow = [...allowed].sort().join(", ");
	const error = new ApiError(
		`${request.method} is not allowed on ${bestMatch?.path ?? "(unmatched route)"}. Allowed methods: ${allow}.`,
		"METHOD_NOT_ALLOWED",
		405,
	);
	error.headers = { Allow: allow };
	const { body, status, headers } = errorResponse(error, requestIdFor(request));
	return Response.json(body, { status, headers });
};

export type ServerOnlyRouting = "all" | "documented";

export const withServerOnlyRouted = (
	endpoints: RouterEndpoints,
	scope: ServerOnlyRouting,
): RouterEndpoints =>
	Object.fromEntries(
		Object.entries(endpoints).map(([key, endpoint]) => {
			const metadata = endpoint.options.metadata;
			if (
				!metadata?.SERVER_ONLY ||
				(scope === "documented" && isHiddenFromReference(metadata))
			) {
				return [key, endpoint];
			}
			return [
				key,
				Object.assign(
					(inputCtx: Parameters<typeof endpoint>[0]) => endpoint(inputCtx),
					{
						path: endpoint.path,
						options: {
							...endpoint.options,
							metadata: { ...metadata, SERVER_ONLY: false },
						},
					},
				),
			];
		}),
	);

const mountInbound = (
	endpoints: RouterEndpoints,
	payments: PaymentMethodRouter,
	scope: { testClock: boolean },
): RouterEndpoints =>
	Object.fromEntries(
		Object.entries(endpoints).filter(
			([, endpoint]) =>
				endpoint.options.metadata?.inbound !== true ||
				[endpoint.options.method]
					.flat()
					.some(
						(method) =>
							endpoint.path !== undefined &&
							payments.byInboundPath(method, endpoint.path, scope) !== null,
					),
		),
	);

export const router = <O extends SenlyOptions>(
	ctx: PaymentContext<O>,
	{
		routeServerOnly,
		testClock = false,
	}: { routeServerOnly?: ServerOnlyRouting; testClock?: boolean } = {},
) => {
	const flat = getRouterEndpoints(ctx);
	flat.openapiDocument = createOpenApiDocumentEndpoint(ctx);
	flat.openapi = createReferenceEndpoint(flat);
	const basePath = new URL(ctx.baseURL).pathname;
	// SAFETY: flat contains only better-call endpoints from createEndpointTree, pluginNamespaces, and the two built-in documentation endpoints.
	const flatEndpoints = flat as RouterEndpoints;
	const declared = routeServerOnly
		? withServerOnlyRouted(flatEndpoints, routeServerOnly)
		: flatEndpoints;
	const payments = ctx.paymentRegistry.router();
	const endpoints = mountInbound(declared, payments, {
		testClock,
	});

	return createRouter(endpoints, {
		routerContext: ctx,
		openapi: { disabled: true },
		basePath,
		routerMiddleware: [],
		allowedMediaTypes: ["application/json"],
		onResponse: (response, request) =>
			withPublicNoStore(
				withRequestIdHeader(
					methodNotAllowedResponse(declared, basePath, request, response) ??
						response,
					requestIdFor(request),
				),
				request,
				basePath,
			),
		onError: (thrown, request) => {
			const requestId = requestIdFor(request);
			const matched = matchedEndpoint(endpoints, basePath, request);
			const isPublicRoute = matched?.endpoint.options.metadata?.public === true;
			const response = errorResponse(thrown, requestId, {
				omitGuidance: isPublicRoute,
				paymentRegistry: ctx.paymentRegistry,
				inboundErrors: matched?.endpoint.options.metadata?.inbound
					? payments.byInboundPath(request.method, matched.path, { testClock })
							?.adapter.errors
					: undefined,
			});
			const route = loggedRoute(endpoints, basePath, request);
			if (response.refusal) {
				logPersistenceRefusal(ctx.logger, route, requestId, response.refusal);
			}
			if (response.unexpected) {
				try {
					ctx.logger.error(response.unexpected, {
						request_id: requestId,
						route,
					});
				} catch {
					// A failing logger must not replace the 500 envelope with a thrown error.
				}
			}
			return withPublicNoStore(
				Response.json(response.body, {
					status: response.status,
					headers: response.headers,
				}),
				request,
				basePath,
			);
		},
	});
};

type EndpointHandler<
	Path extends string,
	Options extends EndpointOptions,
	R,
> = (
	context: EndpointContext<Path, Options, PaymentRequestContext>,
) => Promise<R>;

type PaymentEndpointOptions = EndpointOptions & { params?: z.ZodTypeAny };

type WithListURL<R> = R extends { object: "list" } ? R & { url: string } : R;

export function createPaymentEndpoint<
	Path extends string,
	Options extends PaymentEndpointOptions,
	R,
>(
	path: Path,
	options: Options,
	handler: EndpointHandler<Path, Options, R>,
): StrictEndpoint<Path, Options, WithListURL<R>>;

export function createPaymentEndpoint<
	Path extends string,
	Opts extends PaymentEndpointOptions,
	R,
>(path: Path, options: Opts, handler: EndpointHandler<Path, Opts, R>) {
	const runtimeEndpointOptions = buildRuntimeEndpointOptions(options);
	const runtimeOptions = {
		...runtimeEndpointOptions,
		metadata: {
			...runtimeEndpointOptions.metadata,
			SERVER_ONLY: runtimeEndpointOptions.metadata?.public !== true,
		},
		use: [
			createMiddleware(async (ctx) => {
				if (ctx.request) recordRoute(path, ctx.params);
			}),
			...(runtimeEndpointOptions.use ?? []),
		],
		onValidationError: rejectRouterValidation,
	};
	const versioned = hasVersionedInputs(options);
	const runHandler = async (
		ctx: EndpointContext<Path, Opts, PaymentRequestContext>,
	) => {
		if (versioned) {
			const parsed = parseVersionedInputs(
				options,
				ctx.context.options!.version!,
				ctx,
			);
			const runtimeCtx: { body: unknown; query: unknown } = ctx;
			if ("body" in parsed) runtimeCtx.body = parsed.body;
			if ("query" in parsed) runtimeCtx.query = parsed.query;
		}

		try {
			if (options.params) {
				const paramsSchema = resolveSchemaValueForVersion(
					ctx.context.options!.version!,
					options.params,
				);
				if (paramsSchema instanceof z.ZodType) {
					const runtimeParams: { params: unknown } = ctx;
					runtimeParams.params = parseVersionedInput(
						"path",
						paramsSchema,
						ctx.params,
					);
				}
			}

			// Direct better-call invocations discard the JSON response options.
			// Capture the status while both direct and HTTP calls still have it.
			let jsonStatus: number | undefined;
			let explicitStatus: number | undefined;
			const { json, setStatus } = ctx;
			ctx.json = (body, init) => {
				jsonStatus = init?.status;
				return json(body, init);
			};
			ctx.setStatus = (status) => {
				explicitStatus = status;
				setStatus(status);
			};

			const endpointContext: PaymentEndpointContext = {
				context: ctx.context,
				path: ctx.path,
				request: ctx.request,
				headers: ctx.headers,
				setHeader: ctx.setHeader,
				setStatus: ctx.setStatus,
				getHeader: ctx.getHeader,
				getCookie: ctx.getCookie,
				getSignedCookie: ctx.getSignedCookie,
				setCookie: ctx.setCookie,
				setSignedCookie: ctx.setSignedCookie,
				redirect: ctx.redirect,
				json: ctx.json,
				error: ctx.error,
			};
			const result = await runWithEndpointContext(endpointContext, () =>
				handler(ctx),
			);

			if (result instanceof Response) {
				return result;
			}

			const isJsonFlagged =
				result instanceof Object &&
				"_flag" in result &&
				result._flag === "json" &&
				"body" in result;
			const payload: unknown = isJsonFlagged ? result.body : result;
			if (
				payload instanceof Object &&
				"object" in payload &&
				payload.object === "list"
			) {
				const basePath = (
					URL.canParse(ctx.context.baseURL)
						? new URL(ctx.context.baseURL).pathname
						: (ctx.context.options?.basePath ?? "")
				).replace(/\/$/, "");
				const paramsMap = new Map<string, string>();
				if (ctx.params instanceof Object) {
					for (const [key, value] of Object.entries(ctx.params)) {
						const parsedParam = z.string().safeParse(value);
						if (parsedParam.success) {
							paramsMap.set(key, parsedParam.data);
						}
					}
				}
				const listUrl = `${basePath}${ctx.path.replace(
					/:(\w+)/g,
					(segment, name: string) => {
						const paramValue = paramsMap.get(name);
						return paramValue !== undefined
							? encodeURIComponent(paramValue)
							: segment;
					},
				)}`;
				Object.assign(payload, { url: listUrl });
			}

			const responseSchema = resolveResponseSchemaForVersion(
				ctx.context.options!.version!,
				options,
				explicitStatus ?? jsonStatus ?? 200,
			);

			if (responseSchema instanceof z.ZodType) {
				const parsed = responseSchema.parse(payload);
				return isJsonFlagged ? { ...result, body: parsed } : parsed;
			}

			return result;
		} catch (error) {
			throw new EndpointError(error, {
				path,
				method: ctx.request?.method,
				body: toErrorContext(ctx.body),
				requestId: ctx.context.requestId,
			});
		}
	};

	return createEndpointWithOptions(path, runtimeOptions, runHandler);
}

export type PaymentEndpoint<
	Path extends string,
	Opts extends EndpointOptions,
	R,
> = ReturnType<typeof createPaymentEndpoint<Path, Opts, R>>;
export type PaymentMiddleware = ReturnType<typeof createPaymentMiddleware>;
