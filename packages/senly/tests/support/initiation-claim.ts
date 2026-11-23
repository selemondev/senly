import { PaymentIntentStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import {
	claimStkSend,
	openStkRound,
	readAttemptRound,
	type StkAttemptIntent,
	stkSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	PaymentAttemptInsert,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
	PaymentAttemptStatusChange,
	PaymentIntentProgressChange,
	InternalAdapter,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export type IntentPatch = Parameters<InternalAdapter["updatePaymentIntent"]>[1];

type UnderLockChange = ReturnType<
	Parameters<InternalAdapter["updatePaymentIntentUnderLock"]>[1]
>;

type IntentStore = {
	findPaymentIntentById: (id: string) => Promise<unknown>;
	updatePaymentIntent: (
		id: string,
		data: IntentPatch,
	) => Promise<object | null | void>;
};

const transactionAdapter: Pick<DBAdapter, "transaction"> = {
	transaction: async (run) => run(fakeTransactionAdapter),
};

// SAFETY: the attempt writers call only transaction() on the adapter in these fakes.
export const fakeTransactionAdapter = transactionAdapter as DBAdapter;

const sameIntent = (left: string, right: string) =>
	stripPrefix(left) === stripPrefix(right);

export const withInitiationClaim = <A extends IntentStore>(adapter: A) => {
	const attempts: PaymentAttemptRecord[] = [];
	const latest = new Map<string, string>();
	const now = () => new Date(Date.now() + attempts.length);
	const forIntent = async (paymentIntentId: string) =>
		attempts.filter((attempt) =>
			sameIntent(attempt.payment_intent_id, paymentIntentId),
		);
	// SAFETY: the fakes return intent-shaped objects with status, metadata and reference.
	const findIntent = async (id: string) =>
		(await adapter.findPaymentIntentById(id)) as PaymentIntentResponse | null;
	const store = {
		...adapter,
		paymentAttempts: attempts,
		lockPaymentIntent: async () => {},
		findPaymentIntentDunningAttempt: async () => null,
		listPaymentAttemptsForIntent: forIntent,
		lockPaymentAttemptsForIntent: forIntent,
		findPaymentIntentProgress: async (paymentIntentId: string) => {
			const latestAttemptId = latest.get(stripPrefix(paymentIntentId));
			return latestAttemptId
				? {
						payment_intent_id: paymentIntentId,
						latest_attempt_id: latestAttemptId,
						amount_received: 0,
						updated_at: now(),
					}
				: null;
		},
		upsertPaymentIntentProgress: async (
			paymentIntentId: string,
			change: PaymentIntentProgressChange,
		) => {
			const key = stripPrefix(paymentIntentId);
			if (change.latest_attempt_id !== undefined) {
				latest.set(key, change.latest_attempt_id);
			}
			return {
				payment_intent_id: paymentIntentId,
				latest_attempt_id: latest.get(key) ?? null,
				amount_received: 0,
				updated_at: now(),
			};
		},
		createPaymentAttempt: async (data: PaymentAttemptInsert) => {
			const at = now();
			const attempt: PaymentAttemptRecord = {
				id: `pat_${attempts.length + 1}`,
				status: "STARTED",
				reference: null,
				provider_reference: null,
				link_reference: null,
				payer_type: null,
				payer_identifier: null,
				payer_hash: null,
				asset_offset: 0n,
				asset_amount_received: 0n,
				next_action: null,
				last_error: null,
				raw: {},
				receipt_id: null,
				hint_reference: null,
				hint_checked_at: null,
				dunning_attempt: null,
				sent_at: null,
				checked_at: null,
				reconciliation_required_at: null,
				expires_at: null,
				watch_until: null,
				next_check_at: null,
				...data,
				created_at: at,
				updated_at: at,
			};
			attempts.push(attempt);
			latest.set(stripPrefix(attempt.payment_intent_id), attempt.id);
			return attempt;
		},
		updatePaymentAttemptStatusIfCurrent: async (
			attemptId: string,
			statuses: PaymentAttemptStatus[],
			change: PaymentAttemptStatusChange,
		) => {
			const attempt = attempts.find((row) => row.id === attemptId);
			if (!attempt || !statuses.includes(attempt.status)) return null;
			Object.assign(attempt, change, { updated_at: now() });
			return attempt;
		},
		findPaymentAttemptByProviderReference: async (
			_provider: string,
			reference: string,
		) =>
			attempts.find((attempt) => attempt.provider_reference === reference) ??
			null,
		claimPaymentInitiationAttempt: async (
			id: string,
			key: string | undefined,
		) => {
			const intent = await findIntent(id);
			if (!intent) {
				return {
					claimed: false as const,
					paymentIntent: null,
					phase: "superseded" as const,
				};
			}
			if (intent.status !== PaymentIntentStatus.PROCESSING) {
				return {
					claimed: false as const,
					paymentIntent: intent,
					phase: stkSendPhase(await readAttemptRound(store, id), key),
				};
			}
			const claim = await claimStkSend(stores(), id, key, new Date());
			return claim.claimed
				? { claimed: true as const, paymentIntent: intent }
				: {
						claimed: false as const,
						paymentIntent: intent,
						phase: claim.phase,
					};
		},
		updatePaymentIntentUnderLock: async (
			id: string,
			change: (current: PaymentIntentResponse) => UnderLockChange,
			written?: (updated: PaymentIntentResponse) => Promise<void>,
		) => {
			const intent = await findIntent(id);
			const data = intent ? change(intent) : null;
			if (!intent || !data) return null;
			await adapter.updatePaymentIntent(id, data);
			const updated = { ...intent, ...data };
			await written?.(updated);
			return updated;
		},
		openStkRound: async (paymentIntentId: string) => {
			// SAFETY: the fakes return intent-shaped objects with the fields an attempt copies.
			const intent = (await adapter.findPaymentIntentById(
				paymentIntentId,
			)) as StkAttemptIntent;
			return (await openStkRound(stores(), intent)).id;
		},
	};
	// SAFETY: the store implements every attempt and progress method the attempt writers call.
	const stores = () => ({
		adapter: fakeTransactionAdapter,
		internalAdapter: store as never,
	});
	return store;
};

export type ClaimStore = ReturnType<typeof withInitiationClaim<IntentStore>>;

// SAFETY: the store implements every intent, attempt and progress method the worker and callback code call in these fakes.
export const asInternalAdapter = (store: ClaimStore): InternalAdapter =>
	store as never;
