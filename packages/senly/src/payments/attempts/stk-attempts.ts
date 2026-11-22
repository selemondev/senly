import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import type { PaymentAttemptEvent } from "@senly/machines/payment_attempt/payment_attempt.machine";
import type { StkInitiationAttemptState } from "@senly/machines/stk_initiation_attempt/stk_initiation_attempt.machine";
import { PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { stkAttemptPhase } from "@/core/payments/initiation-attempt";
import { whenSendStateUnreadable } from "@/core/payments/send-state";
import { darajaSettings } from "@/core/providers/daraja/settings";
import type { DarajaOptions } from "@/core/providers/daraja/settings";
import type {
	InternalAdapter,
	PaymentAttemptInsert,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
	PaymentAttemptStatusChange,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

import { movePaymentAttempt } from "./status";
import { promptWindowMs, stkPromptTiming } from "./windows";

export type StkAttemptIntent = {
	id: string;
	status: string;
	amount: number;
	currency: string;
	phone_number: string;
	provider_transaction_id: string | null;
	provider_metadata: unknown;
	last_error: unknown;
	dunning_attempt: number | null;
	status_checked_at: Date | null;
	reconciliation_required_at: Date | null;
	metadata: unknown;
};

export type StkAttemptFields = Omit<PaymentAttemptStatusChange, "status">;

type AttemptRef = Pick<PaymentAttemptRecord, "id" | "status">;

export type StkAttemptStep =
	| {
			kind: "create";
			insert: PaymentAttemptInsert & { status: PaymentAttemptStatus };
			to: PaymentAttemptStatus;
			change: StkAttemptFields;
			latest: boolean;
	  }
	| {
			kind: "move";
			attempt: PaymentAttemptRecord;
			to: PaymentAttemptStatus;
			change: StkAttemptFields;
	  };

const LIVE_STATUSES: Partial<Record<PaymentAttemptStatus, true>> = {
	STARTED: true,
	PENDING: true,
	OUTCOME_UNKNOWN: true,
};

export const isLivePaymentAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
) => LIVE_STATUSES[attempt.status] === true;

export const STK_PHASE_ATTEMPT_STATUS: Record<
	StkInitiationAttemptState,
	PaymentAttemptStatus
> = {
	not_sent: "STARTED",
	sent_without_prompt: "STARTED",
	outcome_unknown: "OUTCOME_UNKNOWN",
	prompt_stored: "PENDING",
	superseded: "SUPERSEDED",
};

const LIVE_INTENT_STATUSES: Record<string, true> = {
	[PaymentIntentStatus.PROCESSING]: true,
	[PaymentIntentStatus.REQUIRES_ACTION]: true,
};

const STK_PROMPT_KEYS = ["merchant_request_id"] as const;

const STK_RESULT_KEYS = [
	...STK_PROMPT_KEYS,
	"result_code",
	"result_desc",
	"provider_callback_id",
] as const;

const optionalText = z.string().optional().catch(undefined);

const stkMetadataSchema = z
	.looseObject({
		initiation_attempt: z.string().min(1).optional().catch(undefined),
		initiation_sent_attempt: z.string().nullable().optional().catch(undefined),
		initiation_sent_at: optionalText,
		prompt_attempt: z.string().nullable().optional().catch(undefined),
		prompt_sent_at: optionalText,
		checkout_request_id: optionalText,
		earlier_checkout_request_ids: z
			.array(z.string())
			.optional()
			.catch(undefined),
		prompt_phone_numbers: z
			.record(z.string(), z.string())
			.optional()
			.catch(undefined),
	})
	.catch({});

const recordSchema = z.record(z.string(), z.unknown()).catch({});

const initiationKeySchema = z
	.object({ initiation_attempt: z.string().optional().catch(undefined) })
	.catch({});

const HELD_REFERENCE = "held_provider_reference";

const heldReferenceSchema = z
	.object({ [HELD_REFERENCE]: z.string().optional().catch(undefined) })
	.catch({});

const heldReference = (attempt: Pick<PaymentAttemptRecord, "raw">) =>
	heldReferenceSchema.parse(attempt.raw)[HELD_REFERENCE];

const balanceFundingSchema = z
	.object({
		kind: z.literal("balance_funding"),
		payment_receipt_id: z.string().min(1),
	})
	.nullable()
	.catch(null);

type StkMetadata = z.output<typeof stkMetadataSchema>;

const nonEmptyText = (value: string | null | undefined) =>
	value === undefined || value === null || value === "" ? null : value;

const parsedDate = (value: string | undefined) => {
	if (value === undefined) return null;
	const at = Date.parse(value);
	return Number.isNaN(at) ? null : new Date(at);
};

const stkInitiationKey = (attempt: Pick<PaymentAttemptRecord, "raw">) =>
	initiationKeySchema.parse(attempt.raw).initiation_attempt ?? null;

const stkMetadataFields = (
	providerMetadata: unknown,
	keys: readonly string[],
) => {
	const metadata = recordSchema.parse(providerMetadata);
	return Object.fromEntries(
		keys.flatMap((key) =>
			metadata[key] === undefined ? [] : [[key, metadata[key]]],
		),
	);
};

const sentAt = (metadata: StkMetadata, key: string | null) => {
	if (
		metadata.initiation_sent_attempt !== undefined &&
		(metadata.initiation_sent_attempt ?? null) === key
	) {
		return parsedDate(metadata.initiation_sent_at);
	}
	return metadata.prompt_sent_at !== undefined &&
		(metadata.prompt_attempt ?? null) === key
		? parsedDate(metadata.prompt_sent_at)
		: null;
};

const sameValue = (current: unknown, wanted: unknown) =>
	current instanceof Date || wanted instanceof Date
		? (current instanceof Date ? current.getTime() : current) ===
			(wanted instanceof Date ? wanted.getTime() : wanted)
		: isDeepStrictEqual(current ?? null, wanted ?? null);

const STK_ATTEMPT_FIELDS = [
	"provider_reference",
	"next_action",
	"last_error",
	"raw",
	"sent_at",
	"checked_at",
	"reconciliation_required_at",
	"next_check_at",
] as const satisfies readonly (keyof StkAttemptFields)[];

const changedFields = (
	attempt: PaymentAttemptRecord,
	wanted: StkAttemptFields,
): StkAttemptFields =>
	Object.fromEntries(
		STK_ATTEMPT_FIELDS.flatMap((field) =>
			wanted[field] === undefined || sameValue(attempt[field], wanted[field])
				? []
				: [[field, wanted[field]]],
		),
	);

type StkSendView = Pick<
	StkAttemptIntent,
	"provider_metadata" | "provider_transaction_id"
>;

const stkIntentPhase = (intent: StkSendView) =>
	whenSendStateUnreadable(null, () =>
		stkAttemptPhase(
			intent,
			stkMetadataSchema.parse(intent.provider_metadata).initiation_attempt,
		),
	);

const isStkSettlement = (
	intent: StkSendView,
	attempts: readonly Pick<
		PaymentAttemptRecord,
		"flow" | "provider_reference"
	>[],
) => {
	const reference = nonEmptyText(intent.provider_transaction_id);
	if (reference === null) return false;
	const metadata = stkMetadataSchema.parse(intent.provider_metadata);
	return (
		reference === nonEmptyText(metadata.checkout_request_id) ||
		(metadata.earlier_checkout_request_ids ?? []).includes(reference) ||
		attempts.some(
			(attempt) =>
				attempt.flow === "PUSH_PROMPT" &&
				attempt.provider_reference === reference,
		)
	);
};

export const planStkAttemptSync = (
	intent: StkAttemptIntent,
	attempts: readonly PaymentAttemptRecord[],
	account: string,
): StkAttemptStep[] => {
	const metadata = stkMetadataSchema.parse(intent.provider_metadata);
	const intentId = addPrefix("payment_intents", stripPrefix(intent.id));
	const steps: StkAttemptStep[] = [];
	const settled = new Set<string>();
	const byReference = (reference: string | null) =>
		reference === null
			? undefined
			: attempts.find(
					(attempt) =>
						attempt.provider_reference === reference ||
						heldReference(attempt) === reference,
				);
	const move = (
		attempt: PaymentAttemptRecord,
		to: PaymentAttemptStatus,
		wanted: StkAttemptFields = {},
	) => {
		settled.add(attempt.id);
		const change = changedFields(attempt, wanted);
		if (to !== attempt.status || Object.keys(change).length > 0) {
			steps.push({ kind: "move", attempt, to, change });
		}
	};
	const closeLive = (
		to: PaymentAttemptStatus,
		except?: PaymentAttemptRecord,
		wanted: (attempt: PaymentAttemptRecord) => StkAttemptFields = () => ({}),
	) => {
		for (const attempt of attempts) {
			if (
				attempt !== except &&
				!settled.has(attempt.id) &&
				isLivePaymentAttempt(attempt)
			) {
				move(attempt, to, wanted(attempt));
			}
		}
	};
	const insert = (
		status: PaymentAttemptStatus,
		fields: Partial<PaymentAttemptInsert>,
	): PaymentAttemptInsert & { status: PaymentAttemptStatus } => ({
		payment_intent_id: intentId,
		provider: "DARAJA",
		network: "mpesa",
		account,
		flow: "PUSH_PROMPT",
		status,
		reference: intentId,
		payer_type: "phone",
		payer_identifier: intent.phone_number,
		amount: intent.amount,
		currency: intent.currency,
		asset_id: intent.currency,
		asset_symbol: intent.currency,
		asset_decimals: 2,
		asset_unit: intent.currency,
		asset_amount: BigInt(intent.amount),
		dunning_attempt: intent.dunning_attempt,
		...fields,
	});
	const rawOf = (attempt: PaymentAttemptRecord | undefined) =>
		recordSchema.parse(attempt?.raw);
	const withResult = (attempt: PaymentAttemptRecord | undefined) => ({
		...rawOf(attempt),
		...stkMetadataFields(intent.provider_metadata, STK_RESULT_KEYS),
	});

	const earlier = metadata.earlier_checkout_request_ids ?? [];
	const earlierSet = new Set(earlier);
	const promptPhones = metadata.prompt_phone_numbers ?? {};
	const promptPhone = (reference: string | null) =>
		(reference === null ? undefined : promptPhones[reference]) ??
		intent.phone_number;
	const currentKey = metadata.initiation_attempt ?? null;
	const latestAttempt = attempts.at(-1);
	for (const reference of earlier) {
		if (
			intent.status === PaymentIntentStatus.SUCCEEDED &&
			reference === nonEmptyText(intent.provider_transaction_id)
		) {
			continue;
		}
		const holder = byReference(reference);
		if (holder) {
			if (isLivePaymentAttempt(holder)) move(holder, "SUPERSEDED");
			continue;
		}
		const owner = attempts.findLast(
			(attempt) =>
				attempt.provider_reference === null &&
				attempt.flow === "PUSH_PROMPT" &&
				(attempt.status === "SUPERSEDED" || attempt.status === "FAILED") &&
				!settled.has(attempt.id) &&
				stkInitiationKey(attempt) !== currentKey,
		);
		if (owner) {
			move(owner, owner.status, { provider_reference: reference });
			continue;
		}
		steps.push({
			kind: "create",
			insert: insert("SUPERSEDED", {
				provider_reference: reference,
				payer_identifier: promptPhone(reference),
			}),
			to: "SUPERSEDED",
			change: {},
			latest: latestAttempt === undefined,
		});
	}

	const current = attempts.findLast(
		(attempt) =>
			stkInitiationKey(attempt) === currentKey &&
			attempt.flow === "PUSH_PROMPT" &&
			(currentKey !== null || isLivePaymentAttempt(attempt)) &&
			!(
				attempt.provider_reference !== null &&
				earlierSet.has(attempt.provider_reference)
			),
	);
	const live = attempts.find(
		(attempt) => isLivePaymentAttempt(attempt) && !settled.has(attempt.id),
	);
	const failure = { last_error: intent.last_error ?? null };

	if (LIVE_INTENT_STATUSES[intent.status]) {
		const phase = stkIntentPhase(intent);
		const schedule = {
			last_error: intent.last_error ?? null,
			checked_at: intent.status_checked_at,
			reconciliation_required_at: intent.reconciliation_required_at,
		};
		if (phase === null) {
			if (live) move(live, live.status, schedule);
			return steps;
		}
		const to = STK_PHASE_ATTEMPT_STATUS[phase];
		const restart =
			current !== undefined &&
			!settled.has(current.id) &&
			to === "STARTED" &&
			current.status !== "STARTED";
		const base = restart ? undefined : current;
		const reference =
			phase === "prompt_stored"
				? nonEmptyText(intent.provider_transaction_id)
				: null;
		const raw =
			reference !== null &&
			reference === nonEmptyText(metadata.checkout_request_id)
				? {
						...rawOf(base),
						...stkMetadataFields(intent.provider_metadata, STK_PROMPT_KEYS),
					}
				: rawOf(base);
		if (currentKey !== null) raw.initiation_attempt = currentKey;
		const wanted: StkAttemptFields = {
			...schedule,
			raw,
			sent_at: sentAt(metadata, currentKey),
		};
		if (reference !== null) wanted.provider_reference = reference;
		if (current && !settled.has(current.id)) {
			closeLive("SUPERSEDED", current);
			if (!restart) {
				move(current, to, wanted);
				return steps;
			}
			if (isLivePaymentAttempt(current)) move(current, "FAILED");
		} else {
			closeLive("SUPERSEDED");
		}
		steps.push({
			kind: "create",
			insert: insert("STARTED", {
				...wanted,
				payer_identifier: promptPhone(reference),
			}),
			to,
			change: {},
			latest: true,
		});
		return steps;
	}

	if (intent.status === PaymentIntentStatus.SUCCEEDED) {
		const reference = nonEmptyText(intent.provider_transaction_id);
		if (!isStkSettlement(intent, attempts)) {
			closeLive("SUPERSEDED");
			if (
				!attempts.some(
					(attempt) =>
						attempt.flow === "UNSOLICITED" && attempt.status === "SUCCEEDED",
				)
			) {
				const unsolicited: Partial<PaymentAttemptInsert> = {
					flow: "UNSOLICITED",
					provider_reference: reference,
					raw: {},
				};
				const funding = balanceFundingSchema.parse(intent.metadata);
				if (funding) {
					unsolicited.receipt_id = stripPrefix(funding.payment_receipt_id);
				}
				steps.push({
					kind: "create",
					insert: insert("SUCCEEDED", unsolicited),
					to: "SUCCEEDED",
					change: {},
					latest: true,
				});
			}
			return steps;
		}
		const unnamedClosed = attempts.findLast(
			(attempt) =>
				attempt.flow === "PUSH_PROMPT" &&
				(attempt.status === "FAILED" || attempt.status === "SUPERSEDED") &&
				attempt.provider_reference === null &&
				heldReference(attempt) === undefined &&
				!settled.has(attempt.id) &&
				(currentKey === null || stkInitiationKey(attempt) === currentKey),
		);
		const liveReference = live
			? (live.provider_reference ?? heldReference(live) ?? null)
			: null;
		const liveSubject =
			liveReference === null || liveReference === reference ? live : undefined;
		const subject =
			byReference(reference) ??
			(reference !== null && earlierSet.has(reference)
				? undefined
				: (liveSubject ?? unnamedClosed));
		const wanted: StkAttemptFields = { raw: withResult(subject) };
		if (subject?.provider_reference === null) {
			wanted.provider_reference = reference;
		}
		if (!subject) {
			closeLive("SUPERSEDED");
			steps.push({
				kind: "create",
				insert: insert("SUCCEEDED", {
					provider_reference: reference,
					payer_identifier: promptPhone(reference),
					raw: withResult(undefined),
				}),
				to: "SUCCEEDED",
				change: {},
				latest: true,
			});
			return steps;
		}
		if (isLivePaymentAttempt(subject)) {
			move(subject, "SUCCEEDED", wanted);
		} else if (subject.status === "FAILED" || subject.status === "SUPERSEDED") {
			move(subject, "SUCCEEDED_LATE", wanted);
		}
		closeLive("SUPERSEDED");
		return steps;
	}

	if (intent.status === PaymentIntentStatus.FAILED) {
		const reference =
			nonEmptyText(metadata.checkout_request_id) ??
			nonEmptyText(intent.provider_transaction_id);
		const subject = byReference(reference) ?? live ?? current;
		const failed = (attempt: PaymentAttemptRecord, named: boolean) => ({
			...failure,
			raw:
				named ||
				(reference !== null &&
					(attempt.provider_reference === reference ||
						heldReference(attempt) === reference))
					? withResult(attempt)
					: rawOf(attempt),
		});
		if (subject && !settled.has(subject.id)) {
			const nameable =
				subject.provider_reference === null &&
				reference !== null &&
				!byReference(reference);
			if (isLivePaymentAttempt(subject)) {
				const change: StkAttemptFields = failed(subject, nameable);
				if (nameable) change.provider_reference = reference;
				move(subject, "FAILED", change);
			} else if (nameable) {
				move(subject, subject.status, { provider_reference: reference });
			}
		}
		closeLive("FAILED", undefined, (attempt) => failed(attempt, false));
		return steps;
	}

	if (intent.status === PaymentIntentStatus.CANCELED) {
		closeLive("SUPERSEDED");
		return steps;
	}

	if (live) move(live, "FAILED", failure);
	return steps;
};

const EVENT_TOWARD: Partial<
	Record<
		PaymentAttemptStatus,
		Partial<Record<PaymentAttemptStatus, PaymentAttemptEvent>>
	>
> = {
	STARTED: {
		PENDING: { type: "ISSUE" },
		OUTCOME_UNKNOWN: { type: "SEND_UNKNOWN" },
	},
	OUTCOME_UNKNOWN: { PENDING: { type: "REFERENCE_FOUND" } },
};

const eventToward = (
	attempt: AttemptRef,
	to: PaymentAttemptStatus,
): PaymentAttemptEvent => {
	const direct = EVENT_TOWARD[attempt.status]?.[to];
	if (direct) return direct;
	if (isLivePaymentAttempt(attempt)) {
		if (to === "FAILED") return { type: "FAIL" };
		if (to === "SUPERSEDED") return { type: "SUPERSEDE" };
		if (to === "SUCCEEDED") return { type: "SETTLE" };
	}
	if (
		to === "SUCCEEDED_LATE" &&
		(attempt.status === "FAILED" || attempt.status === "SUPERSEDED")
	) {
		return { type: "SETTLE_LATE" };
	}
	throw new ApiError(
		`Payment attempt '${attempt.id}' cannot move from ${attempt.status} to ${to}; its intent's provider_metadata describes a send state the payment_attempt machine does not allow.`,
		"INVALID_STATUS_TRANSITION",
		409,
		{ attempt_id: attempt.id, from: attempt.status, to },
	);
};

type AttemptStores = { adapter: DBAdapter; internalAdapter: InternalAdapter };

const keepStatus = async (
	stores: AttemptStores,
	attempt: AttemptRef,
	change: StkAttemptFields,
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

const applyStep = async (
	stores: AttemptStores,
	step: StkAttemptStep,
	firstForIntent: boolean,
) => {
	if (step.kind === "move") {
		if (step.to === step.attempt.status) {
			await keepStatus(stores, step.attempt, step.change);
			return;
		}
		await movePaymentAttempt(
			stores,
			step.attempt,
			eventToward(step.attempt, step.to),
			step.change,
		);
		return;
	}
	const latest = step.latest
		? null
		: await stores.internalAdapter.findPaymentIntentProgress(
				step.insert.payment_intent_id,
			);
	const window =
		step.insert.flow === "PUSH_PROMPT"
			? promptWindowMs(stkPromptTiming())
			: null;
	const created = await stores.internalAdapter.createPaymentAttempt(
		step.insert,
		window ? { firstForIntent, window } : { firstForIntent },
	);
	if (latest?.latest_attempt_id) {
		await stores.internalAdapter.upsertPaymentIntentProgress(
			step.insert.payment_intent_id,
			{ latest_attempt_id: latest.latest_attempt_id },
		);
	}
	if (step.to !== created.status) {
		await movePaymentAttempt(
			stores,
			created,
			eventToward(created, step.to),
			step.change,
		);
	} else if (Object.keys(step.change).length > 0) {
		await keepStatus(stores, created, step.change);
	}
};

export const stkAttemptAccount = (stk: DarajaOptions | undefined) =>
	stk?.transactionType === "till"
		? stk.tillNumber.trim()
		: (darajaSettings()?.collect.businessShortCode ?? "");

const assignedReference = (step: StkAttemptStep) =>
	step.kind === "create"
		? (step.insert.provider_reference ?? step.change.provider_reference)
		: step.change.provider_reference;

export const withoutForeignReferences = (
	steps: readonly StkAttemptStep[],
	foreign: ReadonlySet<string>,
): StkAttemptStep[] =>
	steps.flatMap((step): StkAttemptStep[] => {
		const reference = assignedReference(step);
		if (!reference || !foreign.has(reference)) return [step];
		const { provider_reference: _held, ...change } = step.change;
		if (step.kind === "create") {
			return [
				{
					...step,
					insert: {
						...step.insert,
						provider_reference: null,
						raw: {
							...recordSchema.parse(step.insert.raw),
							[HELD_REFERENCE]: reference,
						},
					},
					change,
				},
			];
		}
		return [
			{
				...step,
				change: {
					...change,
					raw: {
						...recordSchema.parse(change.raw ?? step.attempt.raw),
						[HELD_REFERENCE]: reference,
					},
				},
			},
		];
	});

export const syncStkAttempts = async (
	stores: AttemptStores,
	intent: StkAttemptIntent,
	account: string,
) => {
	const intentId = addPrefix("payment_intents", stripPrefix(intent.id));
	const attempts =
		await stores.internalAdapter.lockPaymentAttemptsForIntent(intentId);
	const planned = planStkAttemptSync(intent, attempts, account);
	const issued = LIVE_INTENT_STATUSES[intent.status]
		? nonEmptyText(intent.provider_transaction_id)
		: null;
	const foreign = new Set<string>();
	for (const step of planned) {
		const reference = assignedReference(step);
		if (!reference || reference === issued || foreign.has(reference)) {
			continue;
		}
		const holder =
			await stores.internalAdapter.findPaymentAttemptByProviderReference(
				"DARAJA",
				reference,
			);
		if (holder && holder.payment_intent_id !== intentId) foreign.add(reference);
	}
	for (const step of withoutForeignReferences(planned, foreign)) {
		await applyStep(stores, step, attempts.length === 0);
	}
};
