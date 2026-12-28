import { randomBytes, randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import type { PaymentAttemptEvent } from "@senly/machines/payment_attempt/payment_attempt.machine";
import { isAmountMatchKey } from "@senly/provider";
import { currencyExponent, PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	attemptNextAction,
	formatNextAction,
} from "@/core/db/adapters/internal/responses/billing";
import { mergeAttemptRawWithProviderMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	CollectPort,
	NextActionBody,
	ProviderTiming,
} from "@/core/payments/contract";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { promptProvider, currentCatalog } from "@/core/providers/catalog";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptFlow,
	PaymentAttemptInsert,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
	PaymentAttemptStatusChange,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";

import {
	closedChargeSchedule,
	isConfiguredCharge,
} from "./intent-provider-state";
import {
	allocateReservationOffset,
	isReservationGroupCrowded,
	summarizeGroupOffsets,
} from "./offset-allocator";
import { movePaymentAttempt } from "./status";
import {
	promptWindowMs,
	stablecoinWindowConfig,
	promptTiming,
	transferWindowMs,
} from "./windows";

export type AttemptStores = {
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	paymentRegistry?:
		| Pick<ProviderRegistry, "timing" | "router" | "catalog">
		| undefined;
	promptTiming?:
		| ((
				provider: string,
				testClockId: string | null,
		  ) => Pick<
				ProviderTiming,
				"promptExpiresAfterMs" | "promptWatchAfterMs"
		  > | null)
		| undefined;
};

export type AttemptWriteStores = AttemptStores & {
	paymentRegistry:
		| Pick<ProviderRegistry, "timing" | "router" | "catalog">
		| undefined;
};

export type PromptAttemptIntent = {
	id: string;
	status: string;
	amount: number;
	currency: string;
	phone_number?: string | null | undefined;
	provider_metadata?: unknown;
	last_error?: unknown;
	provider?: string | null | undefined;
	test_clock_id?: string | null | undefined;
};

type AttemptChange = Omit<PaymentAttemptStatusChange, "status">;

const LIVE_STATUSES: Partial<Record<PaymentAttemptStatus, true>> = {
	STARTED: true,
	PENDING: true,
	OUTCOME_UNKNOWN: true,
};

const CLOSED_STATUSES: Partial<Record<PaymentAttemptStatus, true>> = {
	FAILED: true,
	SUPERSEDED: true,
};

export const isLivePaymentAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
) => LIVE_STATUSES[attempt.status] === true;

const ISSUE: PaymentAttemptEvent = { type: "ISSUE" };
const SEND_UNKNOWN: PaymentAttemptEvent = { type: "SEND_UNKNOWN" };
const REFERENCE_FOUND: PaymentAttemptEvent = { type: "REFERENCE_FOUND" };
const FAIL: PaymentAttemptEvent = { type: "FAIL" };
const SUPERSEDE: PaymentAttemptEvent = { type: "SUPERSEDE" };
const SETTLE: PaymentAttemptEvent = { type: "SETTLE" };
const SETTLE_LATE: PaymentAttemptEvent = { type: "SETTLE_LATE" };

const RESULT_KEYS = [
	"merchant_request_id",
	"result_code",
	"result_desc",
	"provider_callback_id",
	"provider_receipt_number",
] as const;

const HELD_REFERENCE = "held_provider_reference";

const recordSchema = z.record(z.string(), z.unknown()).catch({});

type AttemptRaw = z.output<typeof recordSchema>;

const text = z.string().min(1).optional().catch(undefined);

const attemptRawSchema = z
	.object({
		initiation_attempt: text,
		initiation_not_before: text,
		[HELD_REFERENCE]: text,
	})
	.catch({});

const rawOf = (attempt: Pick<PaymentAttemptRecord, "raw"> | undefined) =>
	recordSchema.parse(attempt?.raw);

export const promptAttemptReference = (
	attempt: Pick<PaymentAttemptRecord, "provider_reference" | "raw">,
) =>
	attempt.provider_reference ??
	attemptRawSchema.parse(attempt.raw)[HELD_REFERENCE] ??
	null;

export const promptRoundOf = (
	attempt: Pick<PaymentAttemptRecord, "id" | "raw">,
) => attemptRawSchema.parse(attempt.raw).initiation_attempt ?? attempt.id;

const keyRaw = (key: string | undefined): AttemptRaw =>
	key === undefined ? {} : { initiation_attempt: key };

export type AttemptRound = {
	attempts: readonly PaymentAttemptRecord[];
	latest: PaymentAttemptRecord | undefined;
};

export type AttemptRoundReader = Pick<
	InternalAdapter,
	| "listPaymentAttemptsForIntent"
	| "lockPaymentAttemptsForIntent"
	| "findPaymentIntentLatestAttemptId"
>;

export type PromptSendPhase =
	| "not_sent"
	| "sent_without_prompt"
	| "outcome_unknown"
	| "prompt_stored"
	| "superseded";

const intentKey = (intentId: string) =>
	addPrefix("payment_intents", stripPrefix(intentId));

const roundOf = (
	attempts: readonly PaymentAttemptRecord[],
	latestId: string | null | undefined,
): AttemptRound => ({
	attempts,
	latest: latestId
		? attempts.find(
				(attempt) => stripPrefix(attempt.id) === stripPrefix(latestId),
			)
		: undefined,
});

