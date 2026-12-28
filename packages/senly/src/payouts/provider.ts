import { ApiError } from "@senly/errors";
import { ProviderRequestStatus } from "@senly/machines";
import { type Currency, money } from "@senly/shared";
import * as z from "zod";

import { ClockPrompt } from "@/core/payments/clock-prompt";
import { assertProviderFunding } from "@/core/payments/inbound/configured";
import { checkProviderState } from "@/core/providers/configured";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type {
	PaymentContext,
	PayoutRecord,
	InternalAdapter,
} from "@/core/types/context";

import { isPayoutReconciliationPending } from "./send-state";

const unsupported = () =>
	new ApiError(
		"A payout requires one available provider for the selected currency.",
		"PAYMENT_CAPABILITY_UNSUPPORTED",
		409,
	);
const bindingSchema = z.object({
	binding: z.object({
		registration: z.string(),
		providerId: z.string(),
		mode: z.enum(["live", "test"]),
		merchant: z.string(),
		testClock: z.null(),
		account: z.string(),
		version: z.literal(1),
		operation: z.literal("payout"),
		channel: z.tuple([]),
		selection: z.string(),
		flow: z.null(),
		fingerprint: z.string(),
	}),
	customerId: z.string(),
	fromBalance: z.boolean(),
	claimed: z.literal(true).optional(),
	evidence: z.string().optional(),
});

function payoutSource(ctx: PaymentContext, currency: Currency) {
	const sources = ctx.paymentRegistry.configured?.payoutSources.filter((s) =>
		s.currencies.includes(currency),
	);
	if (sources?.length !== 1 || !sources[0]) throw unsupported();
	return sources[0];
}

function clockSource(ctx: PaymentContext, clock: string, currency: Currency) {
	const registry = ctx.paymentRegistry;
	const matches = Object.keys(ctx.options.providers ?? {}).flatMap((id) => {
		if (!registry.has(id, clock)) return [];
		const twin = registry.adapter(id, clock);
		return twin instanceof ClockPrompt ? twin.payoutSimulations(currency) : [];
	});
	if (matches.length !== 1 || !matches[0]) throw unsupported();
	return matches[0];
}

function clockState(
	clock: string,
	provider: string,
	network: string,
	reference: string,
	amount: number,
	currency: Currency,
	destination: string,
	customerId: string,
	fromBalance: boolean,
) {
	return JSON.stringify({
		kind: "simulated_payout",
		clock,
		provider,
		network,
		reference,
		amount,
		currency,
		destination,
		customerId,
		fromBalance,
	});
}

export async function resolveClockPayout(
	ctx: PaymentContext,
	row: PayoutRecord,
	sealed: string,
) {
	const clock = row.test_clock_id;
	if (!clock) throw unsupported();
	const source = clockSource(ctx, clock, row.currency);
	const definition = ctx.options.providers?.[source.provider];
	if (
		!definition ||
		!("errorFor" in definition) ||
		source.provider !== row.provider ||
		!source.accepts(row.amount) ||
		clockState(
			clock,
			row.provider,
			source.network,
			row.originator_conversation_id,
			row.amount,
			row.currency,
			row.phone_number,
			row.customer_id,
			row.from_balance,
		) !== openSecret(sealed, ctx.secret) ||
		(await ctx.internalAdapter.findCustomerById(row.customer_id))
			?.test_clock_id !== clock
	)
		throw unsupported();
	return { ...source, clock, errorFor: definition.errorFor };
}

export function payoutRecipient(
	ctx: PaymentContext,
	currency: Currency,
	value: string,
	clock?: string | null,
) {
	const { normalizeRecipient } = clock
		? clockSource(ctx, clock, currency)
		: payoutSource(ctx, currency);
	const phone = normalizeRecipient ? normalizeRecipient(value) : value.trim();
	if (!phone || (!normalizeRecipient && !/^\+?[0-9]{7,15}$/.test(phone)))
		throw new ApiError(
			"Check the payout recipient phone number.",
			"PAYOUT_RECIPIENT_MISSING",
			400,
		);
	return phone;
}

export function payoutStep(
	ctx: PaymentContext,
	currency: Currency,
	clock?: string | null,
) {
	if (clock) return clockSource(ctx, clock, currency).step;
	return payoutSource(ctx, currency).rules?.[currency]?.step ?? 1;
}

