import { benefitFulfillmentLifecycle } from "./benefit_fulfillment/benefit_fulfillment.transition.machine";
import { benefitGrantLifecycle } from "./benefit_grant/benefit_grant.transition.machine";
import { checkoutSessionLifecycle } from "./checkout_session/checkout_session.transition.machine";
import { invoiceLifecycle } from "./invoice/invoice.transition.machine";
import { paymentIntentLifecycle } from "./payment_intent/payment_intent.transition.machine";
import { refundLifecycle } from "./refund/refund.transition.machine";
import { subscriptionLifecycle } from "./subscription/subscription.transition.machine";

/** Every resource lifecycle, keyed by resource; each lifecycle's `name` is its public label. */
export const lifecycles = {
	payment_intent: paymentIntentLifecycle,
	invoice: invoiceLifecycle,
	subscription: subscriptionLifecycle,
	refund: refundLifecycle,
	checkout_session: checkoutSessionLifecycle,
	benefit_grant: benefitGrantLifecycle,
	benefit_fulfillment: benefitFulfillmentLifecycle,
} as const;
