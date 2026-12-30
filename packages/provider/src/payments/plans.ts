import { currencyExponent, isActiveCurrency } from "@senly/shared";

import type {
	OperationInput,
	PaymentMoney,
	PaymentProof,
	PayoutInput,
	QueryInput,
	QueryResult,
	Receipt,
	SendInput,
	SendResult,
	StartResult,
	TransferAction,
	TransferFact,
} from "../contract";
import type { ResolvedProviderError } from "../errors";
import type { indexOptions } from "../options";
import { isText } from "../validation";
import type {
	BoundOperation,
	PaymentRefusal,
	PreparedCharge,
	PreparedPayout,
	PreparedRefund,
	Registration,
	RegistryOperation,
} from "./binding";
import {
	bind,
	matches,
	operationInput,
	optionId,
	readPayer,
	refuse,
	refused,
	selection,
} from "./binding";
import type { Maintenance } from "./maintenance";
import {
	acceptsAmount,
	acceptsPayout,
	acceptsRefund,
	InvalidQueryResponse,
	validateMoney,
} from "./operations";
import { matchKeysForAttempt } from "./transfer-keys";

export interface PaymentQuote {
	readonly sessionId: string;
	readonly collectOnly?: boolean;
	readonly money: PaymentMoney;
}
export interface PaymentChoice extends PaymentQuote, OperationInput {
	readonly optionId: string;
	readonly payer: SendInput["payer"];
}
export type PaymentPlan =
	| { type: "ready"; attempt: PreparedCharge }
	| { type: "needs_input"; field: keyof SendInput["payer"] }
	| {
			type: "waiting_for_transfer";
			attempt: PreparedCharge;
			action: TransferAction;
			matchKeys: readonly string[];
			expected: TransferFact["value"];
	  }
	| PaymentRefusal;

export type PaymentStatus =
	| Exclude<QueryResult, { status: "failed" }>
	| { status: "review"; reason: string }
	| {
			status: "failed";
			providerReference: string;
			error: ResolvedProviderError;
	  };

function normalize<T extends StartResult>(
	entry: Registration,
	operation: RegistryOperation,
	result: T,
): Exclude<T, { type: "refused" }> | PaymentRefusal;
function normalize(
	entry: Registration,
	operation: RegistryOperation,
	result: StartResult,
) {
	return result.type === "refused"
		? refused(entry, operation, result.providerCode)
		: result;
}

export function verified(
	attempt: Pick<BoundOperation, "reference" | "money"> & {
		binding: Pick<
			BoundOperation["binding"],
			"operation" | "account" | "channel" | "flow"
		>;
		originalTransactionId?: string;
		destination?: string;
	},
	providerReference: string | null,
	proof: PaymentProof,
) {
	return (
		proof.account === attempt.binding.account &&
		(attempt.binding.operation !== "refund" ||
			("originalTransactionId" in attempt &&
				proof.originalTransactionId === attempt.originalTransactionId)) &&
		(attempt.binding.operation === "collect" ||
			("destination" in attempt ? attempt.destination : undefined) ===
				proof.destination) &&
		isText(proof.providerReference) &&
		proof.reference === attempt.reference &&
		(providerReference === null ||
			proof.providerReference === providerReference) &&
		proof.money.currency === attempt.money.currency &&
		proof.money.amount === attempt.money.amount &&
		(attempt.binding.operation !== "collect" ||
			(proof.channel !== undefined
				? attempt.binding.channel.includes(proof.channel)
				: attempt.binding.flow === "PUSH_PROMPT"))
	);
}

export type PaymentCheck<T extends BoundOperation> = T &
	Omit<QueryInput, "reference">;