export const readAttemptRound = async (
	reader: AttemptRoundReader,
	intentId: string,
	options: { lock?: boolean } = {},
): Promise<AttemptRound> => {
	const id = intentKey(intentId);
	const attempts = options.lock
		? await reader.lockPaymentAttemptsForIntent(id)
		: await reader.listPaymentAttemptsForIntent(id);
	return roundOf(attempts, await reader.findPaymentIntentLatestAttemptId(id));
};

export const currentPromptRound = (round: AttemptRound) =>
	round.latest?.flow === "PUSH_PROMPT"
		? promptRoundOf(round.latest)
		: undefined;

const forKey = (
	attempts: readonly PaymentAttemptRecord[],
	key: string | undefined,
) =>
	key === undefined
		? undefined
		: attempts.findLast(
				(attempt) =>
					attempt.flow === "PUSH_PROMPT" && promptRoundOf(attempt) === key,
			);

export const promptSendPhase = (
	round: AttemptRound,
	key: string | undefined,
): PromptSendPhase => {
	const attempt =
		key !== undefined && currentPromptRound(round) === key
			? forKey(round.attempts, key)
			: undefined;
	if (!attempt) return "superseded";
	if (promptAttemptReference(attempt) !== null) return "prompt_stored";
	if (attempt.status === "OUTCOME_UNKNOWN") return "outcome_unknown";
	return attempt.sent_at === null ? "not_sent" : "sent_without_prompt";
};

export const currentPromptAttempt = (round: AttemptRound) =>
	forKey(round.attempts, currentPromptRound(round));

export const hasPromptSendClaim = async (
	reader: AttemptRoundReader,
	intentId: string,
) => {
	const round = await readAttemptRound(reader, intentId, { lock: true });
	const phase = promptSendPhase(round, currentPromptRound(round));
	return phase !== "not_sent" && phase !== "superseded";
};

export const awaitsUnrecordedPrompt = (round: AttemptRound) => {
	const key = currentPromptRound(round);
	const latest = forKey(round.attempts, key);
	return (
		latest !== undefined &&
		promptAttemptReference(latest) === null &&
		round.attempts.some(
			(attempt) =>
				attempt.flow === "PUSH_PROMPT" &&
				promptRoundOf(attempt) === key &&
				attempt.sent_at !== null &&
				promptAttemptReference(attempt) === null,
		)
	);
};

export const isUnsentPaymentIntent = async (
	reader: AttemptRoundReader,
	intent: Pick<PaymentIntentResponse, "id" | "status">,
) => {
	if (intent.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION) return false;
	const round = await readAttemptRound(reader, intent.id);
	if (
		round.latest &&
		isLivePaymentAttempt(round.latest) &&
		promptAttemptReference(round.latest) !== null
	) {
		return false;
	}
	return !round.attempts.some(
		(attempt) =>
			isLivePaymentAttempt(attempt) &&
			attempt.flow === "PUSH_PROMPT" &&
			(attempt.sent_at !== null || promptAttemptReference(attempt) !== null),
	);
};

export const promptNotBefore = (
	attempt: Pick<PaymentAttemptRecord, "raw"> | undefined,
) => {
	const notBefore = Date.parse(
		attemptRawSchema.parse(attempt?.raw).initiation_not_before ?? "",
	);
	return Number.isNaN(notBefore) ? null : new Date(notBefore);
};

export const latestPromptAt = (
	intent: Pick<PaymentIntentResponse, "updated_at">,
	attempt: Pick<PaymentAttemptRecord, "raw" | "sent_at"> | undefined,
) =>
	Math.max(
		promptNotBefore(attempt)?.getTime() ?? 0,
		attempt?.sent_at?.getTime() ?? 0,
		// Rounding updated_at up a second can space a prompt a second longer, never shorter.
		((intent.updated_at ?? 0) + 1) * 1000,
	);

const checkoutRequestSchema = z.object({
	checkout_request_id: z.string().min(1),
});

const resultFields = (
	intent: Pick<PromptAttemptIntent, "provider_metadata">,
	explicit?: PaymentAttemptRecord["raw"],
) => {
	const metadata = recordSchema.parse(explicit ?? intent.provider_metadata);
	return Object.fromEntries(
		RESULT_KEYS.flatMap((key) =>
			metadata[key] === undefined ? [] : [[key, metadata[key]]],
		),
	);
};

const inTransaction = async <R>(
	stores: AttemptStores,
	write: () => Promise<R>,
): Promise<R> =>
	await runWithTransaction(stores.adapter, write, { requireTransaction: true });

const lockAttempts = (stores: AttemptStores, intentId: string) =>
	stores.internalAdapter.lockPaymentAttemptsForIntent(intentKey(intentId));

const keep = async (
	stores: AttemptStores,
	attempt: PaymentAttemptRecord,
	change: AttemptChange,
) => {
	const kept = await stores.internalAdapter.updatePaymentAttemptStatusIfCurrent(
		attempt.id,
		[attempt.status],
		{ ...change, status: attempt.status },
	);
	if (!kept) {
		throw new ApiError(
			`Payment attempt '${attempt.id}' left ${attempt.status} status concurrently; read it again before changing it.`,
			"INVALID_STATUS_TRANSITION",
			409,
		);
	}
	return kept;
};

