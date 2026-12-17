import { SERVED_PAYMENT_ERROR_CODES } from "@senly/errors";
import { ENVELOPE_ERROR_TYPES } from "@senly/errors/types";
import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import {
	agentAuthorizationPolicyResponseSchema,
	agentIdentityResponseSchema,
	agentOrderApprovalResponseSchema,
	agentOrderResponseSchema,
	agentQuoteResponseSchema,
} from "../agent-commerce.schema";
import { creditNoteResponseSchema } from "../credit-note.schema";
import { customerBalanceTransactionResponseSchema } from "../customer-balance-transaction.schema";
import { customerResponseSchema } from "../customer.schema";
import { discountRedemptionResponseSchema } from "../discount-redemption.schema";
import { discountResponseSchema } from "../discount.schema";
import { invoiceResponseSchema } from "../invoice.schema";
import { operatorApprovalResponseSchema } from "../operator-approval.schema";
import {
	agentGuidanceSchema,
	paymentAttemptResponseSchema,
	paymentIntentResponseSchema,
} from "../payment-intent.schema";
import { paymentMethodResponseSchema } from "../payment-method.schema";
import { paymentReceiptResponseSchema } from "../payment-receipt.schema";
import {
	accountBalanceAccountSchema,
	payoutResponseSchema,
} from "../payout.schema";
import { refundResponseSchema } from "../refund.schema";
import { x402PaymentResponseSchema } from "../x402-payment.schema";
import { deletedSchema, previousAttributesSchema } from "./shared";

const paymentErrorSchema = z.object({
	type: z.enum(ENVELOPE_ERROR_TYPES),
	code: z.enum(SERVED_PAYMENT_ERROR_CODES),
	message: z.string(),
	action: z.string(),
	agent: agentGuidanceSchema,
	url: z.string(),
	provider_code: z.string().nullable(),
	timestamp: z.string(),
	details: z.object({ field: z.string() }).optional(),
});

const accountBalanceSchema = z.object({
	object: z.literal("account_balance"),
	app: z.string().min(1),
	read_at: z.number(),
	completed_at: z.number().nullable(),
	accounts: z.array(accountBalanceAccountSchema),
});

export const paymentsEventDataSchemas = {
	[EventsEnum.AGENT_IDENTITY_CREATED]: z.object({
		agent_identity: agentIdentityResponseSchema,
	}),
	[EventsEnum.AGENT_IDENTITY_UPDATED]: z.object({
		agent_identity: agentIdentityResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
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
	[EventsEnum.CUSTOMER_STATE_CHANGED]: z.object({
		customer_id: z.string(),
		version: z.number(),
	}),
	[EventsEnum.CUSTOMER_DELETED]: z.object({
		customer: deletedSchema("customer"),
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
	[EventsEnum.DISCOUNT_DELETED]: z.object({
		discount: deletedSchema("discount"),
	}),
	[EventsEnum.DISCOUNT_REDEEMED]: z.object({
		discount: discountResponseSchema,
		discount_redemption: discountRedemptionResponseSchema,
	}),
	[EventsEnum.DISCOUNT_EXPIRED]: z.object({ discount: discountResponseSchema }),
	[EventsEnum.DISCOUNT_MAX_USES_REACHED]: z.object({
		discount: discountResponseSchema,
	}),

	[EventsEnum.PAYMENT_METHOD_CREATED]: z.object({
		payment_method: paymentMethodResponseSchema,
	}),
	[EventsEnum.PAYMENT_METHOD_UPDATED]: z.object({
		payment_method: paymentMethodResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.PAYMENT_METHOD_DELETED]: z.object({
		payment_method: deletedSchema("payment_method"),
	}),
	[EventsEnum.PAYMENT_METHOD_ATTACHED]: z.object({
		payment_method: paymentMethodResponseSchema,
	}),
	[EventsEnum.PAYMENT_METHOD_DETACHED]: z.object({
		payment_method: paymentMethodResponseSchema,
	}),

	[EventsEnum.PAYMENT_RECEIPT_DETECTED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_HELD]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_SETTLED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_NEEDS_REVIEW]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
		review_reason: z.string().nullable(),
	}),
	[EventsEnum.PAYMENT_RECEIPT_DROPPED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_UNMATCHED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_CREDITED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.PAYMENT_RECEIPT_LINKED]: z.object({
		payment_receipt: paymentReceiptResponseSchema,
	}),
	[EventsEnum.X402_PAYMENT_UNDELIVERED]: z.object({
		x402_payment: x402PaymentResponseSchema,
	}),
	[EventsEnum.X402_PAYMENT_DELIVERY_LOST]: z.object({
		x402_payment: x402PaymentResponseSchema,
	}),
	[EventsEnum.PROVIDER_NETWORK_UNHEALTHY]: z.object({
		provider: z.string(),
		network: z.string(),
		code: z.string().nullable(),
		checked_at: z.number(),
		outage_started_at: z.number(),
	}),
	[EventsEnum.PROVIDER_NETWORK_RECOVERED]: z.object({
		provider: z.string(),
		network: z.string(),
		checked_at: z.number(),
		healthy_since: z.number(),
		outage_started_at: z.number().nullable(),
		outage_duration_ms: z.number(),
	}),
	[EventsEnum.PROVIDER_ACCOUNT_CHANGED]: z.object({
		provider: z.string(),
		network: z.string(),
		slug: z.string(),
		previous_account: z.string().nullable(),
		new_account: z.string(),
		actor: z.string(),
		accepted_at: z.number(),
	}),
	[EventsEnum.OPERATOR_APPROVAL_CREATED]: z.object({
		operator_approval: operatorApprovalResponseSchema,
	}),
	[EventsEnum.OPERATOR_APPROVAL_APPROVED]: z.object({
		operator_approval: operatorApprovalResponseSchema,
	}),
	[EventsEnum.OPERATOR_APPROVAL_CANCELED]: z.object({
		operator_approval: operatorApprovalResponseSchema,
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
	[EventsEnum.PAYMENT_INTENT_REQUIRES_RECONCILIATION]: z.object({
		payment_intent_id: z.string(),
		receipt_number: z.string(),
		holder_payment_intent_id: z.string(),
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
	[EventsEnum.ACCOUNT_BALANCE_UPDATED]: z.object({
		account_balance: accountBalanceSchema,
	}),
} satisfies { [K in EventsEnum]?: z.ZodType };
