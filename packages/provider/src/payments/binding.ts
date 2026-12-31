import { createHash } from "node:crypto";

import { PAYMENT_REFUSAL_MESSAGES } from "@senly/shared";

import type { CallbackSource } from "../callbacks/dispatch";
import type {
	OperationInput,
	PaymentMethod,
	PaymentMoney,
	PayoutInput,
	PayoutSettings,
	RefundInput,
	SendInput,
} from "../contract";
import type { ProviderOperation, ResolvedProviderError } from "../errors";
import type { ConnectedProvider, PaymentProvider } from "../provider";
import { isText } from "../validation";
import { validateOperation } from "./operations";

export interface Registration {
	readonly source: CallbackSource;
	readonly provider: ConnectedProvider;
	readonly payout?: PayoutSettings;
	readonly name: string;
	readonly errorFor: PaymentProvider["errorFor"];
	readonly active: boolean;
}
export type RegistryOperation = Exclude<ProviderOperation, "balance">;
export interface PaymentBinding extends CallbackSource {
	readonly version: 1;
	readonly operation: RegistryOperation;
	readonly channel: readonly string[];
	readonly selection: string;
	readonly flow: PaymentMethod["flow"] | null;
	readonly fingerprint: string;
}
export type PreparedCharge = OperationInput & {
	readonly payer: SendInput["payer"];
	readonly binding: PaymentBinding;
};
export type PreparedRefund = RefundInput & { readonly binding: PaymentBinding };
export type PreparedPayout = PayoutInput & { readonly binding: PaymentBinding };
export type BoundOperation = PreparedCharge | PreparedRefund | PreparedPayout;
export type PaymentRefusal = { type: "refused"; error: ResolvedProviderError };

export function refuse(
	code: keyof typeof PAYMENT_REFUSAL_MESSAGES,
): PaymentRefusal {
	return {
		type: "refused",
		error: {
			code,
			message: PAYMENT_REFUSAL_MESSAGES[code],
			action: "Check the payment configuration and try again.",
		},
	};
}

export function refused(
	entry: Registration,
	operation: ProviderOperation,
	code: string,
): PaymentRefusal {
	const error = entry.errorFor(operation, code);
	return error ? { type: "refused", error } : refuse("PROVIDER_REFUSED");
}

export function digest(...values: unknown[]) {
	return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function identity(source: CallbackSource) {
	return [
		source.merchant,
		source.testClock,
		source.mode,
		source.registration,
		source.providerId,
		source.account,
	];
}

export function selection(entry: Registration, channel: readonly string[]) {
	const { provider, source } = entry;
	return digest(
		identity(source),
		provider.checkout.experience,
		channel.map((id) => {
			const method = provider.methods[id];
			if (!method) throw new Error("A payment channel is no longer available.");
			return [
				id,
				method.type,
				method.flow,
				method.network,
				method.asset,
				method.decimals,
			];
		}),
	);
}

export function readPayer(input: SendInput["payer"]) {
	const payer: Partial<Record<keyof SendInput["payer"], string>> = {};
	for (const field of ["email", "phone", "address"] as const) {
		const value = input[field];
		if (value === undefined) continue;
		if (!isText(value)) throw new TypeError("Expected nonempty payer details.");
		payer[field] = value;
	}
	return Object.freeze(payer);
}

export function operationInput(input: OperationInput): OperationInput {
	validateOperation(input);
	return {
		reference: input.reference,
		idempotencyKey: input.idempotencyKey,
		money: Object.freeze({
			amount: input.money.amount,
			currency: input.money.currency,
		}),
	};
}

type Request = OperationInput &
	(
		| { payer: SendInput["payer"] }
		| { destination: string }
		| { originalTransactionId: string; destination?: string }
	);

function fingerprint(
	input: Request,
	source: CallbackSource,
	operation: RegistryOperation,
	channel: readonly string[],
	selected: string,
	flow: PaymentBinding["flow"],
) {
	let details;
	switch (operation) {
		case "collect":
			if (!("payer" in input)) throw new TypeError("Missing payer.");
			details = [input.payer.email, input.payer.phone, input.payer.address];
			break;
		case "refund":
			if (
				!("originalTransactionId" in input) ||
				!isText(input.originalTransactionId)
			)
				throw new TypeError("Missing original transaction.");
			if (input.destination !== undefined && !isText(input.destination))
				throw new TypeError("Invalid refund destination.");
			details = [input.originalTransactionId, input.destination];
			break;
		case "payout":
			if (!("destination" in input) || !isText(input.destination))
				throw new TypeError("Missing payout destination.");
			details = [input.destination];
	}
	return digest(
		identity(source),
		operation,
		flow,
		channel,
		selected,
		input.reference,
		input.idempotencyKey,
		input.money.currency,
		input.money.amount,
		details,
	);
}

export function bind(
	entry: Registration,
	operation: RegistryOperation,
	channel: readonly string[],
	input: Request,
): PaymentBinding {
	const selected = selection(entry, channel);
	const flow = channel.length
		? entry.provider.methods[channel[0]!]!.flow
		: null;
	return Object.freeze({
		...entry.source,
		version: 1,
		operation,
		channel: Object.freeze([...channel]),
		selection: selected,
		flow,
		fingerprint: fingerprint(
			input,
			entry.source,
			operation,
			channel,
			selected,
			flow,
		),
	});
}

export function matches(
	entry: Registration,
	input: BoundOperation,
	operation: RegistryOperation,
) {
	const paymentBinding = input.binding;
	validateOperation(input);
	return (
		paymentBinding.version === 1 &&
		paymentBinding.operation === operation &&
		JSON.stringify(identity(entry.source)) ===
			JSON.stringify(identity(paymentBinding)) &&
		Array.isArray(paymentBinding.channel) &&
		paymentBinding.channel.every(isText) &&
		paymentBinding.fingerprint ===
			fingerprint(
				input,
				entry.source,
				operation,
				paymentBinding.channel,
				paymentBinding.selection,
				paymentBinding.flow,
			)
	);
}

export function optionId(
	entry: Registration,
	sessionId: string,
	money: PaymentMoney,
	channel: readonly string[],
) {
	return digest(
		sessionId,
		money.currency,
		money.amount,
		selection(entry, channel),
	);
}