const closeLive = async (
	stores: AttemptStores,
	attempts: readonly PaymentAttemptRecord[],
	event: PaymentAttemptEvent,
	change?: (attempt: PaymentAttemptRecord) => AttemptChange,
	except?: PaymentAttemptRecord,
) => {
	for (const attempt of attempts) {
		if (attempt.id !== except?.id && isLivePaymentAttempt(attempt)) {
			await movePaymentAttempt(stores, attempt, event, change?.(attempt));
		}
	}
};

const naming = async (
	stores: AttemptStores,
	intentId: string,
	reference: string,
	raw: AttemptRaw,
	provider: string,
): Promise<AttemptChange> => {
	const holder =
		await stores.internalAdapter.findPaymentAttemptByProviderReference(
			provider,
			reference,
		);
	return !holder ||
		stripPrefix(holder.payment_intent_id) === stripPrefix(intentId)
		? { provider_reference: reference, raw }
		: { raw: { ...raw, [HELD_REFERENCE]: reference } };
};

const inactivePaymentMethod = z.object({
	code: z.literal("payment_method_inactive"),
});

type AttemptFields = Partial<PaymentAttemptInsert> & {
	status: PaymentAttemptStatus;
};

function promptNetwork(
	stores: AttemptWriteStores,
	provider: string,
	currency: string,
	testClockId: string | null,
	fields: AttemptFields,
) {
	const router = stores.paymentRegistry?.router();
	const active = router
		? router
				.options({
					currency,
					alternateCurrencies: [],
					testClock: testClockId !== null,
				})
				.filter(
					(option) =>
						option.provider === provider && option.flow === "PUSH_PROMPT",
				)
				.map((option) => option.network)
		: [];
	const refused =
		fields.status === "FAILED" &&
		inactivePaymentMethod.safeParse(fields.last_error).success;
	const networks =
		!router || (refused && active.length === 0)
			? (stores.paymentRegistry?.catalog ?? currentCatalog())
					.find((entry) => entry.adapterId === provider)
					?.networks.filter(
						(network) =>
							network.flow === "PUSH_PROMPT" &&
							network.assets.some((asset) => asset.unit === currency),
					)
					.map((network) => network.id)
			: active;
	const [selected, other] = new Set(networks);
	if (!selected || other)
		throw new ApiError(
			"A phone payment requires one active network for this provider and currency.",
			"PAYMENT_METHOD_INACTIVE",
			409,
		);
	return selected;
}

const create = async (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	attempts: readonly PaymentAttemptRecord[],
	fields: AttemptFields,
	latest = true,
	crowded = false,
) => {
	const intentId = addPrefix("payment_intents", stripPrefix(intent.id));
	const flow = fields.flow ?? "PUSH_PROMPT";
	const previous = latest
		? null
		: await stores.internalAdapter.findPaymentIntentLatestAttemptId(intentId);
	const provider =
		fields.provider ??
		intent.provider ??
		promptProvider(intent.currency, stores.paymentRegistry?.catalog);
	const testClockId = intent.test_clock_id ?? null;
	const timing =
		stores.paymentRegistry?.timing(provider, testClockId) ??
		stores.promptTiming?.(provider, testClockId) ??
		promptTiming();
	const transferNetwork =
		flow === "PAYER_TRANSFER" && fields.network !== undefined
			? stores.paymentRegistry
					?.router()
					.byNetwork(fields.network, { testClock: testClockId !== null })
					?.network
			: undefined;
	const transferWindow =
		transferNetwork?.flow === "PAYER_TRANSFER"
			? transferNetwork.window
			: transferNetwork?.payWithReference;
	const window =
		flow === "PUSH_PROMPT"
			? promptWindowMs(timing)
			: transferNetwork && transferWindow
				? transferWindowMs(
						transferWindow,
						crowded,
						transferNetwork.methodType === "stablecoin"
							? stablecoinWindowConfig()
							: undefined,
					)
				: null;
	const network =
		fields.network ??
		promptNetwork(stores, provider, intent.currency, testClockId, fields);
	const givenPayer =
		fields.payer_identifier !== undefined
			? fields.payer_identifier
			: intent.phone_number !== undefined
				? intent.phone_number
				: ((await stores.internalAdapter.findPaymentIntentPayer?.(intentId))
						?.phone_number ?? null);
	const payerType =
		fields.payer_type !== undefined
			? fields.payer_type
			: givenPayer !== null
				? "phone"
				: null;
	const payerIdentifier =
		payerType === "phone" && givenPayer !== null && stores.paymentRegistry
			? stores.paymentRegistry
					.router()
					.storedPayer(network, { type: "phone", value: givenPayer })
			: givenPayer;
	const defaultNextAction =
		fields.next_action !== undefined
			? fields.next_action
			: flow === "PUSH_PROMPT"
				? formatNextAction({ type: "approve_on_phone" }, null)
				: null;
	const created = await stores.internalAdapter.createPaymentAttempt(
		{
			payment_intent_id: intentId,
			provider,
			network,
			account:
				stores.paymentRegistry
					?.router()
					.byNetwork(network, { testClock: testClockId !== null })?.network
					.accounts[0] ?? "",
			flow,
			reference: flow === "PUSH_PROMPT" ? randomUUID() : intentId,
			payer_type: payerType,
			amount: intent.amount,
			currency: intent.currency,
			asset_id: intent.currency,
			asset_symbol: intent.currency,
			asset_decimals: currencyExponent(intent.currency),
			asset_unit: intent.currency,
			asset_amount: BigInt(intent.amount),
			next_action: defaultNextAction,
			dunning_attempt: attempts.at(-1)?.dunning_attempt ?? null,
			...fields,
			payer_identifier: payerIdentifier,
		},
		window ? { window } : {},
	);
	if (previous) {
		await stores.internalAdapter.setPaymentIntentLatestAttempt(
			intentId,
			previous,
		);
	}
	return created;
};

