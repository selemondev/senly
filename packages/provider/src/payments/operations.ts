import { isCurrency } from "@senly/shared";

import type {
	CheckoutExperience,
	CheckoutInput,
	CollectInput,
	OperationInput,
	OutboundPort,
	PaymentMethod,
	PaymentMethods,
	PaymentMoney,
	PaymentProof,
	PayoutPort,
	PayoutSettings,
	ProviderFact,
	ProviderOperations,
	QueryInput,
	QueryResult,
	Receipt,
	RefundPort,
	SendInput,
	SendResult,
	StartResult,
	TransferFact,
} from "../contract";
import type { ConnectedProvider } from "../provider";
import { isHttpsRedirect, isText } from "../validation";

function requireText(value: string) {
	if (!isText(value))
		throw new TypeError("A nonempty provider identifier is required.");
}

export function validateMoney(value: PaymentMoney) {
	if (
		!isText(value.currency) ||
		!isCurrency(value.currency) ||
		!Number.isSafeInteger(value.amount) ||
		value.amount <= 0
	) {
		throw new RangeError(
			"Expected a positive integer in minor units and a supported currency.",
		);
	}
}

function validDate(date: Date) {
	if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
		throw new TypeError("Invalid provider date.");
	return new Date(date);
}

function identity({
	transactionId,
	account,
	occurredAt,
}: Omit<Receipt, "money">) {
	requireText(transactionId);
	requireText(account);
	return { transactionId, account, occurredAt: validDate(occurredAt) };
}

function readReceipt(receipt: Receipt): Receipt {
	const { amount, currency } = receipt.money;
	validateMoney({ amount, currency });
	return { ...identity(receipt), money: { amount, currency } };
}

function validateAsset(asset: string, currency: string) {
	requireText(asset);
	if ((asset === "USDC" || asset === "USDT") && currency !== "USD") {
		throw new RangeError("Stablecoin transfers require USD.");
	}
}

function transferEvidence({
	payer,
	matchKeys,
	origin,
	finality,
	trust,
}: TransferFact) {
	const evidence: Pick<
		TransferFact,
		"payer" | "matchKeys" | "origin" | "finality"
	> = {};
	if (payer !== undefined) {
		if (payer !== null) requireText(payer);
		evidence.payer = payer;
	}
	if (matchKeys !== undefined) {
		if (!Array.isArray(matchKeys) || !Array.from(matchKeys).every(isText))
			throw new TypeError("Invalid transfer matching keys.");
		evidence.matchKeys = [...matchKeys];
	}
	if (origin === null) evidence.origin = null;
	else if (origin !== undefined) {
		const { source, sources, blockId, eventIndex, id } = origin;
		requireText(blockId);
		if (
			!Number.isSafeInteger(source) ||
			source < 0 ||
			!Number.isSafeInteger(sources) ||
			sources < 1 ||
			source >= sources
		)
			throw new RangeError("Invalid observation source.");
		evidence.origin = { source, sources, blockId };
		if (eventIndex !== undefined) {
			if (!Number.isSafeInteger(eventIndex) || eventIndex < 0)
				throw new RangeError("Invalid event index.");
			evidence.origin.eventIndex = eventIndex;
		}
		if (id !== undefined) {
			requireText(id);
			evidence.origin.id = id;
		}
	}
	if (finality !== undefined) {
		const { reached, target } = finality;
		if (
			reached !== BigInt(reached) ||
			target !== BigInt(target) ||
			reached < 0n ||
			target < 0n ||
			(trust === "final" && reached < target)
		)
			throw new RangeError("Invalid transfer finality.");
		evidence.finality = { reached, target };
	}
	return evidence;
}

export function readTransfer(fact: TransferFact): TransferFact {
	const { receipt, network, asset, reference, trust } = fact;
	const { baseUnits, decimals, currency } = fact.value;
	requireText(receipt);
	requireText(network);
	if (reference !== null) requireText(reference);
	if (
		!isText(currency) ||
		!isCurrency(currency) ||
		!Number.isSafeInteger(decimals) ||
		decimals < 0 ||
		decimals > 38 ||
		baseUnits !== BigInt(baseUnits) ||
		baseUnits <= 0n ||
		baseUnits >= 10n ** 38n
	) {
		throw new RangeError(
			"Expected a positive asset amount in integer base units.",
		);
	}
	validateAsset(asset, currency);
	if (trust !== "seen" && trust !== "final")
		throw new TypeError("Missing transfer finality.");
	return {
		type: "transfer",
		...identity(fact),
		...transferEvidence(fact),
		receipt,
		network,
		asset,
		reference,
		trust,
		value: { baseUnits, decimals, currency },
	};
}

