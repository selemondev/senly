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
	currency: Currency;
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

type StepOutcome<M> =
	| { kind: "matched"; match: M }
	| { kind: "currency_mismatch" }
	| { kind: "miss" };

type ResolvedIntent =
	| {
			kind: "matched";
			paymentIntent: PaymentIntentResponse;
			attempt: PaymentAttemptRecord | null;
			invoice: InvoiceResponse | null;
	  }
	| { kind: "currency_mismatch" }
	| { kind: "miss" };

const sameCurrency = (
	expected: Currency,
	actual: string | undefined,
): boolean => actual !== undefined && expected === actual;

const resolveIntent = async (
	reader: ReceiptMatchReader,
	input: Pick<ReceiptMatchInput, "provider" | "currency">,
	paymentIntentId: string,
	attempt: PaymentAttemptRecord | null,
): Promise<ResolvedIntent> => {
	const paymentIntent = await reader.findPaymentIntentById(paymentIntentId);
	if (!paymentIntent) return { kind: "miss" };
	if (
		paymentIntent.provider !== undefined &&
		paymentIntent.provider !== input.provider
	) {
		return { kind: "miss" };
	}
	if (attempt && !sameCurrency(input.currency, attempt.currency)) {
		return { kind: "currency_mismatch" };
	}
	if (!sameCurrency(input.currency, paymentIntent.currency)) {
		return { kind: "currency_mismatch" };
	}
	const invoice = paymentIntent.invoice_id
		? await reader.findInvoiceById(paymentIntent.invoice_id)
		: null;
	if (invoice && !sameCurrency(input.currency, invoice.currency)) {
		return { kind: "currency_mismatch" };
	}
	return { kind: "matched", paymentIntent, attempt, invoice };
};

const matchAdapterHint = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<StepOutcome<Extract<ReceiptMatch, { step: "adapter_hint" }>>> => {
	const hint = input.adapterHint;
	if (!hint) return { kind: "miss" };
	switch (hint.kind) {
		case "attempt": {
			const id = nonEmpty(hint.attemptId);
			if (!id) return { kind: "miss" };
			const attempt = await reader.findPaymentAttempt(id);
			if (
				!attempt ||
				attempt.provider !== input.provider ||
				attempt.network !== input.network
			) {
				return { kind: "miss" };
			}
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			if (resolved.kind !== "matched") return resolved;
			return {
				kind: "matched",
				match: {
					matched: true,
					step: "adapter_hint",
					target: "payment_intent",
					paymentIntent: resolved.paymentIntent,
					attempt: resolved.attempt,
					invoice: resolved.invoice,
				},
			};
		}
		case "provider_reference": {
			const reference = nonEmpty(hint.providerReference);
			if (!reference) return { kind: "miss" };
			const attempt = await reader.findPaymentAttemptByProviderReference(
				input.provider,
				reference,
			);
			if (!attempt || attempt.network !== input.network) {
				return { kind: "miss" };
			}
			const resolved = await resolveIntent(
				reader,
				input,
				attempt.payment_intent_id,
				attempt,
			);
			if (resolved.kind !== "matched") return resolved;
			return {
				kind: "matched",
				match: {
					matched: true,
					step: "adapter_hint",
					target: "payment_intent",
					paymentIntent: resolved.paymentIntent,
					attempt: resolved.attempt,
					invoice: resolved.invoice,
				},
			};
		}
		case "payment_intent": {
			const id = nonEmpty(hint.paymentIntentId);
			if (!id) return { kind: "miss" };
			const resolved = await resolveIntent(reader, input, id, null);
			if (resolved.kind !== "matched") return resolved;
			return {
				kind: "matched",
				match: {
					matched: true,
					step: "adapter_hint",
					target: "payment_intent",
					paymentIntent: resolved.paymentIntent,
					attempt: resolved.attempt,
					invoice: resolved.invoice,
				},
			};
		}
		case "invoice": {
			const id = nonEmpty(hint.invoiceId);
			if (!id) return { kind: "miss" };
			const invoice = await reader.findInvoiceById(id);
			if (!invoice) return { kind: "miss" };
			if (!sameCurrency(input.currency, invoice.currency)) {
				return { kind: "currency_mismatch" };
			}
			return {
				kind: "matched",
				match: {
					matched: true,
					step: "adapter_hint",
					target: "invoice",
					invoice,
				},
			};
		}
		case "customer": {
			const id = nonEmpty(hint.customerId);
			if (!id) return { kind: "miss" };
			const customer = await reader.findCustomerById(id);
			return customer
				? {
						kind: "matched",
						match: {
							matched: true,
							step: "adapter_hint",
							target: "customer",
							customer,
						},
					}
				: { kind: "miss" };
		}
	}
};