const liveForKey = async (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	attempts: readonly PaymentAttemptRecord[],
	key: string | undefined,
) => {
	const current = forKey(attempts, key);
	if (current && isLivePaymentAttempt(current)) return current;
	await closeLive(stores, attempts, SUPERSEDE);
	return create(stores, intent, attempts, {
		status: "STARTED",
		raw: keyRaw(key),
		last_error: intent.last_error ?? null,
	});
};

export const remainderNextAction = (
	attempt: PaymentAttemptRecord,
	amount: bigint,
	collect: CollectPort | undefined,
) => {
	const action = attemptNextAction(attempt);
	const reference = action?.type === "send_transfer" ? action.reference : null;
	const payment = {
		network: attempt.network,
		asset: attempt.asset_id,
		recipient: attempt.account,
		amount,
		...(reference !== null && { reference }),
	};
	return formatNextAction(
		collect?.describePayment?.(payment) ?? {
			type: "send_transfer",
			network: attempt.network,
			assetId: attempt.asset_id,
			recipient: attempt.account,
			amount,
			paymentUri: null,
			reference,
		},
		attempt.expires_at,
	);
};

export type PreparedAttemptData = {
	provider: string;
	network: string;
	flow: PaymentAttemptFlow;
	asset_id: string;
	asset_symbol: string;
	asset_decimals: number;
	asset_unit: string;
	asset_amount: bigint;
	expected_amount?: bigint | undefined;
	asset_offset?: bigint | undefined;
	account: string;
	payer_type: "phone" | "address" | null;
	payer_identifier: string | null;
	next_action: NextActionBody | null;
	match_keys?: readonly string[] | undefined;
	exact_amount?: true | undefined;
};

export const openPromptRound = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	round: {
		notBefore?: Date | undefined;
		dunningAttempt: number | null;
		prepared?: PreparedAttemptData | undefined;
	},
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		await closeLive(stores, attempts, SUPERSEDE);
		const prepared = round.prepared;
		const fields: Parameters<typeof create>[3] = {
			status: "STARTED",
			raw: round.notBefore
				? { initiation_not_before: round.notBefore.toISOString() }
				: {},
			last_error: intent.last_error ?? null,
			dunning_attempt: round.dunningAttempt,
		};
		let matchKeysToPersist: readonly string[] = [];
		let reservationGroupId: string | null = null;
		let reservedOffset: bigint | null = null;
		let crowded = false;

		if (prepared) {
			let assetAmount = prepared.asset_amount;
			let assetOffset = prepared.asset_offset ?? 0n;
			let account = prepared.account;
			let nextAction = prepared.next_action;
			matchKeysToPersist = prepared.match_keys ?? [];

			if (prepared.flow === "PAYER_TRANSFER") {
				const owner =
					stores.paymentRegistry?.router().byNetwork(prepared.network, {
						testClock: Boolean(intent.test_clock_id),
					}) ?? null;
				const asset = owner?.network.assets.find(
					(candidate) => candidate.id === prepared.asset_id,
				);
				const shouldReserveOffset =
					prepared.exact_amount !== true &&
					asset !== undefined &&
					"reserveOffset" in asset &&
					asset.reserveOffset === true &&
					owner?.adapter.collect !== undefined &&
					stores.internalAdapter.lockPaymentReservationGroup !== undefined;

				if (shouldReserveOffset && owner?.adapter.collect) {
					const expectedAmount =
						prepared.expected_amount ?? prepared.asset_amount;
					const reservationAccount =
						account !== "" ? account : (owner.network.accounts[0] ?? "");
					const group =
						await stores.internalAdapter.lockPaymentReservationGroup({
							provider: prepared.provider,
							network: prepared.network,
							account: reservationAccount,
							asset_id: prepared.asset_id,
							step_amount: expectedAmount,
						});
					await stores.internalAdapter.freePaymentAttemptMatchKeys(
						group.id,
						now(),
					);
					const groupKeys =
						stores.internalAdapter.listPaymentAttemptMatchKeysForGroup !==
						undefined
							? await stores.internalAdapter.listPaymentAttemptMatchKeysForGroup(
									group.id,
								)
							: await stores.internalAdapter.listReservedPaymentAttemptMatchKeysForGroup(
									group.id,
								);
					const { reservedOffsets, lastReleasedAtByOffset } =
						summarizeGroupOffsets(groupKeys);
					crowded = isReservationGroupCrowded(reservedOffsets.size, asset.step);
					const nextOffset = allocateReservationOffset({
						step: asset.step,
						reservedOffsets,
						lastReleasedAtByOffset,
					});
					if (nextOffset === null) {
						throw new ApiError(
							`All payment reservation slots for this amount on ${owner.network.name} are temporarily in use. Retry shortly or use a different amount.`,
							"PAYMENT_RESERVATION_CAPACITY_EXHAUSTED",
							503,
							{ network: prepared.network, asset: prepared.asset_id },
						);
					}
					const outcome = owner.adapter.collect.prepare({
						reference: intent.id,
						network: prepared.network,
						assetId: prepared.asset_id,
						payer: prepared.payer_identifier,
						expectedAmount,
						offset: nextOffset,
						entropy: randomBytes(16),
					});
					if (outcome.kind === "refused") {
						throw new ApiError(
							`Payment could not be prepared on ${owner.network.name}`,
							outcome.code,
							400,
							{ network: prepared.network, asset: prepared.asset_id },
						);
					}
					assetAmount = outcome.amount;
					assetOffset = nextOffset;
					account = outcome.account;
					nextAction = outcome.nextAction;
					matchKeysToPersist = outcome.matchKeys;
					reservationGroupId = group.id;
					reservedOffset = nextOffset;
				}
			}

			fields.provider = prepared.provider;
			fields.network = prepared.network;
			fields.flow = prepared.flow;
			fields.account = account;
			fields.asset_id = prepared.asset_id;
			fields.asset_symbol = prepared.asset_symbol;
			fields.asset_decimals = prepared.asset_decimals;
			fields.asset_unit = prepared.asset_unit;
			fields.asset_amount = assetAmount;
			fields.asset_offset = assetOffset;
			fields.payer_type = prepared.payer_type;
			fields.payer_identifier = prepared.payer_identifier;
			if (nextAction) fields.next_action = formatNextAction(nextAction, null);
		}
		const created = await create(
			stores,
			intent,
			attempts,
			fields,
			true,
			crowded,
		);
		if (
			prepared &&
			matchKeysToPersist.length > 0 &&
			stores.internalAdapter.createPaymentAttemptMatchKey !== undefined
		) {
			const attemptId = stripPrefix(created.id);
			for (const matchKey of matchKeysToPersist) {
				const reservation =
					reservationGroupId !== null &&
					reservedOffset !== null &&
					isAmountMatchKey(matchKey)
						? { group_id: reservationGroupId, offset: reservedOffset }
						: {};
				await stores.internalAdapter.createPaymentAttemptMatchKey({
					attempt_id: attemptId,
					provider: prepared.provider,
					network: prepared.network,
					match_key: matchKey,
					...reservation,
				});
			}
		}
		return created;
	});

