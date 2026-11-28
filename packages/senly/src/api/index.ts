import { ApiError, EndpointError } from "@senly/errors";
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
import type { PaymentContext, PaymentRequestContext } from "../types/context";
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
import { listEmailDeliveries } from "./routes/email-deliveries";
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
	receiveDarajaCallback,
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
	receiveDarajaC2BConfirmation,
	receiveDarajaC2BValidation,
} from "./routes/providers/daraja-c2b";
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

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null;
};

export const toCallError = (thrown: unknown): unknown => {
	const error = thrown instanceof EndpointError ? thrown.cause : thrown;
	if (error instanceof StoredErrorResponse) return error;

	const persistenceError = createPersistenceApiError(thrown);
	if (persistenceError) return persistenceError;

	const unavailable = createUnavailableApiError(thrown);
	if (unavailable) return unavailable;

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
		if ("safeParse" in (bodySchema as object)) {
			parsed.body = parseVersionedInput(
				"body",
				bodySchema as z.ZodTypeAny,
				input.body,
			);
		}
	}

	if (options.query) {
		const querySchema = resolveSchemaValueForVersion(version, options.query);
		if ("safeParse" in (querySchema as object)) {
			parsed.query = parseVersionedInput(
				"query",
				querySchema as z.ZodTypeAny,
				input.query,
			);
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

export const createEndpointTree = (rateLimiters: RateLimiters) => {
	return {
		agents: {
			identities: {
				create: createAgentIdentity(rateLimiters),
				retrieve: retrieveAgentIdentity(rateLimiters),
				update: updateAgentIdentity(rateLimiters),
				list: listAgentIdentities(rateLimiters),
			},
			policies: {
				create: createAgentAuthorizationPolicy(rateLimiters),
				retrieve: retrieveAgentAuthorizationPolicy(rateLimiters),
				update: updateAgentAuthorizationPolicy(rateLimiters),
				list: listAgentAuthorizationPolicies(rateLimiters),
			},
			quotes: {
				create: createAgentQuote(rateLimiters),
				retrieve: retrieveAgentQuote(rateLimiters),
				list: listAgentQuotes(rateLimiters),
				cancel: cancelAgentQuote(rateLimiters),
			},
			orders: {
				create: createAgentOrder(rateLimiters),
				retrieve: retrieveAgentOrder(rateLimiters),
				list: listAgentOrders(rateLimiters),
				approve: approveAgentOrder(rateLimiters),
				reject: rejectAgentOrder(rateLimiters),
				cancel: cancelAgentOrder(rateLimiters),
				listApprovals: listAgentOrderApprovals(rateLimiters),
				createCheckoutSession: createAgentOrderCheckoutSession(rateLimiters),
			},
		},
		customers: {
			create: createCustomer(rateLimiters),
			retrieve: retrieveCustomer(rateLimiters),
			update: updateCustomer(rateLimiters),
			delete: deleteCustomer(rateLimiters),
			anonymize: anonymizeCustomer(rateLimiters),
			export: exportCustomer(rateLimiters),
			list: listCustomers(rateLimiters),
			state: retrieveCustomerState(rateLimiters),
			stateByExternalId: retrieveCustomerStateByExternalId(rateLimiters),
			limitUsage: { change: changeLimitUsage(rateLimiters) },
			balanceTransactions: {
				list: listCustomerBalanceTransactions(rateLimiters),
				create: createCustomerBalanceTransaction(rateLimiters),
			},
		},
		customerBalanceTransactions: {
			retrieve: retrieveCustomerBalanceTransaction(rateLimiters),
		},
		creditNotes: {
			create: createCreditNote(rateLimiters),
			retrieve: retrieveCreditNote(rateLimiters),
			pdf: retrieveCreditNotePdf(rateLimiters),
			list: listCreditNotes(rateLimiters),
			void: voidCreditNote(rateLimiters),
			reporting: {
				set: setCreditNoteReporting(rateLimiters),
				delete: deleteCreditNoteReporting(rateLimiters),
			},
		},
		checkout: {
			sessions: {
				create: createCheckoutSession(rateLimiters),
				retrieve: retrieveCheckoutSession(rateLimiters),
				retrieveByPublicToken:
					retrieveCheckoutSessionByPublicToken(rateLimiters),
				paymentOptionsByPublicToken:
					retrieveCheckoutSessionPaymentOptionsByPublicToken(rateLimiters),
				attemptByPublicToken:
					retrieveCheckoutSessionAttemptByPublicToken(rateLimiters),
				reportTransactionByPublicToken:
					reportCheckoutSessionTransactionByPublicToken(rateLimiters),
				payByPublicToken: payCheckoutSessionByPublicToken(rateLimiters),
				switchCurrencyByPublicToken:
					switchCheckoutSessionCurrencyByPublicToken(rateLimiters),
				applyDiscountByPublicToken:
					applyCheckoutSessionDiscountByPublicToken(rateLimiters),
				list: listCheckoutSessions(rateLimiters),
				expire: expireCheckoutSession(rateLimiters),
				listLineItems: listCheckoutSessionLineItems(rateLimiters),
			},
		},
		products: {
			create: createProduct(rateLimiters),
			retrieve: retrieveProduct(rateLimiters),
			update: updateProduct(rateLimiters),
			delete: deleteProduct(rateLimiters),
			list: listProducts(rateLimiters),
			benefits: {
				attach: attachProductBenefit(rateLimiters),
				detach: detachProductBenefit(rateLimiters),
				list: listProductBenefits(rateLimiters),
			},
		},
		benefits: {
			create: createBenefit(rateLimiters),
			retrieve: retrieveBenefit(rateLimiters),
			update: updateBenefit(rateLimiters),
			delete: deleteBenefit(rateLimiters),
			list: listBenefits(rateLimiters),
			files: {
				upload: uploadBenefitFile(rateLimiters),
				list: listBenefitFiles(rateLimiters),
				delete: deleteBenefitFile(rateLimiters),
			},
		},
		benefitGrants: {
			list: listBenefitGrants(rateLimiters),
			retrieve: retrieveBenefitGrant(rateLimiters),
			create: createBenefitGrant(rateLimiters),
			revoke: revokeBenefitGrant(rateLimiters),
		},
		benefitsPortal: {
			retrieve: retrieveBenefitPortal(rateLimiters),
			fileDownload: retrieveBenefitPortalFileDownload(rateLimiters),
			sessions: {
				create: createBenefitPortalSession(rateLimiters),
				revoke: revokeBenefitPortalSession(rateLimiters),
			},
		},
		customerPortal: {
			sessions: {
				create: createCustomerPortalSession(rateLimiters),
				list: listCustomerPortalSessions(rateLimiters),
				retrieve: retrieveCustomerPortalSession(rateLimiters),
				revoke: revokeCustomerPortalSession(rateLimiters),
				revokeAll: revokeAllCustomerPortalSessions(rateLimiters),
			},
			retrieve: retrieveCustomerPortal(rateLimiters),
			invoices: {
				list: listCustomerPortalInvoices(rateLimiters),
				pay: payCustomerPortalInvoice(rateLimiters),
				pdf: retrieveCustomerPortalInvoicePdf(rateLimiters),
			},
			subscriptions: {
				list: listCustomerPortalSubscriptions(rateLimiters),
				cancel: cancelCustomerPortalSubscription(rateLimiters),
				resume: resumeCustomerPortalSubscription(rateLimiters),
			},
			paymentMethods: {
				list: listCustomerPortalPaymentMethods(rateLimiters),
				create: createCustomerPortalPaymentMethod(rateLimiters),
				setDefault: setCustomerPortalDefaultPaymentMethod(rateLimiters),
			},
			usage: listCustomerPortalUsage(rateLimiters),
		},
		licenseKeys: {
			validate: validateLicenseKey(rateLimiters),
			retrieve: retrieveLicenseKey(rateLimiters),
			list: listLicenseKeys(rateLimiters),
			update: updateLicenseKey(rateLimiters),
			reissue: reissueLicenseKey(rateLimiters),
			listActivations: listLicenseKeyActivations(rateLimiters),
			deactivateActivation: deactivateLicenseKeyActivation(rateLimiters),
		},
		discounts: {
			create: createDiscount(rateLimiters),
			retrieve: retrieveDiscount(rateLimiters),
			update: updateDiscount(rateLimiters),
			delete: deleteDiscount(rateLimiters),
			list: listDiscounts(rateLimiters),
			createCodes: createDiscountCodes(rateLimiters),
			listCodes: listDiscountCodes(rateLimiters),
			listRedemptions: listDiscountRedemptions(rateLimiters),
		},
		subscriptions: {
			create: createSubscription(rateLimiters),
			retrieve: retrieveSubscription(rateLimiters),
			update: updateSubscription(rateLimiters),
			cancel: cancelSubscription(rateLimiters),
			pause: pauseSubscription(rateLimiters),
			resume: resumeSubscription(rateLimiters),
			list: listSubscriptions(rateLimiters),
			entitlementOverrides: {
				set: setEntitlementOverride(rateLimiters),
				list: listEntitlementOverrides(rateLimiters),
				delete: deleteEntitlementOverride(rateLimiters),
			},
		},
		subscriptionItems: {
			create: createSubscriptionItem(rateLimiters),
			retrieve: retrieveSubscriptionItem(rateLimiters),
			update: updateSubscriptionItem(rateLimiters),
			delete: deleteSubscriptionItem(rateLimiters),
			list: listSubscriptionItems(rateLimiters),
			seats: {
				assign: assignSubscriptionSeat(rateLimiters),
				revoke: revokeSubscriptionSeat(rateLimiters),
				list: listSubscriptionSeats(rateLimiters),
			},
		},
		subscriptionSchedules: {
			create: createSubscriptionSchedule(rateLimiters),
			retrieve: retrieveSubscriptionSchedule(rateLimiters),
			list: listSubscriptionSchedules(rateLimiters),
			update: updateSubscriptionSchedule(rateLimiters),
			cancel: cancelSubscriptionSchedule(rateLimiters),
		},
		prices: {
			create: createPrice(rateLimiters),
			retrieve: retrievePrice(rateLimiters),
			update: updatePrice(rateLimiters),
			archive: archivePrice(rateLimiters),
			list: listPrices(rateLimiters),
			tiers: {
				create: createPriceTiers(rateLimiters),
				replace: replacePriceTiers(rateLimiters),
				list: listPriceTiers(rateLimiters),
				delete: deletePriceTiers(rateLimiters),
			},
		},
		paymentMethods: {
			create: createPaymentMethod(rateLimiters),
			retrieve: retrievePaymentMethod(rateLimiters),
			update: updatePaymentMethod(rateLimiters),
			attach: attachPaymentMethod(rateLimiters),
			detach: detachPaymentMethod(rateLimiters),
			delete: deletePaymentMethod(rateLimiters),
			list: listPaymentMethods(rateLimiters),
		},
		invoices: {
			create: createInvoice(rateLimiters),
			retrieve: retrieveInvoice(rateLimiters),
			pdf: retrieveInvoicePdf(rateLimiters),
			update: updateInvoice(rateLimiters),
			finalize: finalizeInvoice(rateLimiters),
			pay: payInvoice(rateLimiters),
			send: sendInvoice(rateLimiters),
			void: voidInvoice(rateLimiters),
			markUncollectible: markUncollectible(rateLimiters),
			vatBadDebtRelief: recordVatBadDebtRelief(rateLimiters),
			applyBalance: applyInvoiceBalance(rateLimiters),
			list: listInvoices(rateLimiters),
			reporting: {
				set: setInvoiceReporting(rateLimiters),
				delete: deleteInvoiceReporting(rateLimiters),
			},
		},
		invoiceItems: {
			create: createInvoiceItem(rateLimiters),
			retrieve: retrieveInvoiceItem(rateLimiters),
			update: updateInvoiceItem(rateLimiters),
			delete: deleteInvoiceItem(rateLimiters),
			list: listInvoiceItems(rateLimiters),
		},
		pay: {
			retrieve: retrievePaymentByToken(rateLimiters),
			paymentOptions: retrievePaymentOptionsByToken(rateLimiters),
			attempt: retrievePaymentAttemptByToken(rateLimiters),
			reportTransaction: reportPaymentTransactionByToken(rateLimiters),
			receipt: retrieveReceiptPdfByToken(rateLimiters),
			creditNotePdf: retrieveCreditNotePdfByToken(rateLimiters),
			initiate: initiatePaymentByToken(rateLimiters),
		},
		paymentLinks: {
			create: createPaymentLink(rateLimiters),
			retrieve: retrievePaymentLink(rateLimiters),
			update: updatePaymentLink(rateLimiters),
			list: listPaymentLinks(rateLimiters),
			retrieveByPublicToken: retrievePaymentLinkByPublicToken(rateLimiters),
			createSession: createPaymentLinkSession(rateLimiters),
		},
		paymentIntents: {
			create: createPaymentIntent(rateLimiters),
			retrieve: retrievePaymentIntent(rateLimiters),
			update: updatePaymentIntent(rateLimiters),
			list: listPaymentIntents(rateLimiters),
			confirm: confirmPaymentIntent(rateLimiters),
			cancel: cancelPaymentIntent(rateLimiters),
			callback: receiveDarajaCallback(),
			externalReversals: {
				create: createExternalReversal(rateLimiters),
			},
			reporting: {
				set: setPaymentIntentReporting(rateLimiters),
				delete: deletePaymentIntentReporting(rateLimiters),
			},
		},
		paymentReceipts: {
			list: listPaymentReceipts(rateLimiters),
			retrieve: retrievePaymentReceipt(rateLimiters),
			credit: creditPaymentReceipt(rateLimiters),
			resolve: resolvePaymentReceipt(rateLimiters),
			reassignCredit: reassignPaymentReceiptCredit(rateLimiters),
		},
		operatorApprovals: {
			list: listOperatorApprovals(rateLimiters),
			retrieve: retrieveOperatorApproval(rateLimiters),
			approve: approveOperatorApproval(rateLimiters),
			cancel: cancelOperatorApproval(rateLimiters),
		},
		refunds: {
			create: createRefund(rateLimiters),
			retrieve: retrieveRefund(rateLimiters),
			list: listRefunds(rateLimiters),
			process: processRefund(rateLimiters),
			cancel: cancelRefund(rateLimiters),
			reporting: {
				set: setRefundReporting(rateLimiters),
				delete: deleteRefundReporting(rateLimiters),
			},
		},
		x402Payments: {
			retrieve: retrieveX402Payment(rateLimiters),
			list: listX402Payments(rateLimiters),
			keep: keepX402Payment(rateLimiters),
		},
		payouts: {
			create: createPayout(rateLimiters),
			retrieve: retrievePayout(rateLimiters),
			list: listPayouts(rateLimiters),
			process: processPayout(rateLimiters),
			cancel: cancelPayout(rateLimiters),
			reporting: {
				set: setPayoutReporting(rateLimiters),
				delete: deletePayoutReporting(rateLimiters),
			},
		},
		accountBalance: requestAccountBalance(rateLimiters),
		latestAccountBalance: retrieveLatestAccountBalance(rateLimiters),
		providers: {
			daraja: {
				c2b: {
					validation: receiveDarajaC2BValidation(),
					confirmation: receiveDarajaC2BConfirmation(),
				},
			},
		},
		webhooks: {
			create: createWebhookEndpoint(rateLimiters),
			retrieve: retrieveWebhookEndpoint(rateLimiters),
			update: updateWebhookEndpoint(rateLimiters),
			delete: deleteWebhookEndpoint(rateLimiters),
			list: listWebhookEndpoints(rateLimiters),
			retrieveSecret: retrieveWebhookEndpointSecret(rateLimiters),
			rotateSecret: rotateWebhookEndpointSecret(rateLimiters),
			test: sendWebhookEndpointTest(rateLimiters),
			replayFailed: replayFailedWebhookDeliveries(rateLimiters),
		},
		webhookDeliveries: {
			retrieve: retrieveWebhookDelivery(rateLimiters),
			list: listWebhookDeliveries(rateLimiters),
			replay: replayWebhookDelivery(rateLimiters),
		},
		emailDeliveries: {
			list: listEmailDeliveries(rateLimiters),
		},
		providerCallbacks: {
			retrieve: retrieveProviderCallback(rateLimiters),
			list: listProviderCallbacks(rateLimiters),
		},
		events: {
			retrieve: retrieveEvent(rateLimiters),
			list: listEvents(rateLimiters),
			stream: streamEvents(rateLimiters),
		},
		logs: {
			stream: streamLogs(rateLimiters),
		},
		reports: {
			mrr: retrieveMrrReport(rateLimiters),
			churn: retrieveChurnReport(rateLimiters),
			revenue: retrieveRevenueReport(rateLimiters),
			usageRevenue: retrieveUsageRevenueReport(rateLimiters),
			exportMrr: exportMrrReport(rateLimiters),
			exportChurn: exportChurnReport(rateLimiters),
			exportRevenue: exportRevenueReport(rateLimiters),
			exportUsageRevenue: exportUsageRevenueReport(rateLimiters),
		},
		ledgerEntries: {
			list: listLedgerEntries(rateLimiters),
			export: exportLedgerEntries(rateLimiters),
		},
		ledgerBalances: {
			retrieve: retrieveLedgerBalances(rateLimiters),
		},
		ledgerFindings: {
			list: listLedgerFindings(rateLimiters),
		},
		usageRecords: {
			create: createUsageRecord(rateLimiters),
			retrieve: retrieveUsageRecord(rateLimiters),
			cancel: cancelUsageRecord(rateLimiters),
			list: listUsageRecords(rateLimiters),
		},
		meters: {
			create: createMeter(rateLimiters),
			retrieve: retrieveMeter(rateLimiters),
			update: updateMeter(rateLimiters),
			list: listMeters(rateLimiters),
			usage: getMeterUsage(rateLimiters),
			rebuildUsage: rebuildMeterUsage(rateLimiters),
		},
		meterEvents: {
			create: createMeterEvent(rateLimiters),
			batch: createMeterEventBatch(rateLimiters),
			retrieve: retrieveMeterEvent(rateLimiters),
			list: listMeterEvents(rateLimiters),
			cancel: cancelMeterEvent(rateLimiters),
		},
		usageAlerts: {
			create: createUsageAlert(rateLimiters),
			retrieve: retrieveUsageAlert(rateLimiters),
			update: updateUsageAlert(rateLimiters),
			list: listUsageAlerts(rateLimiters),
			delete: deleteUsageAlert(rateLimiters),
		},
		testClocks: {
			create: createTestClock(rateLimiters),
			list: listTestClocks(rateLimiters),
			retrieve: retrieveTestClock(rateLimiters),
			delete: deleteTestClock(rateLimiters),
			advance: advanceTestClock(rateLimiters),
			queueOutcomes: queueTestClockOutcomes(rateLimiters),
			simulateTransfer: simulateTestClockTransfer(rateLimiters),
		},
	} as const;
};

export type SenlyEndpointTree = ReturnType<typeof createEndpointTree>;

const flattenEndpoints = (
	obj: Record<string, unknown>,
	prefix = "",
): Record<string, unknown> => {
	const result: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(obj)) {
		const flatKey = prefix ? `${prefix}.${key}` : key;

		if (typeof value === "object" && value !== null && !("path" in value)) {
			Object.assign(
				result,
				flattenEndpoints(value as Record<string, unknown>, flatKey),
			);
		} else {
			result[flatKey] = value;
		}
	}

	return result;
};

export const getEndpoints = <O extends SenlyOptions>(
	ctx: Awaitable<PaymentContext<O>> | (() => Promise<PaymentContext<O>>),
	rateLimiters: RateLimiters,
) => {
	const endpoints = createEndpointTree(rateLimiters);
	const api = toPaymentEndpoints(
		endpoints,
		// SAFETY: Options only narrows the caller's option types, which the wrapped endpoints never read.
		ctx as unknown as
			| Awaitable<PaymentContext>
			| (() => Promise<PaymentContext>),
	);

	return { api: api as typeof endpoints, flat: flattenEndpoints(endpoints) };
};

export const getRouterEndpoints = <O extends SenlyOptions>(
	ctx: PaymentContext<O>,
): Record<string, unknown> =>
	flattenEndpoints({
		...createEndpointTree(createRateLimiters(ctx.options)),
		...ctx.pluginNamespaces,
	});

const REFERENCE_PAGE = {
	title: "Senly API",
	description: "Senly API Description",
	theme: "dark",
};

const createReferenceEndpoint = (flat: Record<string, unknown>) => {
	const documented = Object.fromEntries(
		Object.entries(flat).filter(([, endpoint]) => {
			const options =
				typeof endpoint === "function" && "options" in endpoint
					? endpoint.options
					: null;
			return !(isRecord(options) && isHiddenFromReference(options.metadata));
		}),
	) as Parameters<typeof generator>[0];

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
	const base = basePath === "/" ? "" : basePath.replace(/\/+$/, "");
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
	flat.openapi = createReferenceEndpoint(flat);
	const basePath = new URL(ctx.baseURL).pathname;
	const declared = routeServerOnly
		? withServerOnlyRouted(flat as RouterEndpoints, routeServerOnly)
		: (flat as RouterEndpoints);
	const endpoints = mountInbound(declared, ctx.paymentRegistry.router(), {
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
				const runtimeParams: { params: unknown } = ctx;
				runtimeParams.params = parseVersionedInput(
					"path",
					paramsSchema as z.ZodTypeAny,
					ctx.params,
				);
			}

			const result = await runWithEndpointContext(
				ctx as unknown as Parameters<typeof runWithEndpointContext>[0],
				() => handler(ctx),
			);

			if (result instanceof Response) {
				return result;
			}

			const payload =
				isRecord(result) && result._flag === "json" && "body" in result
					? result.body
					: result;
			if (isRecord(payload) && payload.object === "list") {
				const basePath = (
					URL.canParse(ctx.context.baseURL)
						? new URL(ctx.context.baseURL).pathname
						: (ctx.context.options?.basePath ?? "")
				).replace(/\/$/, "");
				const params: Record<string, unknown> = isRecord(ctx.params)
					? ctx.params
					: {};
				payload.url = `${basePath}${ctx.path.replace(
					/:(\w+)/g,
					(segment, name: string) =>
						typeof params[name] === "string"
							? encodeURIComponent(params[name])
							: segment,
				)}`;
			}

			const responseSchema = resolveResponseSchemaForVersion(
				ctx.context.options!.version!,
				options,
			);

			if (responseSchema && "parse" in (responseSchema as object)) {
				const parsed = (responseSchema as z.ZodTypeAny).parse(payload);
				return payload === result ? parsed : { ...result, body: parsed };
			}

			return result;
		} catch (error) {
			throw new EndpointError(error, {
				path,
				method: ctx.request?.method,
				body: isRecord(ctx.body) ? ctx.body : undefined,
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