export function createPayments(
	entries: ReadonlyMap<string, Registration>,
	ensureOpen: () => void,
	maintenance: Maintenance,
	indexed: ReturnType<typeof indexOptions>,
) {
	const active = [...entries.values()].filter((entry) => entry.active);

	const steps = new Map<string, number>();
	const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
	for (const { provider } of active) {
		for (const method of Object.values(provider.methods)) {
			for (const currency of method.currencies) {
				const step = method.amountStep?.[currency] ?? 1;
				steps.set(currency, gcd(steps.get(currency) ?? step, step));
			}
		}
	}
	function amountStep(currency: string) {
		ensureOpen();
		return steps.get(currency) ?? 1;
	}

	function eligible(money: PaymentMoney) {
		if (!isActiveCurrency(money.currency)) return [];
		return indexed(money.currency).flatMap((option) => {
			const { methods } = entries.get(option.registration)!.provider;
			const channel = option.channel.filter((id) =>
				acceptsAmount(methods[id]!, money),
			);
			return channel.length
				? [{ ...option, channel: Object.freeze(channel) }]
				: [];
		});
	}

	function choices({ sessionId, money, collectOnly }: PaymentQuote) {
		ensureOpen();
		validateMoney(money);
		if (!isText(sessionId)) throw new TypeError("Expected a checkout session.");
		return eligible(money)
			.filter(
				({ registration, channel }) =>
					!collectOnly ||
					entries.get(registration)!.provider.methods[channel[0]!]!.flow !==
						"PAYER_TRANSFER",
			)
			.map(({ registration, label, channel }) => ({
				id: optionId(entries.get(registration)!, sessionId, money, channel),
				label,
				registration,
				channel,
			}));
	}

	function options(quote: PaymentQuote) {
		return choices(quote).map(({ id, label, registration, channel }) => {
			const { provider, name } = entries.get(registration)!;
			const method = provider.methods[channel[0]!]!;
			return {
				id,
				label,
				...(quote.collectOnly && {
					flow: method.flow,
					network: method.network ?? channel[0]!,
					...((method.flow === "HOSTED" || method.flow === "POPUP") && {
						provider: {
							id: provider.id,
							name,
							methods: channel.map((key) => {
								const { type, name } = provider.methods[key]!;
								return { type, name };
							}),
						},
					}),
				}),
			};
		});
	}

	async function prepare(
		choice: PaymentChoice,
		signal: AbortSignal = AbortSignal.timeout(30000),
	): Promise<PaymentPlan> {
		signal.throwIfAborted();
		const operation = operationInput(choice);
		const selected = choices(choice).find(
			(option) => option.id === choice.optionId,
		);
		if (!selected) return refuse("PAYMENT_OPTION_UNAVAILABLE");
		const { registration, channel } = selected;
		const entry = entries.get(registration)!;
		const { provider } = entry;
		const id = channel[0]!;
		const method = provider.methods[id]!;
		const selectedMethod =
			provider.checkout.experience === "default" ? { method: id } : {};
		let payer = readPayer(choice.payer);
		const preparation = provider.preparePayer?.({
			...operation,
			...selectedMethod,
			channel,
			payer,
		});
		if (preparation) {
			switch (preparation.type) {
				case "needs_input":
					if (!["email", "phone", "address"].includes(preparation.field))
						throw new TypeError("Unknown payer field.");
					return { type: "needs_input", field: preparation.field };
				case "refused":
					return refused(entry, "collect", preparation.providerCode);
				case "ready":
					payer = readPayer(preparation.payer);
					break;
				default:
					throw new TypeError("Unexpected payer preparation result.");
			}
		}
		if (method.flow === "PUSH_PROMPT" && !payer.phone)
			return { type: "needs_input", field: "phone" };
		const request = { ...operation, payer };
		const attempt = Object.freeze({
			...request,
			binding: bind(entry, "collect", channel, request),
		});
		if (method.flow !== "PAYER_TRANSFER") return { type: "ready", attempt };
		if (!provider.observe) throw new TypeError("Missing transfer support.");
		const action = await provider.observe.prepare(
			{ ...request, method: id },
			signal,
		);
		signal.throwIfAborted();
		const { currency, amount } = operation.money;
		const asset = action.type === "send_transfer" ? action.asset : currency;
		const account =
			action.type === "send_transfer" ? action.recipient : action.account;
		if (
			(method.network !== undefined && method.network !== action.network) ||
			(method.asset !== undefined && method.asset !== asset) ||
			entry.source.account !== account
		)
			throw new TypeError(
				"Transfer instructions do not match the connected account and channel.",
			);
		const precision = currencyExponent(currency);
		const decimals =
			method.decimals ?? (asset === currency ? precision : undefined);
		if (decimals === undefined)
			throw new TypeError("Specify the asset precision for this transfer.");
		const units = BigInt(amount) * 10n ** BigInt(decimals);
		const divisor = 10n ** BigInt(precision);
		const baseUnits = units / divisor;
		if (units % divisor !== 0n || baseUnits >= 10n ** 38n)
			throw new RangeError("The asset cannot represent the payment amount.");
		const matchKeys =
			action.type === "pay_with_reference"
				? [action.reference]
				: matchKeysForAttempt({
						recipient: account,
						amount: baseUnits,
						assetId: asset,
						reference: action.reference ?? null,
					});
		return {
			type: "waiting_for_transfer",
			attempt,
			action,
			matchKeys,
			expected: { currency, baseUnits, decimals },
		};
	}

	function resolve(input: BoundOperation, operation: RegistryOperation) {
		ensureOpen();
		const entry = entries.get(input.binding.registration);
		if (!entry || !matches(entry, input, operation))
			throw new Error(
				"Payment binding mismatch. Check the stored operation and provider account.",
			);
		return entry;
	}

	async function collect(input: PreparedCharge, signal: AbortSignal) {
		const entry = resolve(input, "collect");
		const { provider } = entry;
		const { channel } = input.binding;
		const current = eligible(input.money).find(
			(option) =>
				option.registration === provider.key &&
				option.channel[0] === channel[0],
		);
		if (
			!entry.active ||
			!current ||
			!provider.collect ||
			selection(entry, current.channel) !== input.binding.selection ||
			provider.methods[channel[0]!]!.flow === "PAYER_TRANSFER"
		)
			throw new Error("The saved payment option is no longer available.");
		const request = { ...operationInput(input), payer: readPayer(input.payer) };
		const result: SendResult = await provider.collect.send(
			provider.checkout.experience === "default"
				? { ...request, method: channel[0]! }
				: request,
			signal,
		);
		return normalize(entry, "collect", result);
	}

	async function check<T extends BoundOperation>(
		operation: RegistryOperation,
		input: PaymentCheck<T>,
		signal: AbortSignal,
	): Promise<PaymentStatus> {
		const snapshot = structuredClone(input);
		const entry = resolve(snapshot, operation);
		if (snapshot.binding.flow === "PAYER_TRANSFER")
			return { status: "review", reason: "requires_transfer_observation" };
		const port = entry.provider[operation];
		if (!port) return { status: "review", reason: "operation_unavailable" };
		const { reference, providerReference, evidence } = snapshot;
		let result: QueryResult;
		try {
			result = await port.query(
				{
					reference,
					providerReference,
					evidence,
					...(operation === "refund" &&
						"originalTransactionId" in snapshot && {
							originalTransactionId: snapshot.originalTransactionId,
						}),
				},
				signal,
			);
		} catch (error) {
			if (error instanceof InvalidQueryResponse)
				return { status: "review", reason: "invalid_provider_response" };
			throw error;
		}
		signal.throwIfAborted();
		if (
			result.status === "not_found" ||
			result.status === "pending" ||
			result.status === "review"
		)
			return result;
		if (
			!("account" in result) ||
			!verified(snapshot, providerReference, result)
		)
			return { status: "review", reason: "payment_mismatch" };
		if (
			result.status === "confirmed_without_receipt" &&
			operation !== "collect"
		)
			return { status: "review", reason: "missing_receipt" };
		if (
			operation === "collect" &&
			result.status === "succeeded" &&
			result.channel &&
			entry.provider.methods[result.channel]?.refundable === false
		)
			return { ...result, refundable: false };
		if (result.status === "failed")
			return {
				status: "failed",
				providerReference: result.providerReference,
				error: refused(entry, operation, result.providerCode).error,
			};
		return result;
	}

	function payoutOptions(money: PaymentMoney) {
		ensureOpen();
		validateMoney(money);
		return active
			.values()
			.filter((entry) => acceptsPayout(entry.payout, money))
			.map((entry) => ({
				id: optionId(entry, "payout", money, []),
				label: entry.name,
			}))
			.toArray();
	}

	const payout = {
		prepare(input: PayoutInput & { optionId: string }) {
			const operation = operationInput(input);
			ensureOpen();
			const entry = active.find(
				(item) =>
					acceptsPayout(item.payout, operation.money) &&
					optionId(item, "payout", operation.money, []) === input.optionId,
			);
			if (!entry?.payout) return refuse("PAYOUT_UNAVAILABLE");
			const port = entry.payout;
			const destination = port.normalizeRecipient
				? port.normalizeRecipient(input.destination)
				: input.destination;
			if (!destination) return refuse("PAYOUT_UNAVAILABLE");
			const request = { ...operation, destination };
			return {
				type: "ready",
				attempt: Object.freeze({
					...request,
					binding: bind(entry, "payout", [], request),
				}),
			} as const;
		},
		resume(input: PreparedPayout) {
			ensureOpen();
			const entry = entries.get(input.binding.registration);
			if (!entry || !matches(entry, input, "payout"))
				return refuse("PAYOUT_UNAVAILABLE");
			return { type: "ready", attempt: input } as const;
		},
		async send(input: PreparedPayout, signal: AbortSignal) {
			const entry = resolve(input, "payout");
			if (
				!entry.active ||
				!entry.provider.payout ||
				!acceptsPayout(entry.payout, input.money)
			)
				return refuse("PAYOUT_UNAVAILABLE");
			return normalize(
				entry,
				"payout",
				await entry.provider.payout.send(
					{ ...operationInput(input), destination: input.destination },
					signal,
				),
			);
		},
		query: (input: PaymentCheck<PreparedPayout>, signal: AbortSignal) =>
			check("payout", input, signal),
	};

	const refund = {
		async prepare(
			input: OperationInput & {
				payment: PreparedCharge;
				receipt: Receipt & PaymentProof & { status: "succeeded" };
				destination?: string;
			},
			signal: AbortSignal = AbortSignal.timeout(30000),
		) {
			signal.throwIfAborted();
			const operation = operationInput(input);
			const entry = resolve(input.payment, "collect");
			if (
				!entry.provider.refund ||
				input.receipt.refundable === false ||
				(input.receipt.channel &&
					entry.provider.methods[input.receipt.channel]?.refundable === false)
			)
				return refuse("REFUND_UNAVAILABLE");
			if (
				input.receipt.status !== "succeeded" ||
				!isText(input.receipt.transactionId) ||
				!verified(input.payment, null, input.receipt) ||
				operation.money.currency !== input.receipt.money.currency ||
				operation.money.amount > input.receipt.money.amount
			)
				return refuse("REFUND_MISMATCH");
			if (!acceptsRefund(entry.provider.refund, operation.money))
				return refuse("REFUND_AMOUNT_OFF_STEP");
			const originalTransactionId = input.receipt.transactionId;
			let destination = input.destination;
			if (destination !== undefined) {
				const checked = await maintenance.checkDestination(
					{ payment: input.payment, destination },
					signal,
				);
				if (checked.type === "refused") return checked;
				if (!checked.matchesPayer)
					return {
						type: "review",
						reason: "refund_destination_mismatch",
					} as const;
				destination = checked.address;
			}
			const request = { ...operation, originalTransactionId, destination };
			return {
				type: "ready",
				attempt: Object.freeze({
					...request,
					binding: bind(entry, "refund", [], request),
				}),
			} as const;
		},
		resume(input: PreparedRefund) {
			ensureOpen();
			const entry = entries.get(input.binding.registration);
			if (!entry?.provider.refund || !matches(entry, input, "refund"))
				return refuse("REFUND_UNAVAILABLE");
			return { type: "ready", attempt: input } as const;
		},
		async send(input: PreparedRefund, signal: AbortSignal) {
			const entry = resolve(input, "refund");
			if (!entry.provider.refund)
				throw new Error("The refund provider is unavailable.");
			if (!acceptsRefund(entry.provider.refund, input.money))
				return refuse("REFUND_AMOUNT_OFF_STEP");
			return normalize(
				entry,
				"refund",
				await entry.provider.refund.send(
					{
						...operationInput(input),
						originalTransactionId: input.originalTransactionId,
						destination: input.destination,
					},
					signal,
				),
			);
		},
		query: (input: PaymentCheck<PreparedRefund>, signal: AbortSignal) =>
			check("refund", input, signal),
	};
	return Object.freeze({
		amountStep,
		options,
		prepare,
		collect,
		query: (input: PaymentCheck<PreparedCharge>, signal: AbortSignal) =>
			check("collect", input, signal),
		refund: Object.freeze(refund),
		payoutOptions,
		payout: Object.freeze(payout),
	});
}