export const claimPromptSend = (
	stores: AttemptStores,
	intentId: string,
	key: string | undefined,
	sentAt: Date,
) =>
	inTransaction(stores, async () => {
		const round = await readAttemptRound(stores.internalAdapter, intentId, {
			lock: true,
		});
		const phase = promptSendPhase(round, key);
		const attempt = forKey(round.attempts, key);
		if (phase !== "not_sent" || attempt?.status !== "STARTED") {
			return { claimed: false as const, phase };
		}
		await keep(stores, attempt, { sent_at: sentAt });
		return { claimed: true as const, phase: "sent_without_prompt" as const };
	});

export const recordSentPrompt = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	key: string | undefined,
	prompt: {
		checkoutRequestId: string;
		merchantRequestId: string;
		phoneNumber: string;
		superseded: boolean;
		clearOutcomeUnknown?: boolean;
	},
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		if (
			attempts.some(
				(attempt) =>
					promptAttemptReference(attempt) === prompt.checkoutRequestId,
			)
		) {
			return;
		}
		const current = forKey(attempts, key);
		const named = (attempt: PaymentAttemptRecord | undefined) =>
			naming(
				stores,
				intent.id,
				prompt.checkoutRequestId,
				{
					...rawOf(attempt),
					...keyRaw(key),
					merchant_request_id: prompt.merchantRequestId,
				},
				attempt?.provider ??
					intent.provider ??
					promptProvider(intent.currency, stores.paymentRegistry?.catalog),
			);
		const ended =
			intent.status !== PaymentIntentStatus.PROCESSING &&
			!(current && isLivePaymentAttempt(current));
		if (prompt.superseded || ended) {
			if (
				current &&
				CLOSED_STATUSES[current.status] &&
				promptAttemptReference(current) === null
			) {
				await keep(stores, current, await named(current));
				return;
			}
			await create(
				stores,
				intent,
				attempts,
				{
					status: "SUPERSEDED",
					payer_identifier: prompt.phoneNumber,
					sent_at: realClock.now(),
					...(await named(undefined)),
				},
				false,
			);
			return;
		}
		let subject = current;
		if (
			!subject ||
			!isLivePaymentAttempt(subject) ||
			promptAttemptReference(subject) !== null
		) {
			await closeLive(stores, attempts, SUPERSEDE);
			subject = await create(stores, intent, attempts, {
				status: "STARTED",
				payer_identifier: prompt.phoneNumber,
				raw: keyRaw(key),
				sent_at: realClock.now(),
			});
		}
		const nextLastError = prompt.clearOutcomeUnknown
			? null
			: (intent.last_error ?? null);
		await movePaymentAttempt(
			stores,
			subject,
			subject.status === "OUTCOME_UNKNOWN" ? REFERENCE_FOUND : ISSUE,
			{ ...(await named(subject)), last_error: nextLastError },
		);
	});

