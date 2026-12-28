import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import { agentOrderApprovalResponseSchema } from "../../../2026-11-26/api/agent-commerce.schema";
import { discountRedemptionResponseSchema } from "../../../2026-11-26/api/discount-redemption.schema";
import * as previous from "../../../2026-11-26/api/event-data/payments";
import { previousAttributesSchema } from "../../../2026-11-26/api/event-data/shared";
import {
	agentAuthorizationPolicyResponseSchema,
	agentOrderResponseSchema,
	agentQuoteResponseSchema,
} from "../agent-commerce.schema";
import { creditNoteResponseSchema } from "../credit-note.schema";
import { customerBalanceTransactionResponseSchema } from "../customer-balance-transaction.schema";
import { customerResponseSchema } from "../customer.schema";
import { discountResponseSchema } from "../discount.schema";
import { invoiceResponseSchema } from "../invoice.schema";
import {
	paymentAttemptResponseSchema,
	paymentIntentResponseSchema,
} from "../payment-intent.schema";
import { payoutResponseSchema } from "../payout.schema";
import { refundResponseSchema } from "../refund.schema";
import { x402PaymentResponseSchema } from "../x402-payment.schema";

const paymentErrorSchema = previous.paymentsEventDataSchemas[
	EventsEnum.PAYMENT_INTENT_FAILED
].shape.error.extend({ code: z.string().min(1) });

export const paymentsEventDataSchemas = {
	...previous.paymentsEventDataSchemas,
	[EventsEnum.AGENT_AUTHORIZATION_POLICY_CREATED]: z.object({
		agent_authorization_policy: agentAuthorizationPolicyResponseSchema,
	}),
	[EventsEnum.AGENT_AUTHORIZATION_POLICY_UPDATED]: z.object({
		agent_authorization_policy: agentAuthorizationPolicyResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.AGENT_QUOTE_CREATED]: z.object({
		agent_quote: agentQuoteResponseSchema,
	}),
	[EventsEnum.AGENT_QUOTE_UPDATED]: z.object({
		agent_quote: agentQuoteResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.AGENT_ORDER_CREATED]: z.object({
		agent_order: agentOrderResponseSchema,
	}),
	[EventsEnum.AGENT_ORDER_UPDATED]: z.object({
		agent_order: agentOrderResponseSchema,
		approval: agentOrderApprovalResponseSchema.optional(),
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.CUSTOMER_CREATED]: z.object({ customer: customerResponseSchema }),
	[EventsEnum.CUSTOMER_UPDATED]: z.object({
		customer: customerResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED]: z.object({
		customer_balance_transaction: customerBalanceTransactionResponseSchema,
	}),
	[EventsEnum.CREDIT_NOTE_CREATED]: z.object({
		credit_note: creditNoteResponseSchema,
		invoice: invoiceResponseSchema,
	}),
	[EventsEnum.CREDIT_NOTE_VOIDED]: z.object({
		credit_note: creditNoteResponseSchema,
		invoice: invoiceResponseSchema,
	}),
	[EventsEnum.DISCOUNT_CREATED]: z.object({ discount: discountResponseSchema }),
	[EventsEnum.DISCOUNT_UPDATED]: z.object({
		discount: discountResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.DISCOUNT_REDEEMED]: z.object({
		discount: discountResponseSchema,
		discount_redemption: discountRedemptionResponseSchema,
	}),
	[EventsEnum.DISCOUNT_EXPIRED]: z.object({ discount: discountResponseSchema }),
	[EventsEnum.DISCOUNT_MAX_USES_REACHED]: z.object({
		discount: discountResponseSchema,
	}),
	[EventsEnum.X402_PAYMENT_UNDELIVERED]: z.object({
		x402_payment: x402PaymentResponseSchema,
	}),
	[EventsEnum.X402_PAYMENT_DELIVERY_LOST]: z.object({
		x402_payment: x402PaymentResponseSchema,
	}),
	[EventsEnum.PAYMENT_ATTEMPT_CREATED]: z.object({
		payment_attempt: paymentAttemptResponseSchema,
	}),
	[EventsEnum.PAYMENT_ATTEMPT_SUCCEEDED]: z.object({
		payment_attempt: paymentAttemptResponseSchema,
	}),
	[EventsEnum.PAYMENT_ATTEMPT_FAILED]: z.object({
		payment_attempt: paymentAttemptResponseSchema,
		error: paymentErrorSchema.nullable().optional(),
	}),
	[EventsEnum.PAYMENT_ATTEMPT_SUPERSEDED]: z.object({
		payment_attempt: paymentAttemptResponseSchema,
	}),
	[EventsEnum.PAYMENT_INTENT_CREATED]: z.object({
		payment_intent: paymentIntentResponseSchema,
	}),
	[EventsEnum.PAYMENT_INTENT_UPDATED]: z.object({
		payment_intent: paymentIntentResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.PAYMENT_INTENT_SUCCEEDED]: z.object({
		payment_intent: paymentIntentResponseSchema,
	}),
	[EventsEnum.PAYMENT_INTENT_FAILED]: z.object({
		payment_intent: paymentIntentResponseSchema,
		error: paymentErrorSchema,
	}),
	[EventsEnum.PAYMENT_INTENT_CANCELED]: z.object({
		payment_intent: paymentIntentResponseSchema,
	}),
	[EventsEnum.REFUND_CREATED]: z.object({ refund: refundResponseSchema }),
	[EventsEnum.REFUND_PROCESSING]: z.object({
		refund: refundResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.REFUND_SUCCEEDED]: z.object({ refund: refundResponseSchema }),
	[EventsEnum.REFUND_FAILED]: z.object({
		refund: refundResponseSchema,
		error: paymentErrorSchema,
	}),
	[EventsEnum.REFUND_CANCELED]: z.object({ refund: refundResponseSchema }),
	[EventsEnum.REFUND_REVIEW_REQUIRED]: z.object({
		refund: refundResponseSchema,
		review: z.object({
			reason: z.string(),
			refund_amount: z.number(),
			refundable_amount: z.number(),
		}),
	}),
	[EventsEnum.PAYOUT_CREATED]: z.object({ payout: payoutResponseSchema }),
	[EventsEnum.PAYOUT_PROCESSING]: z.object({
		payout: payoutResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.PAYOUT_SUCCEEDED]: z.object({ payout: payoutResponseSchema }),
	[EventsEnum.PAYOUT_FAILED]: z.object({
		payout: payoutResponseSchema,
		error: paymentErrorSchema,
	}),
	[EventsEnum.PAYOUT_CANCELED]: z.object({ payout: payoutResponseSchema }),
	[EventsEnum.PAYOUT_REVIEW_REQUIRED]: z.object({
		payout: payoutResponseSchema,
		review: z.object({
			reason: z.string(),
			payout_amount: z.number(),
			paid_amount: z.number().nullable(),
		}),
	}),
} satisfies { [K in EventsEnum]?: z.ZodType };