export async function preparePayout(
	ctx: PaymentContext,
	amount: number,
	currency: Currency,
	destination: string,
	customerId: string,
	fromBalance: boolean,
	testClock: false | string,
) {
	const reference = crypto.randomUUID();
	if (testClock !== false) {
		const source = clockSource(ctx, testClock, currency);
		if (
			!source.accepts(amount) ||
			source.normalizeRecipient(destination) !== destination
		)
			throw unsupported();
		return {
			provider: source.provider,
			originator_conversation_id: reference,
			configured_payout: sealSecret(
				clockState(
					testClock,
					source.provider,
					source.network,
					reference,
					amount,
					currency,
					destination,
					customerId,
					fromBalance,
				),
				ctx.secret,
				"field-encryption",
			),
		};
	}
	const configured = ctx.paymentRegistry.configured;
	if (!configured) throw unsupported();
	await checkProviderState(ctx);
	const value = money(amount, currency);
	const options = configured.payments.payoutOptions(value);
	const option = options[0];
	if (options.length !== 1 || !option) throw unsupported();
	const plan = configured.payments.payout.prepare({
		optionId: option.id,
		money: value,
		destination,
		reference,
		idempotencyKey: reference,
	});
	if (plan.kind !== "ready") throw unsupported();
	const { binding } = plan.attempt;
	return {
		provider: binding.registration,
		originator_conversation_id: reference,
		configured_payout: sealSecret(
			JSON.stringify(bindingSchema.parse({ binding, customerId, fromBalance })),
			ctx.secret,
			"field-encryption",
		),
	};
}

export async function resolveConfiguredPayout(
	ctx: PaymentContext,
	row: PayoutRecord,
	sealed: string,
	operation: "send" | "query" = "send",
) {
	const registry = ctx.paymentRegistry.configured;
	if (!registry || row.test_clock_id !== null) throw unsupported();
	if (
		operation === "send" &&
		(await ctx.internalAdapter.findCustomerById(row.customer_id))
			?.test_clock_id !== null
	)
		throw unsupported();
	await checkProviderState(ctx);
	const state = bindingSchema.parse(JSON.parse(openSecret(sealed, ctx.secret)));
	const reference = row.originator_conversation_id;
	const port = registry.payments.payout;
	if (
		state.customerId !== row.customer_id ||
		state.fromBalance !== row.from_balance ||
		state.binding.registration !== row.provider
	)
		throw unsupported();
	if (
		operation === "send" &&
		!registry.payoutSources.some(
			(source) =>
				source.registration === row.provider &&
				source.currencies.includes(row.currency),
		)
	)
		throw unsupported();
	const plan = port.resume({
		binding: state.binding,
		money: money(row.amount, row.currency),
		destination: row.phone_number,
		reference,
		idempotencyKey: reference,
	});
	if (plan.kind !== "ready") throw unsupported();
	return { port, attempt: plan.attempt, state };
}

export function samePayout(current: PayoutRecord, expected: PayoutRecord) {
	return (
		current.provider === expected.provider &&
		current.customer_id === expected.customer_id &&
		current.originator_conversation_id ===
			expected.originator_conversation_id &&
		current.phone_number === expected.phone_number &&
		current.from_balance === expected.from_balance &&
		current.currency === expected.currency &&
		current.amount === expected.amount &&
		current.test_clock_id === expected.test_clock_id
	);
}

type SendState = NonNullable<
	Awaited<ReturnType<InternalAdapter["findPayoutSendState"]>>
>;
export function isPayoutUnsent(
	ctx: PaymentContext,
	row: PayoutRecord,
	state: SendState,
) {
	if (
		!state.configured ||
		state.send_status !== ProviderRequestStatus.NOT_SENT ||
		state.reference !== row.originator_conversation_id ||
		state.sent_at !== null ||
		row.conversation_id !== null ||
		isPayoutReconciliationPending(row)
	)
		return false;
	const saved = bindingSchema.parse(
		JSON.parse(openSecret(state.configured, ctx.secret)),
	);
	return !saved.claimed && saved.evidence === undefined;
}
export async function preflightPayout(ctx: PaymentContext, row: PayoutRecord) {
	const state = await ctx.internalAdapter.findPayoutSendState(row.id);
	if (!state?.configured) throw unsupported();
	if (row.test_clock_id !== null) {
		if (
			state.send_status !== ProviderRequestStatus.NOT_SENT ||
			state.sent_at !== null ||
			row.conversation_id !== null ||
			isPayoutReconciliationPending(row)
		)
			throw unsupported();
		await resolveClockPayout(ctx, row, state.configured);
		return;
	}
	if (!isPayoutUnsent(ctx, row, state)) throw unsupported();
	const { attempt } = await resolveConfiguredPayout(ctx, row, state.configured);
	await assertProviderFunding(ctx, attempt);
}