export function readFact(fact: ProviderFact): ProviderFact {
	switch (fact.type) {
		case "balance": {
			requireText(fact.account);
			if (fact.name !== undefined) requireText(fact.name);
			const { amount, currency } = fact.money;
			if (
				!Number.isSafeInteger(amount) ||
				!isText(currency) ||
				!isCurrency(currency)
			)
				throw new TypeError("Invalid account balance.");
			return {
				type: "balance",
				account: fact.account,
				name: fact.name,
				asOf: validDate(fact.asOf),
				money: { amount, currency },
			};
		}
		case "attempt_hint":
		case "refund_hint":
		case "payout_hint":
			requireText(fact.providerReference);
			return { type: fact.type, providerReference: fact.providerReference };
		case "external_reversal":
			requireText(fact.originalTransactionId);
			return {
				type: fact.type,
				originalTransactionId: fact.originalTransactionId,
				...readReceipt(fact),
			};
		case "transfer":
			return readTransfer(fact);
		default:
			throw new TypeError("Unknown provider fact.");
	}
}

export function validateOperation(input: OperationInput) {
	requireText(input.reference);
	requireText(input.idempotencyKey);
	validateMoney(input.money);
}

function paymentMethod(methods: PaymentMethods, name: string) {
	const method = isText(name) && Object.hasOwn(methods, name) && methods[name];
	if (!method) throw new TypeError("Unknown or disabled payment method.");
	return method;
}

export function acceptsAmount(method: PaymentMethod, money: PaymentMoney) {
	return (
		money.amount >= (method.minimumAmount?.[money.currency] ?? 1) &&
		money.amount <=
			(method.maximumAmount?.[money.currency] ?? Number.MAX_SAFE_INTEGER) &&
		money.amount % (method.amountStep?.[money.currency] ?? 1) === 0
	);
}

function validateMethod(methods: PaymentMethods, input: SendInput) {
	validateOperation(input);
	const method = paymentMethod(methods, input.method);
	if (!method.currencies.includes(input.money.currency))
		throw new RangeError("Unsupported payment method currency.");
	if (!acceptsAmount(method, input.money))
		throw new RangeError("Unsupported payment amount.");
	return method;
}

export function collectionRequest(
	methods: PaymentMethods,
	experience: CheckoutExperience,
	input: SendInput | CheckoutInput,
) {
	if ("channel" in input)
		throw new TypeError("Set channels on the provider, not the payment.");
	if (experience === "default") {
		if (input.method === undefined)
			throw new TypeError("Choose a payment method.");
		const method = validateMethod(methods, input);
		if (method.flow === "PAYER_TRANSFER")
			throw new TypeError("Call observe.prepare for a transfer.");
		if (method.flow === "PUSH_PROMPT" && !isText(input.payer.phone ?? ""))
			throw new TypeError("A phone prompt requires a phone number.");
		return {
			method,
			request: { ...input, channel: Object.freeze([input.method]) },
		};
	}
	if (input.method !== undefined)
		throw new TypeError("Provider checkout selects the payment method.");
	validateOperation(input);
	const eligible = Object.entries(methods).filter(
		([, method]) =>
			method.currencies.includes(input.money.currency) &&
			acceptsAmount(method, input.money),
	);
	const method = eligible[0]?.[1];
	if (!method)
		throw new RangeError("No checkout channel supports this currency.");
	const channel = Object.freeze(eligible.map(([name]) => name));
	return { method, request: { ...input, channel } };
}

