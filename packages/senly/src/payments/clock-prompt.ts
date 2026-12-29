import { createHash } from "node:crypto";

import type { PaymentMethod, PaymentProvider } from "@senly/provider";
import type { Currency } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { currentClock, now } from "@/core/context/clock";
import { PAYMENT_STATUS_CHECK_DELAY_MS } from "@/core/db/adapters/internal/adapter-constants";
import type {
	PaymentContext,
	PaymentAttemptRecord,
} from "@/core/types/context";

import { promptTiming } from "./attempts/windows";
import { promptNetworks } from "./configured-prompt";
import type {
	CollectPort,
	PaymentProviderAdapter,
	ProviderDescription,
} from "./contract";
import { normalizeChannelPhone } from "./phone";

const referenceFor = (
	clock: string,
	provider: string,
	network: string,
	reference: string,
) =>
	"sim_" +
	createHash("sha256")
		.update(JSON.stringify([clock, provider, network, reference]))
		.digest("hex")
		.slice(0, 32);

type Stores = Pick<PaymentContext, "adapter" | "internalAdapter">;

export class ClockPrompt implements PaymentProviderAdapter {
	readonly collect: CollectPort;
	readonly errors: PaymentProviderAdapter["errors"];
	private readonly methods = new Map<string, PaymentMethod>();
	private readonly networks: ProviderDescription["networks"];

	static from(id: string, provider: PaymentProvider, stores: Stores) {
		const methods = Object.entries(provider.methods).filter(
			([, method]) => method.flow === "PUSH_PROMPT" && method.simulation,
		);
		if (!methods.length) return null;
		return new ClockPrompt(id, methods, provider.paymentErrors?.(), stores);
	}

	private constructor(
		readonly id: string,
		methods: [string, PaymentMethod][],
		errors: PaymentProviderAdapter["errors"] | undefined,
		{ adapter, internalAdapter: store }: Stores,
	) {
		this.errors = errors
			? { ...errors, providerId: id }
			: {
					codes: {
						collect: new Map(),
						refund: new Map(),
						payout: new Map(),
						balance: new Map(),
					},
					fallback: "unknown_error",
				};
		this.networks = promptNetworks(
			"simulation:" + id,
			true,
			Object.fromEntries(methods),
		);
		for (const [channel, method] of methods) {
			const network = method.network ?? channel;
			if (this.methods.has(network))
				throw new TypeError(
					"Each simulated prompt must have a distinct network.",
				);
			this.methods.set(network, method);
		}
		this.collect = {
			normalizePayer: (network, phone) => {
				const method = this.methods.get(network);
				if (!method) return null;
				return normalizeChannelPhone(phone, method.normalizePhone);
			},
			prepare: () => ({ type: "refused", code: "unsupported" }),
			lookup: async () => ({ status: "not_found" }),
			send: async (input, signal) => {
				const clock = currentClock().testClockId;
				const method = this.methods.get(input.network);
				const simulation = method?.simulation;
				if (
					!simulation ||
					!clock ||
					!this.accepts(input.network, input.assetId, input.amount)
				)
					return { type: "not_sent", reason: "request_not_sent" };
				const providerReference = referenceFor(
					clock,
					id,
					input.network,
					input.reference,
				);
				return runWithTransaction(
					adapter,
					async () => {
						const intent = await store.findPaymentIntentById(
							input.paymentIntentId,
						);
						if (
							!intent ||
							intent.test_clock_id !== clock ||
							intent.currency !== input.assetId ||
							BigInt(intent.amount) !== input.amount
						)
							throw new Error(
								"The simulated payment does not match this clock.",
							);
						if (!(await store.findSimulatedResult(clock, providerReference))) {
							const outcome =
								(await store.takeTestClockOutcome(
									clock,
									"payment",
									input.network,
								)) ?? simulation.outcome(input.payer);
							if (
								outcome !== "success" &&
								!Object.hasOwn(simulation.failures, outcome)
							)
								throw new Error("Unknown simulated payment outcome.");
							await store.recordSimulatedResult(
								clock,
								providerReference,
								outcome,
								now(),
							);
						}
						signal.throwIfAborted();
						return { type: "started" as const, providerReference };
					},
					{ requireTransaction: true },
				);
			},
			query: async (input, signal) => {
				const clock = currentClock().testClockId;
				const simulation = this.methods.get(input.network)?.simulation;
				const ref = input.providerReference;
				const missing = { status: "not_found" as const, raw: null };
				if (
					!clock ||
					!simulation ||
					ref !== referenceFor(clock, id, input.network, input.reference)
				)
					return missing;
				const attempt = await store.findPaymentAttemptByProviderReference(
					id,
					ref,
				);
				if (
					!attempt ||
					attempt.account !== "simulation:" + id ||
					attempt.reference !== input.reference ||
					attempt.network !== input.network
				)
					return missing;
				const intent = await store.findPaymentIntentById(
					attempt.payment_intent_id,
				);
				if (
					intent?.test_clock_id !== clock ||
					intent.currency !== attempt.currency ||
					attempt.asset_id !== intent.currency ||
					!this.accepts(
						attempt.network,
						attempt.asset_id,
						attempt.asset_amount,
					) ||
					intent.amount !== attempt.amount ||
					attempt.asset_amount !== BigInt(attempt.amount)
				)
					return missing;
				const outcome = await store.findSimulatedResult(clock, ref);
				signal.throwIfAborted();
				if (!outcome) return missing;
				if (outcome === "no_response") {
					if (!attempt.sent_at) return missing;
					if (
						now().getTime() - attempt.sent_at.getTime() <
						PAYMENT_STATUS_CHECK_DELAY_MS
					)
						return { status: "pending", raw: null };
				}
				if (outcome !== "success")
					return {
						status: "failed",
						providerCode: simulation.failures[outcome],
						raw: null,
					};
				return {
					status: "succeeded",
					amount: attempt.asset_amount,
					receipt: ref,
					payer: attempt.payer_identifier,
					raw: { transaction: ref },
				};
			},
		};
	}

