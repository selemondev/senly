import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { createAgentsMethods } from "@/core/db/adapters/internal/agents";
import { createAuditLogsMethods } from "@/core/db/adapters/internal/audit-logs";
import { createBenefitPortalSessionMethods } from "@/core/db/adapters/internal/benefit-portal-sessions";
import { createBenefitsMethods } from "@/core/db/adapters/internal/benefits";
import { createCheckoutSessionsMethods } from "@/core/db/adapters/internal/checkout-sessions";
import { createCustomerPortalSessionMethods } from "@/core/db/adapters/internal/customer-portal-sessions";
import { createCustomersMethods } from "@/core/db/adapters/internal/customers";
import { createDiscountCodeMethods } from "@/core/db/adapters/internal/discount-codes";
import { createDiscountsMethods } from "@/core/db/adapters/internal/discounts";
import { createEntitlementOverrideMethods } from "@/core/db/adapters/internal/entitlement-overrides";
import { createEventsMethods } from "@/core/db/adapters/internal/events";
import { createGuestCustomerMethods } from "@/core/db/adapters/internal/guest-customers";
import {
	createBaseHelpers,
	type InternalAdapterOptions,
} from "@/core/db/adapters/internal/helpers/base";
import { createDiscountsHelpers } from "@/core/db/adapters/internal/helpers/discounts";
import { createInvoicesHelpers } from "@/core/db/adapters/internal/helpers/invoices";
import { createMeterCreditsHelpers } from "@/core/db/adapters/internal/helpers/meter-credits";
import { createPaymentInstanceModeHelpers } from "@/core/db/adapters/internal/helpers/payment-instance-mode";
import { createProrationHelpers } from "@/core/db/adapters/internal/helpers/proration";
import { createSubscriptionsHelpers } from "@/core/db/adapters/internal/helpers/subscriptions";
import { createTestClocksHelpers } from "@/core/db/adapters/internal/helpers/test-clocks";
import { createUsageHelpers } from "@/core/db/adapters/internal/helpers/usage";
import { createIdempotencyMethods } from "@/core/db/adapters/internal/idempotency";
import { createInvoiceDunningMethods } from "@/core/db/adapters/internal/invoice-dunning";
import { createInvoiceExternalReferenceMethods } from "@/core/db/adapters/internal/invoice-external-references";
import { createInvoiceItemsMethods } from "@/core/db/adapters/internal/invoice-items";
import { createInvoicesMethods } from "@/core/db/adapters/internal/invoices";
import { createLedgerFindingMethods } from "@/core/db/adapters/internal/ledger-findings";
import { createLicenseKeysMethods } from "@/core/db/adapters/internal/license-key-records";
import { createLimitUsageMethods } from "@/core/db/adapters/internal/limit-usage";
import { createMeterCreditsMethods } from "@/core/db/adapters/internal/meter-credits";
import { createMetersMethods } from "@/core/db/adapters/internal/meters";
import { createNullMethods } from "@/core/db/adapters/internal/null";
import { createOperatorApprovalsMethods } from "@/core/db/adapters/internal/operator-approvals";
import { createPayerRetentionMethods } from "@/core/db/adapters/internal/payer-retention";
import { createPaymentAttemptMatchKeysMethods } from "@/core/db/adapters/internal/payment-attempt-match-keys";
import { createPaymentAttemptsMethods } from "@/core/db/adapters/internal/payment-attempts";
import { createPaymentInstanceStateMethods } from "@/core/db/adapters/internal/payment-instance-state";
import { createPaymentIntentsMethods } from "@/core/db/adapters/internal/payment-intents";
import { createPaymentMethodsMethods } from "@/core/db/adapters/internal/payment-methods";
import { createPaymentReceiptsMethods } from "@/core/db/adapters/internal/payment-receipts";
import { createPayoutMethods } from "@/core/db/adapters/internal/payouts";
import { createProductsMethods } from "@/core/db/adapters/internal/products";
import { createProviderNetworkHealthMethods } from "@/core/db/adapters/internal/provider-network-health";
import { createProviderRecordsMethods } from "@/core/db/adapters/internal/provider-records";
import { createProviderWatchCursorMethods } from "@/core/db/adapters/internal/provider-watch-cursors";
import { createRefundsMethods } from "@/core/db/adapters/internal/refunds";
import {
	buildInvoiceResponseWithLines,
	transactionResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { createSubscriptionBillingMethods } from "@/core/db/adapters/internal/subscription-billing";
import { createSubscriptionItemsMethods } from "@/core/db/adapters/internal/subscription-items";
import { createSubscriptionScheduleMethods } from "@/core/db/adapters/internal/subscription-schedules";
import { createSubscriptionStateMethods } from "@/core/db/adapters/internal/subscription-state";
import { createSubscriptionsMethods } from "@/core/db/adapters/internal/subscriptions";
import { createTestClocksMethods } from "@/core/db/adapters/internal/test-clocks";
import { createTransactionMethods } from "@/core/db/adapters/internal/transactions";
import { createUsageEventsMethods } from "@/core/db/adapters/internal/usage-events";
import { createUsageRecordsMethods } from "@/core/db/adapters/internal/usage-records";
import { createWebhookDeliveriesMethods } from "@/core/db/adapters/internal/webhook-deliveries";
import { createWebhookEndpointsMethods } from "@/core/db/adapters/internal/webhook-endpoints";
import { createX402PaymentsMethods } from "@/core/db/adapters/internal/x402-payments";
import { getAdapterOperations } from "@/core/db/hooks";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";

export type { InternalAdapterOptions };

export const createInternalAdapter = (
	adapter: DBAdapter<SenlyOptions>,
	options: InternalAdapterOptions = {},
): InternalAdapter => {
	const internalAdapter = {} as InternalAdapter;
	const base = createBaseHelpers(adapter, options, internalAdapter);
	const testClocks = createTestClocksHelpers({ ...base });
	const discounts = createDiscountsHelpers({ ...base });
	const usage = createUsageHelpers({ ...base });
	const meterCredits = createMeterCreditsHelpers({ ...base });
	const subscriptions = createSubscriptionsHelpers({ ...base });
	const invoices = createInvoicesHelpers({ ...base });
	const proration = createProrationHelpers({
		...base,
		...invoices,
		...usage,
		...discounts,
		...subscriptions,
		...meterCredits,
	});
	const paymentInstanceMode = createPaymentInstanceModeHelpers({ ...base });
	const ctx: AdapterContext = {
		...base,
		...testClocks,
		...discounts,
		...usage,
		...meterCredits,
		...subscriptions,
		...invoices,
		...proration,
		...paymentInstanceMode,
	};
	const {
		count,
		create,
		cursorPage,
		customerTestClockId,
		endOrRemoveSubscriptionItem,
		findAll,
		findMany,
		findOne,
		keysetPage,
		lockSubscription,
		remove,
		update,
		updateMany,
		usageAlerts,
	} = ctx;

	const methods: InternalAdapter = {
		...createAgentsMethods(ctx),
		...createAuditLogsMethods(ctx),
		...createBenefitsMethods(ctx),
		...createCheckoutSessionsMethods(ctx),
		...createCustomersMethods(ctx),
		...createDiscountsMethods(ctx),
		...createEventsMethods(ctx),
		...createIdempotencyMethods(ctx),
		...createInvoiceDunningMethods(ctx),
		...createInvoiceItemsMethods(ctx),
		...createInvoicesMethods(ctx),
		...createLicenseKeysMethods(ctx),
		...createMeterCreditsMethods(ctx),
		...createMetersMethods(ctx),
		...createNullMethods(ctx),
		...createOperatorApprovalsMethods(ctx),
		...createPayerRetentionMethods(ctx),
		...createPaymentAttemptMatchKeysMethods(ctx),
		...createPaymentAttemptsMethods(ctx),
		...createPaymentInstanceStateMethods(ctx),
		...createPaymentIntentsMethods(ctx),
		...createPaymentMethodsMethods(ctx),
		...createPaymentReceiptsMethods(ctx),
		...createProductsMethods(ctx),
		...createProviderNetworkHealthMethods(ctx),
		...createProviderRecordsMethods(ctx),
		...createProviderWatchCursorMethods(ctx),
		...createRefundsMethods(ctx),
		...createSubscriptionBillingMethods(ctx),
		...createSubscriptionItemsMethods(ctx),
		...createSubscriptionStateMethods(ctx),
		...createSubscriptionsMethods(ctx),
		...createTestClocksMethods(ctx),
		...createUsageEventsMethods(ctx),
		...createUsageRecordsMethods(ctx),
		...createWebhookDeliveriesMethods(ctx),
		...createWebhookEndpointsMethods(ctx),
		...createX402PaymentsMethods(ctx),
		...createCustomerPortalSessionMethods({
			create,
			cursorPage,
			findMany,
			findOne,
			update,
			updateMany,
		}),
		...createDiscountCodeMethods({
			create,
			findOne,
			findMany,
			count,
			transaction: async (fn) => await runWithTransaction(adapter, fn),
		}),
		...createGuestCustomerMethods({ update, count }),
		...createBenefitPortalSessionMethods({ create, findOne, update }),
		...createLimitUsageMethods({ create, findAll, findOne, update }),
		...usageAlerts.methods,
		...createLedgerFindingMethods({
			ops: { create, findAll, findMany, findOne, update },
		}),
		...createPayoutMethods({
			adapter,
			ops: {
				create,
				findOne,
				findMany,
				update,
				updateMany,
				sumBy: getAdapterOperations(adapter).sumBy,
			},
			customerTestClockId,
			createTimestampPair,
			now: () => realClock.now(),
			runningPaymentMode: options?.runningPaymentMode,
		}),
		...createTransactionMethods({
			ops: { create, findOne, findMany, update },
			transactionResponse,
			createTimestampPair,
		}),
		...createEntitlementOverrideMethods({
			create,
			findAll,
			findOne,
			findMany,
			update,
			remove,
		}),
		...createInvoiceExternalReferenceMethods({
			ops: { findMany, update },
			invoiceWithLines: (row) =>
				buildInvoiceResponseWithLines(
					row,
					findMany,
					options.runningPaymentMode,
				),
		}),
		...createSubscriptionScheduleMethods({
			ops: { create, findOne, findMany, update, count },
			keysetPage,
			createTimestampPair,
			lockSubscription,
			endOrRemoveSubscriptionItem,
		}),
	};

	return Object.assign(internalAdapter, methods);
};