export const markPromptAttemptOutcomeUnknown = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	key: string | undefined,
	options?: { lastError?: PaymentError | null },
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		const lastError =
			options?.lastError !== undefined
				? options.lastError
				: (intent.last_error ?? null);
		const change = { last_error: lastError };
		const closed = forKey(attempts, key);
		if (
			intent.status !== PaymentIntentStatus.PROCESSING &&
			closed &&
			!isLivePaymentAttempt(closed)
		) {
			await keep(stores, closed, change);
			return;
		}
		const current = await liveForKey(stores, intent, attempts, key);
		if (current.status === "STARTED") {
			await movePaymentAttempt(stores, current, SEND_UNKNOWN, change);
		} else {
			await keep(stores, current, change);
		}
	});

export const releasePromptAttempt = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	key: string | undefined,
	options?: { lastError?: PaymentError | null },
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		const current = forKey(attempts, key);
		if (!current) return;
		const lastError =
			options?.lastError !== undefined
				? options.lastError
				: (intent.last_error ?? null);
		if (!isLivePaymentAttempt(current)) {
			if (current.sent_at && promptAttemptReference(current) === null) {
				await keep(stores, current, { sent_at: null });
			}
			return;
		}
		if (current.status === "STARTED") {
			await keep(stores, current, {
				sent_at: null,
				last_error: lastError,
			});
			return;
		}
		await movePaymentAttempt(stores, current, FAIL);
		await create(stores, intent, attempts, {
			status: "STARTED",
			payer_identifier: current.payer_identifier,
			raw: keyRaw(key),
			last_error: lastError,
		});
	});

export const settlePromptAttempt = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	reference: string,
	options?: { result?: PaymentAttemptRecord["raw"] },
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		const named = attempts.find(
			(attempt) => promptAttemptReference(attempt) === reference,
		);
		const live = attempts.find(isLivePaymentAttempt);
		const unnamedLive =
			live && [null, reference].includes(promptAttemptReference(live))
				? live
				: undefined;
		const unnamedClosed = attempts.findLast(
			(attempt) =>
				attempt.flow === "PUSH_PROMPT" &&
				CLOSED_STATUSES[attempt.status] &&
				promptAttemptReference(attempt) === null,
		);
		const subject = named ?? unnamedLive ?? unnamedClosed;
		const raw = (attempt: PaymentAttemptRecord | undefined) => ({
			...rawOf(attempt),
			...resultFields(intent, options?.result),
		});
		if (!subject) {
			await closeLive(stores, attempts, SUPERSEDE);
			return create(stores, intent, attempts, {
				status: "SUCCEEDED",
				payer_identifier: intent.phone_number,
				...(await naming(
					stores,
					intent.id,
					reference,
					raw(undefined),
					intent.provider ??
						promptProvider(intent.currency, stores.paymentRegistry?.catalog),
				)),
			});
		}
		const change =
			promptAttemptReference(subject) === null
				? await naming(
						stores,
						intent.id,
						reference,
						raw(subject),
						subject.provider,
					)
				: { raw: raw(subject) };
		let settled = subject;
		if (isLivePaymentAttempt(subject)) {
			settled = await movePaymentAttempt(stores, subject, SETTLE, change);
		} else if (CLOSED_STATUSES[subject.status]) {
			settled = await movePaymentAttempt(stores, subject, SETTLE_LATE, change);
		}
		const latestAttemptId =
			await stores.internalAdapter.findPaymentIntentLatestAttemptId(intent.id);
		if (
			latestAttemptId === null ||
			stripPrefix(latestAttemptId) !== stripPrefix(subject.id)
		) {
			await stores.internalAdapter.setPaymentIntentLatestAttempt(
				intent.id,
				subject.id,
			);
		}
		await closeLive(stores, attempts, SUPERSEDE, undefined, subject);
		return settled;
	});

export const failPromptAttempt = (
	stores: AttemptStores,
	intent: PromptAttemptIntent,
	reference: string,
	options?: {
		lastError?: PaymentError | null;
		result?: PaymentAttemptRecord["raw"];
	},
) =>
	inTransaction(stores, async () => {
		const round = await readAttemptRound(stores.internalAdapter, intent.id, {
			lock: true,
		});
		const attempts = round.attempts;
		const sent = forKey(attempts, currentPromptRound(round));
		const named = reference
			? attempts.find(
					(attempt) => promptAttemptReference(attempt) === reference,
				)
			: undefined;
		if (named && !isLivePaymentAttempt(named)) {
			return named;
		}
		const subject =
			named ??
			attempts.find(isLivePaymentAttempt) ??
			(sent?.sent_at ? sent : undefined);
		const failure = {
			last_error:
				options?.lastError !== undefined
					? options.lastError
					: (intent.last_error ?? null),
		};
		let failed = subject;
		if (subject) {
			const nameable =
				reference !== "" && promptAttemptReference(subject) === null;
			const result = {
				...rawOf(subject),
				...resultFields(intent, options?.result),
			};
			const change = nameable
				? await naming(stores, intent.id, reference, result, subject.provider)
				: { raw: named ? result : rawOf(subject) };
			if (isLivePaymentAttempt(subject)) {
				failed = await movePaymentAttempt(stores, subject, FAIL, {
					...failure,
					...change,
				});
			} else if (nameable) {
				failed = await keep(stores, subject, change);
			}
		}
		await closeLive(stores, attempts, FAIL, () => failure, subject);
		return failed;
	});