function readAction(
	method: PaymentMethod,
	action: Extract<SendResult, { type: "started" }>["nextAction"],
) {
	const { type } = action;
	switch (type) {
		case "processing":
			return { type };
		case "redirect": {
			if (method.flow !== "HOSTED") break;
			const { url } = action;
			if (!isText(url) || !isHttpsRedirect(url))
				throw new TypeError("Expected an HTTPS checkout URL.");
			return { type, url };
		}
		case "popup":
			if (method.flow !== "POPUP") break;
			requireText(action.accessCode);
			return { type, accessCode: action.accessCode };
		case "approve_on_phone":
			if (method.flow !== "PUSH_PROMPT") break;
			return { type, expiresAt: validDate(action.expiresAt) };
	}
	throw new TypeError("Unexpected checkout action for this method.");
}

function readEvidence(result: { evidence?: string }) {
	if (result.evidence === undefined) return {};
	requireText(result.evidence);
	return { evidence: result.evidence };
}

export function readStart(
	result: Exclude<StartResult, { type: "started" }>,
): Exclude<StartResult, { type: "started" }>;
export function readStart(result: StartResult): StartResult;
export function readStart(result: StartResult): StartResult {
	const { type } = result;
	switch (type) {
		case "started":
			requireText(result.providerReference);
			return {
				type,
				providerReference: result.providerReference,
				...readEvidence(result),
			};
		case "refused":
			requireText(result.providerCode);
			return { type, providerCode: result.providerCode };
		case "outcome_unknown":
			return { type };
		case "not_sent":
			if (result.reason === "request_not_sent")
				return { type, reason: result.reason };
	}
	throw new TypeError("Invalid provider send result.");
}

export async function sendOnce<T extends StartResult>(
	signal: AbortSignal,
	send: () => Promise<T>,
) {
	if (signal.aborted)
		return { type: "not_sent", reason: "request_not_sent" } as const;
	const unknown = { type: "outcome_unknown" } as const;
	const aborted = Promise.withResolvers<typeof unknown>();
	const cancel = () => aborted.resolve(unknown);
	signal.addEventListener("abort", cancel, { once: true });
	try {
		return await Promise.race([send(), aborted.promise]);
	} catch {
		return unknown;
	} finally {
		signal.removeEventListener("abort", cancel);
	}
}

function proof(result: PaymentProof): PaymentProof {
	const { reference, providerReference, account, refundable } = result;
	if (refundable !== undefined && refundable !== true && refundable !== false)
		throw new TypeError("Expected a boolean refund eligibility flag.");
	requireText(reference);
	requireText(providerReference);
	requireText(account);

	const { amount, currency } = result.money;
	validateMoney({ amount, currency });
	const details: Partial<
		Record<"channel" | "originalTransactionId" | "destination", string>
	> = {};
	for (const field of [
		"channel",
		"originalTransactionId",
		"destination",
	] as const) {
		const value = result[field];
		if (value === undefined) continue;
		requireText(value);
		details[field] = value;
	}
	return {
		reference,
		providerReference,
		account,
		money: { amount, currency },
		...(refundable !== undefined && { refundable }),
		...details,
	};
}

export class InvalidQueryResponse extends TypeError {}

function checkedQuery(port: {
	query(input: QueryInput, signal: AbortSignal): Promise<QueryResult>;
}) {
	return async (input: QueryInput, signal: AbortSignal) => {
		requireText(input.reference);
		if (input.providerReference !== null) requireText(input.providerReference);
		signal.throwIfAborted();
		const result = await port.query(input, signal);
		signal.throwIfAborted();
		try {
			switch (result.status) {
				case "review":
					if (
						result.reason !== "incomplete_evidence" &&
						result.reason !== "conflicting_evidence" &&
						result.reason !== "payment_mismatch"
					)
						throw new TypeError("Invalid payment review reason.");
					return { status: result.status, reason: result.reason };
				case "succeeded":
					return {
						status: result.status,
						...proof(result),
						...identity(result),
					};
				case "confirmed_without_receipt":
					return {
						status: result.status,
						...proof(result),
						observedAt: validDate(result.observedAt),
					};
				case "failed":
					requireText(result.providerCode);
					return {
						status: result.status,
						providerCode: result.providerCode,
						...proof(result),
					};
				case "pending":
				case "not_found":
					return { status: result.status };
				default:
					throw new TypeError("Invalid provider query result.");
			}
		} catch (cause) {
			throw new InvalidQueryResponse("Invalid provider query result.", {
				cause,
			});
		}
	};
}

