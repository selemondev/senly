import {
	type PaymentMethod,
	type ProviderRegistry,
	providersByKey,
} from "@senly/provider";
import { isCurrency } from "@senly/shared";

import {
	PAYOUT_AMOUNT_MAX,
	payoutTermsSchema,
	type PayoutTerms,
} from "./contract";
import type { DomainContext, DomainPaymentRegistry } from "./read";

export type ConnectedCapabilities = Pick<
	ProviderRegistry,
	| "balanceSources"
	| "methods"
	| "refundSteps"
	| "payoutSources"
	| "callbacks"
	| "refundSources"
>;

type ProviderContext = Pick<DomainContext, "paymentRegistry" | "options">;

function definitions(ctx: ProviderContext) {
	return (
		ctx.paymentRegistry?.definitions ??
		providersByKey(ctx.options?.providers ?? [])
	);
}

export const payoutBalanceApps = (
	registry: DomainPaymentRegistry | undefined,
) => {
	const configured = registry?.configured;
	if (configured)
		return configured.balanceSources.flatMap((source) =>
			source.testClock === null
				? [{ provider: source.registration, app: source.registration }]
				: [],
		);
	const apps = registry?.accountBalanceApps?.();
	return apps?.payout ? [{ provider: apps.provider, app: apps.payout }] : [];
};

export const registeredChannels = (ctx: ProviderContext, key: string) => {
	const definition = definitions(ctx)[key];
	const methods =
		ctx.paymentRegistry?.configured?.methods?.[key] ??
		(definition && "methods" in definition ? definition.methods : {});
	return Object.entries(methods);
};

type PayoutRules = NonNullable<
	ReturnType<NonNullable<DomainPaymentRegistry["customerPayout"]>>
>;

const availablePayouts = (
	ctx: ProviderContext,
	testClock: boolean,
	storedProvider?: string,
): PayoutRules[] => {
	const { paymentRegistry: registry, options } = ctx;
	if (testClock && !options?.testClocks) return [];
	if (!testClock && registry?.configured?.payoutSources) {
		return registry.configured.payoutSources
			.filter(
				(source) => !storedProvider || source.registration === storedProvider,
			)
			.flatMap(({ registration: provider, currencies, rules }) =>
				currencies.map((currency) => ({
					provider,
					currency,
					min: 1,
					step: 1,
					max: null,
					...rules?.[currency],
				})),
			);
	}
	if (testClock && options?.providers) {
		return Object.entries(definitions(ctx)).flatMap(([provider, definition]) =>
			"methods" in definition
				? Object.values(definition.methods).flatMap((method) =>
						method.simulation?.payoutFailures
							? method.currencies.map((currency) => ({
									provider,
									currency,
									step: method.amountStep?.[currency] ?? 1,
									min: method.minimumAmount?.[currency] ?? 1,
									max: method.maximumAmount?.[currency] ?? null,
								}))
							: [],
					)
				: [],
		);
	}
	const rules = registry?.customerPayout?.({
		testClock,
		provider: storedProvider,
	});
	return rules ? [rules] : [];
};

export const phonePayoutTerms = (
	ctx: ProviderContext,
	testClock: boolean,
	storedProvider?: string,
): PayoutTerms[] => {
	const candidates = availablePayouts(ctx, testClock, storedProvider);
	const limits =
		storedProvider === undefined ? ctx.options?.payouts : undefined;
	const byCurrency = Map.groupBy(candidates, (rule) => rule.currency);
	return [...byCurrency.values()].flatMap((group) => {
		const rules = group[0];
		if (!rules || group.length !== 1 || rules.step <= 0) return [];
		const { currency, step, provider } = rules;
		const ceiling = Math.min(
			PAYOUT_AMOUNT_MAX,
			rules.max ?? PAYOUT_AMOUNT_MAX,
			limits?.maxAmount?.find((entry) => entry.currency === currency)?.amount ??
				PAYOUT_AMOUNT_MAX,
			limits?.dailyLimit?.find((entry) => entry.currency === currency)
				?.amount ?? PAYOUT_AMOUNT_MAX,
		);
		const max = Math.floor(ceiling / step) * step;
		const min = Math.ceil(Math.max(1, rules.min) / step) * step;
		if (min > max) return [];
		const result = payoutTermsSchema.safeParse({
			provider,
			currency,
			min,
			max,
			step,
		});
		return result.success ? [result.data] : [];
	});
};

export const simulatedPorts = (methods: readonly PaymentMethod[]) => {
	const ports = new Set<"collect" | "refund" | "payout" | "observe">();
	for (const { simulation, refundable } of methods) {
		if (!simulation) continue;
		ports.add("collect");
		if (simulation.transfer) ports.add("observe");
		if (simulation.payoutFailures) ports.add("payout");
		if (refundable !== false && Object.keys(simulation.refundStep ?? {}).length)
			ports.add("refund");
	}
	return [...ports];
};

export const registeredRefund = (
	ctx: ProviderContext,
	provider: string,
	network: string | null,
	currency: string,
	testClock: boolean,
	flow?: string,
	channel?: string | null,
) => {
	const connected = ctx.paymentRegistry.configured;
	const definition = definitions(ctx)[provider];
	if (
		testClock
			? !definition || !("methods" in definition)
			: !connected?.methods?.[provider]
	)
		return undefined;
	if (
		!isCurrency(currency) ||
		!network ||
		(testClock && !ctx.options?.testClocks)
	)
		return null;
	const channels =
		testClock && definition && "methods" in definition
			? Object.entries(definition.methods)
			: registeredChannels(ctx, provider);
	for (const [id, method] of channels) {
		if (
			(channel === undefined
				? (method.network ?? id) !== network
				: channel !== id) ||
			method.flow === "PAYER_TRANSFER" ||
			method.refundable === false ||
			(flow !== undefined && flow !== method.flow) ||
			!method.currencies.includes(currency)
		)
			continue;
		const steps = connected?.refundSteps?.[provider];
		const step = testClock
			? method.simulation?.refundStep?.[currency]
			: steps && (steps[currency] ?? 1);
		if (step && Number.isSafeInteger(step) && step > 0)
			return {
				mode: "provider" as const,
				network: method.network ?? id,
				networkName: method.name,
				partialRefunds: true,
				externalReversal: false,
				strictStep: true as const,
				step,
			};
	}
	return null;
};