export const settleMatchedAttempt = (
	stores: AttemptStores,
	intent: PromptAttemptIntent,
	attemptId: string,
	receiptId: string,
	options?: { providerMetadata?: PaymentAttemptRecord["raw"] },
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		const target = attempts.find(
			(attempt) => stripPrefix(attempt.id) === stripPrefix(attemptId),
		);
		if (!target) {
			await closeLive(stores, attempts, SUPERSEDE);
			return undefined;
		}
		const change: AttemptChange = {
			receipt_id: stripPrefix(receiptId),
		};
		if (options?.providerMetadata !== undefined) {
			change.raw = {
				...rawOf(target),
				...recordSchema.parse(options.providerMetadata),
			};
		}
		let settled = target;
		if (isLivePaymentAttempt(target)) {
			settled = await movePaymentAttempt(stores, target, SETTLE, change);
		} else if (CLOSED_STATUSES[target.status]) {
			settled = await movePaymentAttempt(stores, target, SETTLE_LATE, change);
		}
		const latestAttemptId =
			await stores.internalAdapter.findPaymentIntentLatestAttemptId(intent.id);
		if (
			latestAttemptId === null ||
			stripPrefix(latestAttemptId) !== stripPrefix(target.id)
		) {
			await stores.internalAdapter.setPaymentIntentLatestAttempt(
				intent.id,
				target.id,
			);
		}
		await closeLive(stores, attempts, SUPERSEDE, undefined, target);
		return settled;
	});

const receiptReferenceRawSchema = z
	.looseObject({
		provider_receipt_number: z.string().optional().catch(undefined),
		receipt: z.string().optional().catch(undefined),
		transaction: z.string().optional().catch(undefined),
	})
	.catch({});

export type PaidAsset = {
	network: string;
	id: string;
	symbol?: string | undefined;
	decimals?: number | undefined;
	unit?: string | undefined;
	amount?: bigint | undefined;
};

export const receiptPaidAsset = (
	registry: Pick<ProviderRegistry, "router"> | undefined,
	receipt: DbPaymentReceipt,
	testClock: boolean,
): PaidAsset => {
	const asset = registry
		?.router()
		.byNetwork(receipt.network, { testClock })
		?.network.assets.find((item) => item.id === receipt.asset_id);
	return {
		network: receipt.network,
		id: receipt.asset_id,
		symbol: asset?.symbol,
		decimals: asset?.decimals,
		unit: asset?.unit,
		amount: /^\d+$/.test(receipt.asset_amount)
			? BigInt(receipt.asset_amount)
			: undefined,
	};
};

export const settleUnsolicitedAttempt = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	reference: string | null,
	receiptId?: string,
	options?: {
		providerMetadata?: PaymentAttemptRecord["raw"];
		provider?: string;
		account?: string;
		paid?: PaidAsset;
	},
) =>
	inTransaction(stores, async () => {
		const attempts = await lockAttempts(stores, intent.id);
		await closeLive(stores, attempts, SUPERSEDE);
		const existing = attempts.find((attempt) => attempt.status === "SUCCEEDED");
		if (existing) return existing;
		const parsedRaw = recordSchema.parse(options?.providerMetadata ?? {});
		const parsedRefs = receiptReferenceRawSchema.parse(parsedRaw);
		const trimmedReference = reference?.trim() ?? "";
		const hasReceiptRef = Boolean(
			parsedRefs.provider_receipt_number?.trim() ||
			parsedRefs.receipt?.trim() ||
			parsedRefs.transaction?.trim(),
		);
		const baseRaw =
			trimmedReference !== "" && !hasReceiptRef
				? { ...parsedRaw, provider_receipt_number: trimmedReference }
				: parsedRaw;
		const fields: AttemptFields = {
			status: "SUCCEEDED",
			flow: "UNSOLICITED",
			raw: baseRaw,
		};
		if (options?.provider !== undefined) fields.provider = options.provider;
		if (options?.account !== undefined) fields.account = options.account;
		const paid = options?.paid;
		if (paid !== undefined) {
			fields.network = paid.network;
			fields.asset_id = paid.id;
			if (paid.symbol !== undefined) fields.asset_symbol = paid.symbol;
			if (paid.decimals !== undefined) fields.asset_decimals = paid.decimals;
			if (paid.unit !== undefined) fields.asset_unit = paid.unit;
			if (paid.amount !== undefined) fields.asset_amount = paid.amount;
		}
		if (reference !== null) {
			Object.assign(
				fields,
				await naming(
					stores,
					intent.id,
					reference,
					baseRaw,
					options?.provider ??
						intent.provider ??
						promptProvider(intent.currency, stores.paymentRegistry?.catalog),
				),
			);
		}
		if (receiptId !== undefined) fields.receipt_id = stripPrefix(receiptId);
		return create(stores, intent, attempts, fields);
	});

