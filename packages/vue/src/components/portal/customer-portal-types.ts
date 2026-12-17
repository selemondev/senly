import type {
	CustomerPortalAgentOrder as CoreCustomerPortalAgentOrder,
	CustomerPortalInvoice as CoreCustomerPortalInvoice,
	CustomerPortalInvoiceSummary as CoreCustomerPortalInvoiceSummary,
	CustomerPortalNetwork as CoreCustomerPortalNetwork,
	CustomerPortalPaymentMethod as CoreCustomerPortalPaymentMethod,
	CustomerPortalSubscription as CoreCustomerPortalSubscription,
	CustomerPortalUpcomingInvoice as CoreCustomerPortalUpcomingInvoice,
	PricingPlan as CorePricingPlan,
} from "@senly/billing-core";
import type { VNodeChild } from "vue";

export type CustomerPortalSubscription =
	CoreCustomerPortalSubscription<VNodeChild>;
export type CustomerPortalNetwork = CoreCustomerPortalNetwork<VNodeChild>;
export type CustomerPortalPaymentMethod =
	CoreCustomerPortalPaymentMethod<VNodeChild>;
export type CustomerPortalInvoice = CoreCustomerPortalInvoice<VNodeChild>;
export type CustomerPortalUpcomingInvoice =
	CoreCustomerPortalUpcomingInvoice<VNodeChild>;
export type CustomerPortalInvoiceSummary =
	CoreCustomerPortalInvoiceSummary<VNodeChild>;
export type CustomerPortalAgentOrder = CoreCustomerPortalAgentOrder<VNodeChild>;
export type CustomerPortalPlan = CorePricingPlan<VNodeChild>;
