import { ApiError } from "@senly/errors";
import type {
	PaymentMethods,
	PaymentProvider,
	ProviderRegistry as ConfiguredRegistry,
} from "@senly/provider";
import { currencyExponent, parseCurrency } from "@senly/shared";

import type { PaymentAttemptRecord } from "@/core/types/context";

import { promptTiming } from "./attempts/windows";
import type {
	PaymentProviderAdapter,
	ProviderDescription,
	ProviderNetwork,
	ProviderAsset,
} from "./contract";
import { normalizeChannelPhone } from "./phone";

const unavailable = () =>
	new ApiError(
		"The phone payment option is unavailable for this payment.",
		"PAYMENT_METHOD_INACTIVE",
		409,
	);
const checkEveryMs = 15_000;

export class ConfiguredPrompt implements PaymentProviderAdapter {
	private constructor(
		readonly registry: ConfiguredRegistry,
		readonly id: string,
		private readonly networks: readonly ProviderNetwork[],
		methods: PaymentMethods,
	) {
		for (const [channel, method] of Object.entries(methods)) {
			if (method.flow !== "PUSH_PROMPT" || !method.normalizePhone) continue;
			const network = method.network ?? channel;
			const stored = this.normalizers.get(network);
			if (stored && stored !== method.normalizePhone)
				throw new TypeError(
					"Prompt channels sharing a network must use the same phone normalizer.",
				);
			this.normalizers.set(network, method.normalizePhone);
		}
	}

	private readonly normalizers = new Map<
		string,
		(phone: string) => string | null
	>();
	normalizePayer(network: string, phone: string) {
		const normalize = this.normalizers.get(network);
		return normalizeChannelPhone(phone, normalize);
	}

	static from(
		registry: ConfiguredRegistry,
		definitions: Readonly<Record<string, PaymentProvider>>,
	) {
		return registry.sources.flatMap((source) => {
			const provider = definitions[source.registration];
			if (
				!provider ||
				provider.id !== source.providerId ||
				source.testClock !== null
			)
				return [];
			const methods = registry.methods[source.registration];
			if (!methods) return [];
			const networks = promptNetworks(
				source.account,
				source.mode === "test",
				methods,
			);
			return networks.length
				? [
						new ConfiguredPrompt(
							registry,
							source.registration,
							networks,
							methods,
						),
					]
				: [];
		});
	}

	readonly errors: PaymentProviderAdapter["errors"] = {
		codes: {
			collect: new Map(),
			refund: new Map(),
			payout: new Map(),
			balance: new Map(),
		},
		fallback: "unknown_error",
	};

	describe(): ProviderDescription {
		return {
			networks: this.networks,
			refunds: this.registry.refundSources.some(
				(source) => source.registration === this.id,
			)
				? "provider"
				: "none",
			partialRefunds: false,
			timing: {
				...promptTiming(),
				checksAfterMs: [checkEveryMs],
				checkEveryMs,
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

	async prepare(attempt: PaymentAttemptRecord, signal?: AbortSignal) {
		const { payments } = this.registry;
		if (
			attempt.provider !== this.id ||
			attempt.flow !== "PUSH_PROMPT" ||
			!attempt.reference ||
			!attempt.payer_identifier ||
			attempt.payer_type !== "phone" ||
			attempt.payer_removed_at ||
			attempt.asset_unit !== attempt.currency ||
			attempt.asset_amount !== BigInt(attempt.amount)
		)
			throw unavailable();
		const quote = {
			collectOnly: true,
			sessionId: attempt.payment_intent_id,
			money: {
				amount: attempt.amount,
				currency: parseCurrency(attempt.currency),
			},
		};
		const [option, other] = payments
			.options(quote)
			.filter(
				(candidate) =>
					candidate.flow === "PUSH_PROMPT" &&
					candidate.network === attempt.network,
			);
		if (!option || other) throw unavailable();
		const plan = await payments.prepare(
			{
				...quote,
				optionId: option.id,
				reference: attempt.reference,
				idempotencyKey: attempt.id,
				payer: { phone: attempt.payer_identifier },
			},
			signal,
		);
		if (plan.type !== "ready") return plan;
		const { binding } = plan.attempt;
		if (
			binding.flow !== "PUSH_PROMPT" ||
			binding.registration !== this.id ||
			binding.account !== attempt.account
		)
			throw unavailable();
		return { ...plan, label: option.label };
	}
}

export function promptNetworks(
	account: string,
	testnet: boolean,
	methods: PaymentMethods,
) {
	const networks = new Map<string, ProviderNetwork>();
	for (const [channel, method] of Object.entries(methods)) {
		if (method.flow !== "PUSH_PROMPT") continue;
		const id = method.network ?? channel;
		const assets = method.currencies.map((currency): ProviderAsset => {
			const maximum = method.maximumAmount?.[currency];
			return {
				id: currency,
				symbol: currency,
				unit: currency,
				decimals: currencyExponent(currency),
				step: BigInt(method.amountStep?.[currency] ?? 1),
				min: BigInt(method.minimumAmount?.[currency] ?? 1),
				max: maximum === undefined ? null : BigInt(maximum),
			};
		});
		const existing = networks.get(id);
		networks.set(id, {
			id,
			slug: id,
			name: method.name,
			family: method.type,
			methodType: "mobile_money",
			testnet,
			payer: { type: "phone", prefixes: ["+"] },
			accounts: [account],
			acceptsUnsolicited: false,
			expectedWaitSeconds: { min: 0, max: checkEveryMs / 1000 },
			explorerName: null,
			explorerTxTemplate: null,
			flow: "PUSH_PROMPT",
			assets: [...(existing?.assets ?? []), ...assets],
		});
	}
	return [...networks.values()];
}
