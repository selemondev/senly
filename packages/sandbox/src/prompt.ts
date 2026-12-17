import type {
	CallbackDelivery,
	SandboxScenario,
	StkResultName,
} from "./scenarios";
import { STK_RESULTS } from "./scenarios";

/** An amount in KES minor units (cents); Daraja's wire amounts are whole shillings. */
export interface KesAmount {
	minorUnits: number;
	currency: "KES";
}

export type SettledStatus = "completed" | "cancelled" | "timed_out" | "failed";

export type PromptStatus = "pending" | SettledStatus;

interface PromptDetails {
	checkoutRequestId: string;
	merchantRequestId: string;
	businessShortCode: string;
	phone: string;
	amount: KesAmount;
	callbackUrl: string;
	accountReference: string;
	transactionDesc: string;
	scenario: SandboxScenario | "default";
	delivery: CallbackDelivery;
	createdAt: Date;
}

export interface PendingPrompt extends PromptDetails {
	status: "pending";
	settlesWith: StkResultName;
	settlesAt: Date;
}

export interface SettledPrompt extends PromptDetails {
	status: SettledStatus;
	result: StkResultName;
	settledAt: Date;
	receipt: string | null;
}

export type Prompt = PendingPrompt | SettledPrompt;

const STATUS_OF: Record<StkResultName, SettledStatus> = {
	success: "completed",
	cancelled: "cancelled",
	no_response: "timed_out",
	insufficient_funds: "failed",
	wrong_pin: "failed",
	subscriber_locked: "failed",
	transaction_expired: "failed",
	push_failed: "failed",
};

export const settlePrompt = (
	prompt: PendingPrompt,
	result: StkResultName,
	settledAt: Date,
	receipt: string,
): SettledPrompt => {
	const {
		status: _pending,
		settlesWith: _with,
		settlesAt: _at,
		...details
	} = prompt;
	return {
		...details,
		status: STATUS_OF[result],
		result,
		settledAt,
		receipt: result === "success" ? receipt : null,
	};
};

export const WHOLE_SHILLING = 100;

export interface StkCallbackItem {
	Name: "Amount" | "MpesaReceiptNumber" | "TransactionDate" | "PhoneNumber";
	Value: string | number;
}

export interface StkCallbackBody {
	Body: {
		stkCallback: {
			MerchantRequestID: string;
			CheckoutRequestID: string;
			ResultCode: number;
			ResultDesc: string;
			CallbackMetadata?: { Item: StkCallbackItem[] };
		};
	};
}

export const stkCallbackBody = (
	prompt: SettledPrompt,
	transactionDate: string,
): StkCallbackBody => {
	const result = STK_RESULTS[prompt.result];
	return {
		Body: {
			stkCallback: {
				MerchantRequestID: prompt.merchantRequestId,
				CheckoutRequestID: prompt.checkoutRequestId,
				ResultCode: result.code,
				ResultDesc: result.description,
				...(prompt.receipt !== null && {
					CallbackMetadata: {
						Item: [
							{
								Name: "Amount",
								Value: prompt.amount.minorUnits / WHOLE_SHILLING,
							},
							{ Name: "MpesaReceiptNumber", Value: prompt.receipt },
							{ Name: "TransactionDate", Value: Number(transactionDate) },
							{ Name: "PhoneNumber", Value: Number(prompt.phone) },
						],
					},
				}),
			},
		},
	};
};

/** A prompt as the control API shows it. */
export interface PromptView {
	checkoutRequestId: string;
	merchantRequestId: string;
	businessShortCode: string;
	phone: string;
	amount: KesAmount;
	accountReference: string;
	callbackUrl: string;
	scenario: SandboxScenario | "default";
	status: PromptStatus;
	createdAt: string;
	settlesAt: string | null;
	settledAt: string | null;
	result: { code: number; description: string } | null;
	receipt: string | null;
}

export const viewPrompt = (prompt: Prompt): PromptView => ({
	checkoutRequestId: prompt.checkoutRequestId,
	merchantRequestId: prompt.merchantRequestId,
	businessShortCode: prompt.businessShortCode,
	phone: prompt.phone,
	amount: prompt.amount,
	accountReference: prompt.accountReference,
	callbackUrl: prompt.callbackUrl,
	scenario: prompt.scenario,
	status: prompt.status,
	createdAt: prompt.createdAt.toISOString(),
	settlesAt:
		prompt.status === "pending" ? prompt.settlesAt.toISOString() : null,
	settledAt:
		prompt.status === "pending" ? null : prompt.settledAt.toISOString(),
	result: prompt.status === "pending" ? null : STK_RESULTS[prompt.result],
	receipt: prompt.status === "pending" ? null : prompt.receipt,
});