function outbound<I extends OperationInput>(
	port: OutboundPort<I>,
	identifier: (input: I) => string,
): OutboundPort<I> {
	if (!(port.send instanceof Function && port.query instanceof Function))
		throw new TypeError("Outbound operations require send and query.");
	return {
		async send(input, signal) {
			validateOperation(input);
			requireText(identifier(input));
			return sendOnce(signal, async () =>
				readStart(await port.send(input, signal)),
			);
		},
		query: checkedQuery(port),
	};
}

export function acceptsRefund(port: RefundPort, money: PaymentMoney) {
	return money.amount % (port.amountStep?.[money.currency] ?? 1) === 0;
}

function bindRefund(port: RefundPort): RefundPort {
	const amountStep = Object.freeze({ ...port.amountStep });
	for (const [currency, amount] of Object.entries(amountStep)) {
		if (!isCurrency(currency))
			throw new TypeError("Expected a supported refund currency.");
		validateMoney({ currency, amount });
	}
	const bound = outbound(port, (input) => input.originalTransactionId);
	const refund: RefundPort = {
		amountStep,
		async send(input, signal) {
			if (!acceptsRefund(refund, input.money))
				return { type: "refused", providerCode: "REFUND_AMOUNT_OFF_STEP" };
			return bound.send(input, signal);
		},
		query: bound.query,
	};
	return Object.freeze(refund);
}

export function acceptsPayout(
	port: PayoutSettings | undefined,
	{ amount, currency }: PaymentMoney,
) {
	if (!port?.currencies.includes(currency)) return false;
	const rule = port.rules?.[currency];
	return (
		!rule ||
		(amount >= rule.min && amount <= rule.max && amount % rule.step === 0)
	);
}

type PayoutOptions = Pick<
	ConnectedProvider,
	"payoutCurrencies" | "payoutRules" | "normalizeRecipient" | "splitPayout"
>;

export function payoutSettings(
	port: PayoutPort,
	options: PayoutOptions,
): PayoutSettings {
	const { currencies = options.payoutCurrencies, rules = options.payoutRules } =
		port;
	if (
		(options.payoutRules !== undefined && rules !== options.payoutRules) ||
		(options.payoutCurrencies !== undefined &&
			currencies !== options.payoutCurrencies)
	)
		throw new TypeError("Declare payout currencies and limits in one place.");
	if (
		!Array.isArray(currencies) ||
		!currencies.length ||
		new Set(currencies).size !== currencies.length ||
		!Array.from(currencies).every((value) => isText(value) && isCurrency(value))
	)
		throw new TypeError(
			"A payout provider must specify its payout currencies.",
		);
	if (
		rules !== undefined &&
		(Object(rules) !== rules ||
			![null, Object.prototype].includes(Object.getPrototypeOf(rules)))
	)
		throw new TypeError("Expected payout limits by currency.");
	const limits = Object.entries(rules ?? {}).map(([currency, rule]) => {
		if (
			!isCurrency(currency) ||
			!currencies.includes(currency) ||
			!rule ||
			![rule.step, rule.min, rule.max].every(
				(limit) => Number.isSafeInteger(limit) && limit > 0,
			) ||
			rule.max - (rule.max % rule.step) < rule.min
		)
			throw new TypeError(
				"Expected valid payout limits for a supported currency.",
			);
		return [
			currency,
			Object.freeze({ step: rule.step, min: rule.min, max: rule.max }),
		] as const;
	});
	return Object.freeze({
		currencies: Object.freeze([...currencies]),
		rules: rules && Object.freeze(Object.fromEntries(limits)),
		normalizeRecipient:
			port.normalizeRecipient?.bind(port) ??
			options.normalizeRecipient?.bind(options),
		splitPayout: port.splitPayout ?? options.splitPayout,
	});
}