	async issue(
		attempt: PaymentAttemptRecord,
		network: string,
		at: Date,
		signal?: AbortSignal,
	) {
		const payer = attempt.payer_identifier;
		if (
			!this.collect.send ||
			!currentClock().testClockId ||
			attempt.provider !== this.id ||
			attempt.network !== network ||
			attempt.account !== "simulation:" + this.id ||
			attempt.flow !== "PUSH_PROMPT" ||
			!payer ||
			attempt.payer_type !== "phone" ||
			attempt.payer_removed_at !== null ||
			!attempt.reference ||
			attempt.currency !== attempt.asset_id ||
			attempt.asset_unit !== attempt.currency ||
			BigInt(attempt.amount) !== attempt.asset_amount
		) {
			throw new Error("Invalid simulated payment attempt.");
		}
		const result = await this.collect.send(
			{
				paymentIntentId: attempt.payment_intent_id,
				reference: attempt.reference,
				idempotencyKey: attempt.id,
				network,
				assetId: attempt.asset_id,
				payer,
				amount: attempt.asset_amount,
				now: at,
			},
			signal ?? new AbortController().signal,
		);
		if (result.type !== "started")
			throw new Error("Could not issue a simulated payment.");
		return result.providerReference;
	}

	accepts(network: string, assetId: string, amount: bigint) {
		const asset = this.networks
			.find((item) => item.id === network)
			?.assets.find((item) => item.id === assetId);
		return (
			!!asset &&
			amount >= asset.min &&
			(asset.max === null || amount <= asset.max) &&
			amount % asset.step === 0n
		);
	}

	refundSimulation(
		clock: string,
		attempt: PaymentAttemptRecord,
		currency: Currency,
	) {
		if (
			attempt.flow !== "PUSH_PROMPT" ||
			attempt.provider !== this.id ||
			attempt.account !== "simulation:" + this.id ||
			!attempt.reference ||
			attempt.asset_id !== currency ||
			attempt.asset_amount !== BigInt(attempt.amount) ||
			attempt.provider_reference !==
				referenceFor(clock, this.id, attempt.network, attempt.reference)
		)
			return;
		const method = this.methods.get(attempt.network);
		if (method?.refundable === false) return;
		const simulation = method?.simulation;
		const step = simulation?.refundStep?.[currency];
		if (step) return { step, failures: simulation?.refundFailures };
	}
	payoutSimulations(currency: Currency) {
		return [...this.methods].flatMap(([network, method]) => {
			const simulation = method.simulation;
			const failures = simulation?.payoutFailures;
			if (!simulation || !failures || !method.currencies.includes(currency))
				return [];
			return [
				{
					provider: this.id,
					network,
					step: method.amountStep?.[currency] ?? 1,
					normalizeRecipient: (value: string) =>
						this.collect.normalizePayer(network, value),
					accepts: (amount: number) =>
						this.accepts(network, currency, BigInt(amount)),
					outcome: simulation.outcome,
					failures,
				},
			];
		});
	}

	transfer(network: string) {
		return this.methods.get(network)?.simulation?.transfer;
	}

	describe(): ProviderDescription {
		const payoutCurrencies = [...this.methods.values()].flatMap((method) =>
			method.simulation?.payoutFailures ? method.currencies : [],
		);
		return {
			networks: this.networks,
			customerPayoutCurrency:
				payoutCurrencies.length === 1 ? payoutCurrencies[0] : undefined,
			refunds: "none",
			partialRefunds: false,
			timing: {
				...promptTiming(),
				checksAfterMs: [PAYMENT_STATUS_CHECK_DELAY_MS],
				checkEveryMs: PAYMENT_STATUS_CHECK_DELAY_MS,
				hintChecksAfterMs: [],
				unknownOutcomeFailAfterMs: null,
				silentQueryAfterMs: null,
				receiptChecksAfterMs: {},
			},
		};
	}
	async check() {
		return {
			outcome: "inconclusive" as const,
			code: null,
			results: [],
			latestTime: null,
		};
	}
}