const attemptStatusForDirectWrite = (
	intentStatus: string,
	providerTransactionId: string | undefined,
	hasLastError: boolean,
): PaymentAttemptStatus => {
	switch (intentStatus) {
		case PaymentIntentStatus.SUCCEEDED:
			return "SUCCEEDED";
		case PaymentIntentStatus.FAILED:
			return "FAILED";
		case PaymentIntentStatus.CANCELED:
			return "SUPERSEDED";
		case PaymentIntentStatus.PROCESSING:
			return providerTransactionId ? "PENDING" : "STARTED";
		default:
			return hasLastError ? "FAILED" : "STARTED";
	}
};

export const writeDirectAttemptState = (
	stores: AttemptWriteStores,
	intent: PromptAttemptIntent,
	patch: {
		provider_transaction_id?: string;
		provider_metadata?: PaymentAttemptRecord["raw"];
		last_error?: PaymentError | null;
		reconciliation_required_at?: Date | null;
	},
) =>
	inTransaction(stores, async () => {
		const round = await readAttemptRound(stores.internalAdapter, intent.id, {
			lock: true,
		});
		const latest = round.latest;
		if (latest) {
			const nextRaw =
				patch.provider_metadata !== undefined
					? mergeAttemptRawWithProviderMetadata(
							latest.raw,
							patch.provider_metadata,
						)
					: rawOf(latest);
			const change: AttemptChange = {};
			if (patch.provider_transaction_id !== undefined) {
				Object.assign(
					change,
					await naming(
						stores,
						intent.id,
						patch.provider_transaction_id,
						nextRaw,
						latest.provider,
					),
				);
			} else if (patch.provider_metadata !== undefined) {
				change.raw = nextRaw;
			}
			if (patch.last_error !== undefined) {
				change.last_error = patch.last_error;
			}
			if (patch.reconciliation_required_at !== undefined) {
				change.reconciliation_required_at = patch.reconciliation_required_at;
			}
			await keep(stores, latest, change);
			return;
		}
		const raw = recordSchema.parse(patch.provider_metadata ?? {});
		const hasCheckoutRequestId = checkoutRequestSchema.safeParse(raw).success;
		const flow =
			intent.status === PaymentIntentStatus.SUCCEEDED &&
			!hasCheckoutRequestId &&
			patch.provider_transaction_id !== undefined
				? "UNSOLICITED"
				: "PUSH_PROMPT";
		const status = attemptStatusForDirectWrite(
			intent.status,
			patch.provider_transaction_id,
			patch.last_error !== undefined && patch.last_error !== null,
		);
		const fields: AttemptFields = {
			status,
			flow,
			raw,
			last_error: patch.last_error ?? null,
		};
		if (status === "FAILED") fields.next_action = null;
		if (patch.reconciliation_required_at !== undefined) {
			fields.reconciliation_required_at = patch.reconciliation_required_at;
		}
		if (patch.provider_transaction_id !== undefined) {
			Object.assign(
				fields,
				await naming(
					stores,
					intent.id,
					patch.provider_transaction_id,
					raw,
					intent.provider ??
						promptProvider(intent.currency, stores.paymentRegistry?.catalog),
				),
			);
		}
		await create(stores, intent, round.attempts, fields);
	});

function replacementCheck(attempt: PaymentAttemptRecord): AttemptChange {
	if (
		attempt.flow !== "PUSH_PROMPT" ||
		!isConfiguredCharge(attempt) ||
		!attempt.provider_reference ||
		attempt.receipt_id ||
		attempt.payer_removed_at
	)
		return closedChargeSchedule(attempt, realClock.now());
	const at = realClock.now();
	return { reconciliation_required_at: at, next_check_at: at };
}

export const closeLiveAttempts = (
	stores: AttemptStores,
	intentId: string,
	event: "FAIL" | "SUPERSEDE" | "REPLACE",
	change: Pick<AttemptChange, "last_error"> = {},
) =>
	inTransaction(stores, async () =>
		closeLive(
			stores,
			await lockAttempts(stores, intentId),
			event === "FAIL" ? FAIL : SUPERSEDE,
			event === "REPLACE"
				? replacementCheck
				: (attempt) => ({
						...change,
						...closedChargeSchedule(attempt, realClock.now()),
					}),
		),
	);

export const noteLivePromptAttempt = (
	stores: AttemptStores,
	intentId: string,
	change: Pick<AttemptChange, "last_error" | "checked_at">,
) =>
	inTransaction(stores, async () => {
		const live = (await lockAttempts(stores, intentId)).find(
			isLivePaymentAttempt,
		);
		if (live) await keep(stores, live, change);
	});

const PROMPT_SENT_PER_ATTEMPTS = new Set<string>([
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.CANCELED,
	PaymentIntentStatus.FAILED,
]);

export type PromptAttemptReader = {
	listPaymentAttemptsForIntent: (
		paymentIntentId: string,
	) => Promise<
		Pick<
			PaymentAttemptRecord,
			"flow" | "sent_at" | "provider_reference" | "raw"
		>[]
	>;
};

export const wasPromptSent = async (
	internalAdapter: PromptAttemptReader,
	intent: { id: string; status: string },
) =>
	!PROMPT_SENT_PER_ATTEMPTS.has(intent.status) ||
	(await internalAdapter.listPaymentAttemptsForIntent(intent.id)).some(
		(attempt) =>
			attempt.flow === "PUSH_PROMPT" &&
			(attempt.sent_at !== null || promptAttemptReference(attempt) !== null),
	);
