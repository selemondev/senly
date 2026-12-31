import { PaymentIntentStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import {
	claimPromptSend,
	openPromptRound,
	readAttemptRound,
	type PromptAttemptIntent,
	promptSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	PaymentAttemptInsert,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
	PaymentAttemptStatusChange,
	InternalAdapter,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export type IntentPatch = Parameters<InternalAdapter["updatePaymentIntent"]>[1];

type UnderLockChange = ReturnType<
	Parameters<InternalAdapter["updatePaymentIntentUnderLock"]>[1]
>;

type IntentStore = {
	// STRUCTURAL: fake intent stores return partial or test-specific intent shapes narrowed by withInitiationClaim.
	findPaymentIntentById: (id: string) => Promise<unknown>;
	findPaymentIntentPayer?: (
		id: string,
	) => Promise<{ phone_number: string | null; provider: string | null } | null>;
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
	const originalFindPayer = adapter.findPaymentIntentPayer?.bind(adapter);
	const store = {
		...adapter,
		paymentAttempts: attempts,
		lockPaymentIntent: async () => {},
		findPaymentIntentDunningAttempt: async () => null,
		listPaymentAttemptsForIntent: forIntent,
		lockPaymentAttemptsForIntent: forIntent,
		findPaymentIntentLatestAttemptId: async (paymentIntentId: string) =>
			latest.get(stripPrefix(paymentIntentId)) ?? null,
		findLatestPaymentAttempts: async (paymentIntentIds: string[]) => {
			const map = new Map<string, PaymentAttemptRecord>();
			for (const paymentIntentId of paymentIntentIds) {
				const latestId = latest.get(stripPrefix(paymentIntentId));
				const attempt = latestId
					? attempts.find((row) => row.id === latestId)
					: attempts
							.filter((row) =>
								sameIntent(row.payment_intent_id, paymentIntentId),
							)
							.at(-1);
				if (attempt) map.set(paymentIntentId, attempt);
			}
			return map;
		},
		findPaymentIntentPayer: async (paymentIntentId: string) => {
			if (originalFindPayer) {
				return originalFindPayer(paymentIntentId);
			}
			// SAFETY: fake intent stores return intent-shaped objects optionally carrying phone_number and provider.
			const intent = (await adapter.findPaymentIntentById(paymentIntentId)) as {
				phone_number?: string | null;
				provider?: string | null;
			} | null;
			if (!intent) return null;
			return {
				phone_number: intent.phone_number ?? null,
				provider: intent.provider ?? null,
			};
		},
		setPaymentIntentLatestAttempt: async (
			paymentIntentId: string,
			attemptId: string,
		) => {
			latest.set(stripPrefix(paymentIntentId), attemptId);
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
				payer_removed_at: data.payer_removed_at ?? null,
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
					phase: promptSendPhase(await readAttemptRound(store, id), key),
				};
			}
			const claim = await claimPromptSend(stores(), id, key, new Date());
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
		openPromptRound: async (paymentIntentId: string) => {
			// SAFETY: the fakes return intent-shaped objects with the fields an attempt copies.
			const intent = (await adapter.findPaymentIntentById(
				paymentIntentId,
			)) as PromptAttemptIntent;
			return (await openPromptRound(stores(), intent, { dunningAttempt: null }))
				.id;
		},
	};
	// SAFETY: the store implements every attempt and progress method the attempt writers call.
	const stores = () => ({
		adapter: fakeTransactionAdapter,
		internalAdapter: store as never,
		paymentRegistry: undefined,
	});
	return store;
};

export type ClaimStore = ReturnType<typeof withInitiationClaim<IntentStore>>;

// SAFETY: the store implements every intent, attempt and progress method the worker and callback code call in these fakes.
export const asInternalAdapter = (store: ClaimStore): InternalAdapter =>
	store as never;
