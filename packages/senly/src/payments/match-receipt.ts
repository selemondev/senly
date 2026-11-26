import type { Currency } from "@senly/shared";

import type {
	CustomerResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
} from "@/core/types/context";

export const RECEIPT_MATCH_ORDER = [
	"adapter_hint",
	"push_prompt",
	"attempt_match_key",
	"invoice_reference",
	"account_reference",
	"unmatched",
] as const;

export type ReceiptMatchStep = (typeof RECEIPT_MATCH_ORDER)[number];

export type ReceiptAdapterHint =
	| { kind: "attempt"; attemptId: string }
	| { kind: "provider_reference"; providerReference: string }
	| { kind: "payment_intent"; paymentIntentId: string }
	| { kind: "invoice"; invoiceId: string }
	| { kind: "customer"; customerId: string };

export interface ReceiptMatchInput {
	provider: string;
	network: string;
	currency?: Currency;
	adapterHint?: ReceiptAdapterHint | null;
	pushPromptReference?: string | null;
	pushPromptAttemptId?: string | null;
	resolvePushPromptIntent?: () => Promise<string | null>;
	matchKeys?: readonly string[];
	invoiceReference?: string | null;
	accountReference?: string | null;
}

export type ReceiptMatchReader = Pick<
	InternalAdapter,
	| "findPaymentAttempt"
	| "findPaymentAttemptByProviderReference"
	| "findHeldPaymentAttemptMatchKey"
	| "findPaymentIntentById"
	| "findInvoiceById"
	| "findInvoiceByNumber"
	| "findCustomerById"
	| "findCustomerByAccountReference"
>;

export type ReceiptMatch =
	| {
			matched: true;
			step: "adapter_hint";
			target: "payment_intent";
			paymentIntent: PaymentIntentResponse;
			attempt: PaymentAttemptRecord | null;
			invoice: InvoiceResponse | null;
	  }
	| {
			matched: true;
			step: "adapter_hint";
			target: "invoice";
			invoice: InvoiceResponse;
	  }
	| {
			matched: true;
			step: "adapter_hint";
			target: "customer";
			customer: CustomerResponse;
	  }
	| {
			matched: true;
			step: "push_prompt";
			target: "payment_intent";
			paymentIntent: PaymentIntentResponse;
			attempt: PaymentAttemptRecord | null;
			invoice: InvoiceResponse | null;
	  }
	| {
			matched: true;
			step: "attempt_match_key";
			target: "payment_intent";
			paymentIntent: PaymentIntentResponse;
			attempt: PaymentAttemptRecord;
			matchKey: PaymentAttemptMatchKeyRecord;
			invoice: InvoiceResponse | null;
	  }
	| {
			matched: true;
			step: "invoice_reference";
			target: "invoice";
			invoice: InvoiceResponse;
	  }
	| {
			matched: true;
			step: "account_reference";
			target: "customer";
			customer: CustomerResponse;
	  }
	| {
			matched: false;
			step: "unmatched";
			target: null;
	  };

const nonEmpty = (value: string | null | undefined): string | null => {
	const trimmed = value?.trim() ?? "";
	return trimmed === "" ? null : trimmed;
};

const uniqueKeys = (
	values: readonly (string | null | undefined)[],
): string[] => {
	const seen = new Set<string>();
	const keys: string[] = [];
	for (const value of values) {
		if (!value || value.trim() === "" || seen.has(value)) continue;
		seen.add(value);
		keys.push(value);
	}
	return keys;
};

const sameCurrency = (
	expected: Currency | undefined,
	actual: Currency | undefined,
): boolean =>
	expected === undefined || actual === undefined || expected === actual;

const resolveIntent = async (
	reader: ReceiptMatchReader,
	input: Pick<ReceiptMatchInput, "provider" | "currency">,
	paymentIntentId: string,
	attempt: PaymentAttemptRecord | null,
): Promise<{
	paymentIntent: PaymentIntentResponse;
	attempt: PaymentAttemptRecord | null;
	invoice: InvoiceResponse | null;
} | null> => {
	const paymentIntent = await reader.findPaymentIntentById(paymentIntentId);
	if (!paymentIntent) return null;
	if (
		paymentIntent.provider !== undefined &&
		paymentIntent.provider !== input.provider
	) {
		return null;
	}
	if (!sameCurrency(input.currency, paymentIntent.currency)) return null;
	const invoice = paymentIntent.invoice_id
		? await reader.findInvoiceById(paymentIntent.invoice_id)
		: null;
	return { paymentIntent, attempt, invoice };
};

