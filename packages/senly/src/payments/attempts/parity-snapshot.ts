import type { Dialect, QueryFn } from "@senly/schema/engine";
import * as z from "zod";

import { addPrefix } from "@/core/db/utils";
import type { PaymentIntentAttemptsRow } from "@/core/invariants";
import {
	earlierCheckoutRequestIds,
	initiationAttempt,
	promptPhoneNumbers,
	stkAttemptPhase,
} from "@/core/payments/initiation-attempt";
import { whenSendStateUnreadable } from "@/core/payments/send-state";

const timestamp = z.union([z.date(), z.string()]).nullable();

const parityIntentSourceSchema = z.object({
	id: z.string(),
	status: z.string(),
	payment_provider: z.string(),
	phone_number: z.string(),
	provider_transaction_id: z.string().nullable(),
	provider_metadata: z.unknown(),
	last_error: z.unknown(),
	dunning_attempt: z.number().nullable(),
	status_checked_at: timestamp,
	reconciliation_required_at: timestamp,
});

const parityAttemptSourceSchema = z.object({
	id: z.string(),
	status: z.string(),
	provider: z.string(),
	provider_reference: z.string().nullable(),
	payer_identifier: z.string().nullable(),
	last_error: z.unknown(),
	dunning_attempt: z.number().nullable(),
	checked_at: timestamp,
	reconciliation_required_at: timestamp,
	raw: z.unknown(),
});

const attemptRowSchema = parityAttemptSourceSchema.extend({
	payment_intent_id: z.string(),
});

const progressRowSchema = z.object({
	payment_intent_id: z.string(),
	latest_attempt_id: z.string().nullable(),
});

export type ParityIntentSource = z.infer<typeof parityIntentSourceSchema>;

export type ParityAttemptSource = z.infer<typeof parityAttemptSourceSchema>;

export type ParityDatabase = {
	dialect: Dialect;
	withConnection<T>(fn: (query: QueryFn) => Promise<T>): Promise<T>;
};

const millis = (value: Date | string | null) =>
	value === null ? null : new Date(value).getTime();

const heldReferenceSchema = z
	.object({ held_provider_reference: z.string().nullable().catch(null) })
	.catch({ held_provider_reference: null });

export const paymentIntentAttemptsRow = (
	intent: ParityIntentSource,
	latestAttemptId: string | null,
	attempts: readonly ParityAttemptSource[],
): PaymentIntentAttemptsRow => ({
	id: addPrefix("payment_intents", intent.id),
	status: intent.status,
	paymentProvider: intent.payment_provider,
	phoneNumber: intent.phone_number,
	providerTransactionId: intent.provider_transaction_id,
	lastError: intent.last_error ?? null,
	dunningAttempt: intent.dunning_attempt,
	statusCheckedAt: millis(intent.status_checked_at),
	reconciliationRequiredAt: millis(intent.reconciliation_required_at),
	sendPhase: whenSendStateUnreadable(null, () =>
		stkAttemptPhase(intent, initiationAttempt(intent)),
	),
	earlierCheckoutRequestIds: earlierCheckoutRequestIds(intent),
	promptPhoneNumbers: promptPhoneNumbers(intent),
	latestAttemptId:
		latestAttemptId === null
			? null
			: addPrefix("payment_attempts", latestAttemptId),
	attempts: [...attempts]
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.map((attempt) => ({
			id: addPrefix("payment_attempts", attempt.id),
			status: attempt.status,
			provider: attempt.provider,
			providerReference: attempt.provider_reference,
			heldProviderReference: heldReferenceSchema.parse(attempt.raw)
				.held_provider_reference,
			payerIdentifier: attempt.payer_identifier,
			lastError: attempt.last_error ?? null,
			dunningAttempt: attempt.dunning_attempt,
			checkedAt: millis(attempt.checked_at),
			reconciliationRequiredAt: millis(attempt.reconciliation_required_at),
		})),
});

const DEFAULT_PAGE_SIZE = 1000;

const START_SNAPSHOT: Record<Dialect, readonly string[]> = {
	postgres: ["start transaction isolation level repeatable read, read only"],
	mysql: [
		"set transaction isolation level repeatable read",
		"start transaction with consistent snapshot, read only",
	],
};

const INTENT_COLUMNS =
	"id, status, payment_provider, phone_number, provider_transaction_id, provider_metadata, last_error, dunning_attempt, status_checked_at, reconciliation_required_at";

const ATTEMPT_COLUMNS =
	"id, payment_intent_id, status, provider, provider_reference, payer_identifier, last_error, dunning_attempt, checked_at, reconciliation_required_at, raw";

const placeholder = (dialect: Dialect, index: number) =>
	dialect === "postgres" ? `$${index}` : "?";

const readPage = async (
	query: QueryFn,
	dialect: Dialect,
	after: string | null,
	pageSize: number,
) => {
	const intents = (
		await query(
			`select ${INTENT_COLUMNS} from payment_intents${
				after === null ? "" : ` where id > ${placeholder(dialect, 1)}`
			} order by id limit ${pageSize}`,
			after === null ? [] : [after],
		)
	).rows.map((row) => parityIntentSourceSchema.parse(row));
	const first = intents[0];
	const last = intents.at(-1);
	if (first === undefined || last === undefined) {
		return { intents, rows: [] };
	}
	const range = `payment_intent_id >= ${placeholder(dialect, 1)} and payment_intent_id <= ${placeholder(dialect, 2)}`;
	const attempts = (
		await query(
			`select ${ATTEMPT_COLUMNS} from payment_attempts where ${range}`,
			[first.id, last.id],
		)
	).rows.map((row) => attemptRowSchema.parse(row));
	const progress = (
		await query(
			`select payment_intent_id, latest_attempt_id from payment_intent_progress where ${range}`,
			[first.id, last.id],
		)
	).rows.map((row) => progressRowSchema.parse(row));
	const byIntent = Map.groupBy(
		attempts,
		(attempt) => attempt.payment_intent_id,
	);
	const latest = new Map(
		progress.map((row) => [row.payment_intent_id, row.latest_attempt_id]),
	);
	return {
		intents,
		rows: intents.flatMap((intent) => {
			const owned = byIntent.get(intent.id);
			return owned === undefined
				? []
				: [
						paymentIntentAttemptsRow(
							intent,
							latest.get(intent.id) ?? null,
							owned,
						),
					];
		}),
	};
};

const readPages = async (
	query: QueryFn,
	dialect: Dialect,
	pageSize: number,
): Promise<PaymentIntentAttemptsRow[]> => {
	const rows: PaymentIntentAttemptsRow[] = [];
	let after: string | null = null;
	for (;;) {
		const page = await readPage(query, dialect, after, pageSize);
		rows.push(...page.rows);
		const last = page.intents.at(-1);
		if (last === undefined || page.intents.length < pageSize) return rows;
		after = last.id;
	}
};

export const readAttemptIntentParity = (
	database: ParityDatabase,
	{ pageSize = DEFAULT_PAGE_SIZE }: { pageSize?: number } = {},
): Promise<PaymentIntentAttemptsRow[]> => {
	if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
		throw new RangeError(
			`readAttemptIntentParity: pageSize must be a positive integer; got ${String(pageSize)}.`,
		);
	}
	return database.withConnection(async (query) => {
		for (const statement of START_SNAPSHOT[database.dialect]) {
			await query(statement);
		}
		try {
			const rows = await readPages(query, database.dialect, pageSize);
			await query("commit");
			return rows;
		} catch (error) {
			await query("rollback").catch(() => undefined);
			throw error;
		}
	});
};