function bindPayout(port: PayoutPort, options: PayoutOptions): PayoutPort {
	const bound = outbound(port, (input) => input.destination);
	if (
		port.currencies === undefined &&
		options.payoutCurrencies === undefined &&
		port.rules === undefined &&
		options.payoutRules === undefined
	)
		return bound;
	const settings = payoutSettings(port, options);
	return Object.freeze<PayoutPort>({
		...settings,
		async send(input, signal) {
			if (!acceptsPayout(settings, input.money))
				return { type: "refused", providerCode: "PAYOUT_UNAVAILABLE" };
			return bound.send(input, signal);
		},
		query: bound.query,
	});
}

export function bindOperations(
	methods: PaymentMethods,
	ports: ProviderOperations<CollectInput> & PayoutOptions,
	experience: CheckoutExperience,
): ProviderOperations {
	const { collect, observe, refund, payout } = ports;
	const active = Object.values(methods);
	const operations: ProviderOperations = {};
	if (active.some((method) => method.flow !== "PAYER_TRANSFER")) {
		if (
			!(collect?.send instanceof Function && collect.query instanceof Function)
		)
			throw new TypeError("Collection requires send and query.");
		operations.collect = {
			async send(input, signal) {
				const { method, request } = collectionRequest(
					methods,
					experience,
					input,
				);
				return sendOnce(signal, async () => {
					const result = await collect.send(request, signal);
					if (result.type !== "started") return readStart(result);
					requireText(result.providerReference);
					return {
						type: result.type,
						providerReference: result.providerReference,
						nextAction: readAction(method, result.nextAction),
						...readEvidence(result),
					};
				});
			},
			query: checkedQuery(collect),
		};
	}
	if (active.some((method) => method.flow === "PAYER_TRANSFER")) {
		if (
			!(
				observe?.prepare instanceof Function && observe.scan instanceof Function
			)
		)
			throw new TypeError("Transfers require prepare and scan.");
		operations.observe = {
			head: observe.head?.bind(observe),
			lookup: observe.lookup?.bind(observe),
			async prepare(input, signal) {
				const method = validateMethod(methods, input);
				if (method.flow !== "PAYER_TRANSFER")
					throw new TypeError("Expected a transfer method.");
				const { amount, currency } = input.money;
				const action = await observe.prepare(input, signal);
				const { type, network, reference, expiresAt } = action;
				requireText(network);
				if (
					action.money.currency !== currency ||
					action.money.amount !== amount
				)
					throw new RangeError("Transfer instructions must match the payment.");
				if (type === "pay_with_reference") {
					requireText(action.account);
					requireText(action.reference);
					return {
						type,
						account: action.account,
						network,
						reference: action.reference,
						expiresAt: validDate(expiresAt),
						money: { amount, currency },
					};
				}
				const { asset, recipient } = action;
				if (type !== "send_transfer")
					throw new TypeError("Expected transfer instructions.");
				validateAsset(asset, action.money.currency);
				requireText(recipient);
				if (reference !== undefined) requireText(reference);

				const instructions: typeof action = {
					type,
					asset,
					network,
					recipient,
					expiresAt: validDate(expiresAt),
					money: { amount, currency },
				};
				if (reference !== undefined) instructions.reference = reference;
				return instructions;
			},
			async scan(input, signal) {
				const method = paymentMethod(methods, input.method);
				if (method.flow !== "PAYER_TRANSFER")
					throw new TypeError("Expected a transfer method.");
				const page = await observe.scan(input, signal);
				requireText(page.cursor);
				if (!Array.isArray(page.transfers))
					throw new TypeError("Expected a list of transfers.");
				const transfers: TransferFact[] = [];
				for (const fact of page.transfers) {
					if (fact.type !== "transfer")
						throw new TypeError("Expected a transfer.");
					const transfer = readTransfer(fact);
					if (!method.currencies.includes(transfer.value.currency))
						throw new TypeError("Unexpected transfer for this method.");
					transfers.push(transfer);
				}
				if (page.dropped === undefined)
					return { cursor: page.cursor, transfers };
				if (!Array.isArray(page.dropped) || !page.dropped.every(isText))
					throw new TypeError("Expected dropped receipt identifiers.");
				return { cursor: page.cursor, transfers, dropped: [...page.dropped] };
			},
		};
	}
	if (refund) operations.refund = bindRefund(refund);
	if (payout) operations.payout = bindPayout(payout, ports);
	return Object.freeze(operations);
}