const matchAdapterHint = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<Extract<ReceiptMatch, { step: "adapter_hint" }> | null> => {
	const hint = input.adapterHint;
	if (!hint) return null;
	switch (hint.kind) {
		case "attempt": {
			const id = nonEmpty(hint.attemptId);
			if (!id) return null;
			const attempt = await reader.findPaymentAttempt(id);
			if (
				!attempt ||
				attempt.provider !== input.provider ||
				attempt.network !== input.network
			) {
				return null;
			}
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			return resolved
				? {
						matched: true,
						step: "adapter_hint",
						target: "payment_intent",
						...resolved,
					}
				: null;
		}
		case "provider_reference": {
			const reference = nonEmpty(hint.providerReference);
			if (!reference) return null;
			const attempt = await reader.findPaymentAttemptByProviderReference(
				input.provider,
				reference,
			);
			if (!attempt || attempt.network !== input.network) return null;
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			return resolved
				? {
						matched: true,
						step: "adapter_hint",
						target: "payment_intent",
						...resolved,
					}
				: null;
		}
		case "payment_intent": {
			const id = nonEmpty(hint.paymentIntentId);
			if (!id) return null;
			const resolved = await resolveIntent(reader, input, id, null);
			return resolved
				? {
						matched: true,
						step: "adapter_hint",
						target: "payment_intent",
						...resolved,
					}
				: null;
		}
		case "invoice": {
			const id = nonEmpty(hint.invoiceId);
			if (!id) return null;
			const invoice = await reader.findInvoiceById(id);
			if (!invoice || !sameCurrency(input.currency, invoice.currency)) {
				return null;
			}
			return {
				matched: true,
				step: "adapter_hint",
				target: "invoice",
				invoice,
			};
		}
		case "customer": {
			const id = nonEmpty(hint.customerId);
			if (!id) return null;
			const customer = await reader.findCustomerById(id);
			return customer
				? {
						matched: true,
						step: "adapter_hint",
						target: "customer",
						customer,
					}
				: null;
		}
	}
};

const matchPushPrompt = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<Extract<ReceiptMatch, { step: "push_prompt" }> | null> => {
	const reference = nonEmpty(input.pushPromptReference);
	if (reference) {
		const attempt = await reader.findPaymentAttemptByProviderReference(
			input.provider,
			reference,
		);
		if (
			attempt &&
			attempt.flow === "PUSH_PROMPT" &&
			attempt.network === input.network
		) {
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			if (resolved) {
				return {
					matched: true,
					step: "push_prompt",
					target: "payment_intent",
					...resolved,
				};
			}
		}
	}
	const attemptId = nonEmpty(input.pushPromptAttemptId);
	if (attemptId) {
		const attempt = await reader.findPaymentAttempt(attemptId);
		if (
			attempt &&
			attempt.flow === "PUSH_PROMPT" &&
			attempt.provider === input.provider &&
			attempt.network === input.network
		) {
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			if (resolved) {
				return {
					matched: true,
					step: "push_prompt",
					target: "payment_intent",
					...resolved,
				};
			}
		}
	}
	if (input.resolvePushPromptIntent) {
		const intentId = nonEmpty(await input.resolvePushPromptIntent());
		if (intentId) {
			const resolved = await resolveIntent(reader, input, intentId, null);
			if (resolved) {
				return {
					matched: true,
					step: "push_prompt",
					target: "payment_intent",
					...resolved,
				};
			}
		}
	}
	return null;
};

const matchAttemptKeys = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<Extract<ReceiptMatch, { step: "attempt_match_key" }> | null> => {
	const keys = uniqueKeys(input.matchKeys ?? []);
	for (const key of keys) {
		const matchKey = await reader.findHeldPaymentAttemptMatchKey(
			input.provider,
			input.network,
			key,
		);
		if (!matchKey) continue;
		const attempt = await reader.findPaymentAttempt(matchKey.attempt_id);
		if (
			!attempt ||
			attempt.provider !== input.provider ||
			attempt.network !== input.network
		) {
			continue;
		}
		const resolved = await resolveIntent(
			reader,
			input,
			attempt.payment_intent_id,
			attempt,
		);
		if (resolved) {
			return {
				matched: true,
				step: "attempt_match_key",
				target: "payment_intent",
				...resolved,
				attempt,
				matchKey,
			};
		}
	}
	return null;
};

const matchInvoiceReference = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<Extract<ReceiptMatch, { step: "invoice_reference" }> | null> => {
	const references = uniqueKeys([
		nonEmpty(input.invoiceReference),
		nonEmpty(input.accountReference),
	]);
	for (const reference of references) {
		const invoice = await reader.findInvoiceByNumber(reference);
		if (invoice && sameCurrency(input.currency, invoice.currency)) {
			return {
				matched: true,
				step: "invoice_reference",
				target: "invoice",
				invoice,
			};
		}
	}
	return null;
};

const matchAccountReference = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<Extract<ReceiptMatch, { step: "account_reference" }> | null> => {
	const reference = nonEmpty(input.accountReference);
	if (!reference) return null;
	const customer = await reader.findCustomerByAccountReference(reference);
	return customer
		? {
				matched: true,
				step: "account_reference",
				target: "customer",
				customer,
			}
		: null;
};

export const matchReceipt = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<ReceiptMatch> =>
	(await matchAdapterHint(reader, input)) ??
	(await matchPushPrompt(reader, input)) ??
	(await matchAttemptKeys(reader, input)) ??
	(await matchInvoiceReference(reader, input)) ??
	(await matchAccountReference(reader, input)) ?? {
		matched: false,
		step: "unmatched",
		target: null,
	};
