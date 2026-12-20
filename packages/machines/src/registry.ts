import { agentIdentityLifecycle } from "./agent_identity/agent_identity.transition.machine";
import { agentOrderLifecycle } from "./agent_order/agent_order.transition.machine";
import { agentQuoteLifecycle } from "./agent_quote/agent_quote.transition.machine";
import { benefitFulfillmentLifecycle } from "./benefit_fulfillment/benefit_fulfillment.transition.machine";
import { benefitGrantLifecycle } from "./benefit_grant/benefit_grant.transition.machine";
import { checkoutSessionLifecycle } from "./checkout_session/checkout_session.transition.machine";
import { creditNoteLifecycle } from "./credit_note/credit_note.transition.machine";
import { idempotencyRecordLifecycle } from "./idempotency_record/idempotency_record.transition.machine";
import { invoiceLifecycle } from "./invoice/invoice.transition.machine";
import { licenseKeyLifecycle } from "./license_key/license_key.transition.machine";
import { migrationStepLifecycle } from "./migration_step/migration_step.transition.machine";
import { paymentAttemptLifecycle } from "./payment_attempt/payment_attempt.transition.machine";
import { paymentInstanceModeLifecycle } from "./payment_instance_mode/payment_instance_mode.transition.machine";
import { paymentIntentLifecycle } from "./payment_intent/payment_intent.transition.machine";
import { paymentMatchKeyLifecycle } from "./payment_match_key/payment_match_key.transition.machine";
import { paymentReceiptLifecycle } from "./payment_receipt/payment_receipt.transition.machine";
import { payoutLifecycle } from "./payout/payout.transition.machine";
import { providerCallbackOutcomeLifecycle } from "./provider_callback_outcome/provider_callback_outcome.transition.machine";
import { providerEventRecordLifecycle } from "./provider_event_record/provider_event_record.transition.machine";
import { providerRequestLifecycle } from "./provider_request/provider_request.transition.machine";
import { providerWatchCursorLifecycle } from "./provider_watch_cursor/provider_watch_cursor.transition.machine";
import { refundLifecycle } from "./refund/refund.transition.machine";
import { refundTransferLifecycle } from "./refund_transfer/refund_transfer.transition.machine";
import { seatLifecycle } from "./seat/seat.transition.machine";
import { subscriptionLifecycle } from "./subscription/subscription.transition.machine";
import { subscriptionScheduleLifecycle } from "./subscription_schedule/subscription_schedule.transition.machine";
import { testClockLifecycle } from "./test_clock/test_clock.transition.machine";
import { transactionLifecycle } from "./transaction/transaction.transition.machine";
import { webhookDeliveryLifecycle } from "./webhook_delivery/webhook_delivery.transition.machine";
import { x402PaymentLifecycle } from "./x402_payment/x402_payment.transition.machine";

/** Every lifecycle of a public API resource, keyed by resource; each lifecycle's `name` is its public label. */
export const lifecycles = {
	payment_intent: paymentIntentLifecycle,
	transaction: transactionLifecycle,
	refund: refundLifecycle,
	payout: payoutLifecycle,
	provider_callback_outcome: providerCallbackOutcomeLifecycle,
	invoice: invoiceLifecycle,
	credit_note: creditNoteLifecycle,
	checkout_session: checkoutSessionLifecycle,
	subscription: subscriptionLifecycle,
	subscription_schedule: subscriptionScheduleLifecycle,
	subscription_seat: seatLifecycle,
	benefit_grant: benefitGrantLifecycle,
	benefit_fulfillment: benefitFulfillmentLifecycle,
	license_key: licenseKeyLifecycle,
	agent_identity: agentIdentityLifecycle,
	agent_quote: agentQuoteLifecycle,
	agent_order: agentOrderLifecycle,
	test_clock: testClockLifecycle,
	webhook_delivery: webhookDeliveryLifecycle,
} as const;

/** Every lifecycle of an internal record that the API does not serve, keyed by record. */
export const internalLifecycles = {
	idempotency_record: idempotencyRecordLifecycle,
	payment_attempt: paymentAttemptLifecycle,
	payment_receipt: paymentReceiptLifecycle,
	payment_match_key: paymentMatchKeyLifecycle,
	migration_step: migrationStepLifecycle,
	payment_instance_mode: paymentInstanceModeLifecycle,
	provider_event_record: providerEventRecordLifecycle,
	provider_request: providerRequestLifecycle,
	provider_watch_cursor: providerWatchCursorLifecycle,
	refund_transfer: refundTransferLifecycle,
	x402_payment: x402PaymentLifecycle,
} as const;