const matchPushPrompt = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<StepOutcome<Extract<ReceiptMatch, { step: "push_prompt" }>>> => {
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
			if (resolved.kind === "currency_mismatch") return resolved;
			if (resolved.kind === "matched") {
				return {
					kind: "matched",
					match: {
						matched: true,
						step: "push_prompt",
						target: "payment_intent",
						paymentIntent: resolved.paymentIntent,
						attempt: resolved.attempt,
						invoice: resolved.invoice,
					},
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
			if (resolved.kind === "currency_mismatch") return resolved;
			if (resolved.kind === "matched") {
				return {
					kind: "matched",
					match: {
						matched: true,
						step: "push_prompt",
						target: "payment_intent",
						paymentIntent: resolved.paymentIntent,
						attempt: resolved.attempt,
						invoice: resolved.invoice,
					},
				};
			}
		}
	}
	if (input.resolvePushPromptIntent) {
		const intentId = nonEmpty(await input.resolvePushPromptIntent());
		if (intentId) {
			const resolved = await resolveIntent(reader, input, intentId, null);
			if (resolved.kind === "currency_mismatch") return resolved;
			if (resolved.kind === "matched") {
				return {
					kind: "matched",
					match: {
						matched: true,
						step: "push_prompt",
						target: "payment_intent",
						paymentIntent: resolved.paymentIntent,
						attempt: resolved.attempt,
						invoice: resolved.invoice,
					},
				};
			}
		}
	}
	return { kind: "miss" };
};

const matchAttemptKeys = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<
	StepOutcome<Extract<ReceiptMatch, { step: "attempt_match_key" }>>
> => {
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
		if (resolved.kind === "currency_mismatch") return resolved;
		if (resolved.kind === "matched") {
			return {
				kind: "matched",
				match: {
					matched: true,
					step: "attempt_match_key",
					target: "payment_intent",
					paymentIntent: resolved.paymentIntent,
					invoice: resolved.invoice,
					attempt,
					matchKey,
				},
			};
		}
	}
	return { kind: "miss" };
};

const matchInvoiceReference = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<
	StepOutcome<Extract<ReceiptMatch, { step: "invoice_reference" }>>
> => {
	const references = uniqueKeys([
		nonEmpty(input.invoiceReference),
		nonEmpty(input.accountReference),
	]);
	for (const reference of references) {
		const invoice = await reader.findInvoiceByNumber(reference);
		if (!invoice) continue;
		if (!sameCurrency(input.currency, invoice.currency)) {
			return { kind: "currency_mismatch" };
		}
		return {
			kind: "matched",
			match: {
				matched: true,
				step: "invoice_reference",
				target: "invoice",
				invoice,
			},
		};
	}
	return { kind: "miss" };
};

const matchAccountReference = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<
	StepOutcome<Extract<ReceiptMatch, { step: "account_reference" }>>
> => {
	const reference = nonEmpty(input.accountReference);
	if (!reference) return { kind: "miss" };
	const customer = await reader.findCustomerByAccountReference(reference);
	return customer
		? {
				kind: "matched",
				match: {
					matched: true,
					step: "account_reference",
					target: "customer",
					customer,
				},
			}
		: { kind: "miss" };
};

const UNMATCHED: ReceiptMatch = {
	matched: false,
	step: "unmatched",
	target: null,
};

export const matchReceipt = async (
	reader: ReceiptMatchReader,
	input: ReceiptMatchInput,
): Promise<ReceiptMatch> => {
	const steps: readonly (() => Promise<StepOutcome<ReceiptMatch>>)[] = [
		() => matchAdapterHint(reader, input),
		() => matchPushPrompt(reader, input),
		() => matchAttemptKeys(reader, input),
		() => matchInvoiceReference(reader, input),
		() => matchAccountReference(reader, input),
	];
	for (const step of steps) {
		const outcome = await step();
		if (outcome.kind === "matched") return outcome.match;
		if (outcome.kind === "currency_mismatch") return UNMATCHED;
	}
	return UNMATCHED;
};
