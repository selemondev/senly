import { ApiError, SenlyError } from "@senly/errors";
import {
	type X402PaymentState,
	x402PaymentInsertState,
	x402PaymentLifecycle,
} from "@senly/machines";
import { EventsEnum } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { paymentAttemptRecord } from "@/core/db/adapters/internal/payment-attempts";
import { x402PaymentResponse } from "@/core/db/adapters/internal/responses/x402-payments";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import { authorizationMatchKey } from "@/core/payments/match-keys";
import {
	removedX402Payer,
	resourceUrlHash,
} from "@/core/payments/x402/payment-keys";
import type { X402PaymentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	X402AuthorizationKey,
	X402LapsedPayment,
	X402PaymentRecord,
	X402PaymentSave,
	X402PaymentSaved,
} from "@/core/types/context";
import type { DbX402Payment } from "@/core/types/db/schema/db";
import { DEFAULT_VERSION } from "@/core/utils/version";

type X402PaymentsMethodKeys =
	| "saveX402Payment"
	| "findX402PaymentById"
	| "findX402PaymentByAuthorization"
	| "findX402PaymentByAttempt"
	| "findLapsedX402Payments"
	| "lockX402PaymentByIntent"
	| "moveX402Payment"
	| "keepX402Payment"
	| "claimX402Payment"
	| "describeX402Payments"
	| "listX402Payments";

const LIFECYCLE_EVENTS: Partial<
	Record<
		X402PaymentState,
		| typeof EventsEnum.X402_PAYMENT_UNDELIVERED
		| typeof EventsEnum.X402_PAYMENT_DELIVERY_LOST
	>
> = {
	UNDELIVERED: EventsEnum.X402_PAYMENT_UNDELIVERED,
	DELIVERY_LOST: EventsEnum.X402_PAYMENT_DELIVERY_LOST,
};

const VOIDABLE_STATUSES = x402PaymentLifecycle.sources({ type: "VOID" });

export const x402PaymentRecord = (row: DbX402Payment): X402PaymentRecord => ({
	id: addPrefix("x402_payments", row.id),
	payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
	attempt_id: addPrefix("payment_attempts", row.attempt_id),
	network: row.network,
	asset_id: row.asset_id,
	payer: row.payer,
	nonce: row.nonce,
	resource_url: row.resource_url,
	resource_url_hash: row.resource_url_hash,
	method: row.method,
	payment_identifier: row.payment_identifier,
	request_fingerprint: row.request_fingerprint,
	facilitator_transaction: row.facilitator_transaction,
	status: row.status,
	send_status: row.send_status,
	claimed_until: row.claimed_until,
	delivered_at: row.delivered_at,
	kept_at: row.kept_at,
	customer_id:
		row.customer_id === null ? null : addPrefix("customers", row.customer_id),
	agent_identity_id:
		row.agent_identity_id === null
			? null
			: addPrefix("agent_identities", row.agent_identity_id),
	authorization_policy_id:
		row.authorization_policy_id === null
			? null
			: addPrefix("agent_authorization_policies", row.authorization_policy_id),
	created_at: row.created_at,
	updated_at: row.updated_at,
});

export const createX402PaymentsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, X402PaymentsMethodKeys> => {
	const {
		adapter,
		afterSweepCursor,
		create,
		cursorPage,
		findMany,
		findOne,
		internalAdapter,
		options,
		update,
	} = ctx;

	const describe = async (
		payments: readonly X402PaymentRecord[],
	): Promise<X402PaymentResponse[]> => {
		if (payments.length === 0) return [];
		const intentIds = [
			...new Set(payments.map((p) => stripPrefix(p.payment_intent_id))),
		];
		const intents = await findMany("payment_intents", [
			{ field: "id", value: intentIds, operator: "in" },
		]);
		const charges = new Map(
			intents.map((intent) => [
				addPrefix("payment_intents", intent.id),
				{ amount: Number(intent.amount), currency: intent.currency },
			]),
		);
		return payments.map((payment) => {
			const charge = charges.get(payment.payment_intent_id);
			if (!charge) {
				throw new SenlyError(
					`x402 payment ${payment.id} has no payment intent ${payment.payment_intent_id}.`,
				);
			}
			return x402PaymentResponse(payment, charge);
		});
	};

	const emitLifecycleEvent = async (payment: X402PaymentRecord) => {
		const type = LIFECYCLE_EVENTS[payment.status];
		if (type === undefined) return;
		const [x402_payment] = await describe([payment]);
		if (x402_payment === undefined) return;
		const created = await internalAdapter.createEvent({
			type,
			data: { x402_payment },
			object_type: "x402_payment",
			object_id: payment.id,
			api_version: options.apiVersion ?? DEFAULT_VERSION,
			idempotency_key: generateEventIdempotencyKey(type, payment.id),
		});
		await options.onInternalEventCreated?.(created);
	};

	const byAuthorization = async (key: X402AuthorizationKey) => {
		const payer = key.payer.toLowerCase();
		const [row] = await findMany(
			"x402_payments",
			[
				{ field: "network", value: key.network },
				{ field: "asset_id", value: key.asset_id },
				{
					field: "payer",
					value: options.instanceSecret
						? [payer, removedX402Payer(options.instanceSecret, payer)]
						: [payer],
					operator: "in",
				},
				{ field: "nonce", value: key.nonce.toLowerCase() },
			],
			{ limit: 1 },
		);
		return row ?? null;
	};

	const byIdentifier = async (hash: string, identifier: string) =>
		(await findOne("x402_payments", [
			{ field: "resource_url_hash", value: hash },
			{ field: "payment_identifier", value: identifier },
		])) ?? null;

	const existingFor = async (
		input: X402PaymentSave,
		hash: string,
	): Promise<X402PaymentSaved | null> => {
		if (input.payment_identifier !== null) {
			const sameIdentifier = await byIdentifier(hash, input.payment_identifier);
			if (
				sameIdentifier &&
				sameIdentifier.request_fingerprint !== input.request_fingerprint
			) {
				throw new ApiError(
					"This payment identifier was already used on this resource with a different request.",
					"X402_PAYMENT_IDENTIFIER_REUSE",
					409,
					{ param: "payment_identifier" },
				);
			}
			if (sameIdentifier) {
				return { kind: "existing", payment: x402PaymentRecord(sameIdentifier) };
			}
		}
		const sameAuthorization = await byAuthorization(input);
		return sameAuthorization
			? { kind: "existing", payment: x402PaymentRecord(sameAuthorization) }
			: null;
	};

	return {
		saveX402Payment: async (input) => {
			if (input.verification.isValid !== true) {
				throw new SenlyError(
					"An x402 payment is saved only after the facilitator verified it; call /verify first.",
				);
			}
			const hash = resourceUrlHash(input.resource_url);
			const payer = input.payer.toLowerCase();
			const nonce = input.nonce.toLowerCase();
			return runWithTransaction(
				adapter,
				async () => {
					const existing = await existingFor(input, hash);
					if (existing) return existing;
					const now = realClock.now();
					let row: DbX402Payment;
					try {
						row = await runWithTransaction(
							adapter,
							() =>
								create("x402_payments", {
									payment_intent_id: stripPrefix(input.payment_intent_id),
									attempt_id: stripPrefix(input.attempt_id),
									network: input.network,
									asset_id: input.asset_id,
									payer,
									nonce,
									resource_url: input.resource_url,
									resource_url_hash: hash,
									method: input.method.toUpperCase(),
									payment_identifier: input.payment_identifier,
									request_fingerprint: input.request_fingerprint,
									status: x402PaymentInsertState.SAVE,
									send_status: "not_sent",
									customer_id:
										input.customer_id == null
											? null
											: stripPrefix(input.customer_id),
									agent_identity_id:
										input.agent_identity_id == null
											? null
											: stripPrefix(input.agent_identity_id),
									authorization_policy_id:
										input.authorization_policy_id == null
											? null
											: stripPrefix(input.authorization_policy_id),
									created_at: now,
									updated_at: now,
								}),
							{ nested: "savepoint", requireTransaction: true },
						);
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) throw error;
						const raced = await existingFor(input, hash);
						if (raced) return raced;
						throw error;
					}
					await create("payment_attempt_match_keys", {
						attempt_id: stripPrefix(input.attempt_id),
						provider: input.provider,
						network: input.network,
						match_key: authorizationMatchKey({
							assetId: input.asset_id,
							payer,
							nonce,
						}),
						group_id: null,
						offset: null,
						active: true,
						reserved: true,
						created_at: now,
						updated_at: now,
					});
					return { kind: "saved", payment: x402PaymentRecord(row) };
				},
				{ requireTransaction: true },
			);
		},

		findX402PaymentById: async (paymentId) => {
			const row = await findOne("x402_payments", [
				{ field: "id", value: stripPrefix(paymentId) },
			]);
			return row ? x402PaymentRecord(row) : null;
		},

		findX402PaymentByAuthorization: async (key) => {
			const row = await byAuthorization(key);
			return row ? x402PaymentRecord(row) : null;
		},

		findX402PaymentByAttempt: async (attemptId) => {
			const row = await findOne("x402_payments", [
				{ field: "attempt_id", value: stripPrefix(attemptId) },
			]);
			return row ? x402PaymentRecord(row) : null;
		},

		findLapsedX402Payments: async (asOf, page) => {
			const lapsed: X402LapsedPayment[] = [];
			let after = page.after;
			while (lapsed.length < page.limit) {
				const rows = await findMany(
					"x402_payments",
					[
						{ field: "status", value: VOIDABLE_STATUSES, operator: "in" },
						...afterSweepCursor(after),
					],
					{ limit: page.limit, sortBy: { field: "id", direction: "asc" } },
				);
				if (rows.length === 0) break;
				const attempts = new Map(
					(
						await findMany(
							"payment_attempts",
							[
								{
									field: "id",
									value: rows.map((row) => row.attempt_id),
									operator: "in",
								},
								{ field: "watch_until", value: asOf, operator: "lte" },
							],
							{ limit: rows.length },
						)
					)
						.map(paymentAttemptRecord)
						.filter((attempt) => !isLivePaymentAttempt(attempt))
						.map((attempt) => [stripPrefix(attempt.id), attempt]),
				);
				const clocked = new Set(
					(
						await findMany(
							"payment_intents",
							[
								{
									field: "id",
									value: rows.map((row) => row.payment_intent_id),
									operator: "in",
								},
								{ field: "test_clock_id", value: null, operator: "ne" },
							],
							{ limit: rows.length },
						)
					).map((intent) => intent.id),
				);
				for (const row of rows) {
					const attempt = attempts.get(row.attempt_id);
					if (attempt === undefined || clocked.has(row.payment_intent_id)) {
						continue;
					}
					lapsed.push({ payment: x402PaymentRecord(row), attempt });
					if (lapsed.length === page.limit) break;
				}
				if (rows.length < page.limit) break;
				after = rows[rows.length - 1]!.id;
			}
			return lapsed;
		},

		lockX402PaymentByIntent: async (paymentIntentId) => {
			const [row] = await findMany(
				"x402_payments",
				[{ field: "payment_intent_id", value: stripPrefix(paymentIntentId) }],
				{ limit: 1, lock: "update" },
			);
			return row ? x402PaymentRecord(row) : null;
		},

		moveX402Payment: async (paymentId, event, patch = {}, claim) => {
			const sources = x402PaymentLifecycle.sources(event);
			const [source] = sources;
			if (source === undefined) return null;
			return runWithTransaction(adapter, async () => {
				const row = await update(
					"x402_payments",
					[
						{ field: "id", value: stripPrefix(paymentId) },
						{ field: "status", value: sources, operator: "in" },
						...(claim === undefined
							? []
							: [{ field: "claimed_until", value: claim.claimed_until }]),
					],
					{
						...patch,
						status: x402PaymentLifecycle.transition(source, event),
						updated_at: realClock.now(),
					},
				);
				if (!row) return null;
				const moved = x402PaymentRecord(row);
				await emitLifecycleEvent(moved);
				return moved;
			});
		},

		keepX402Payment: async (paymentId, keptAt) => {
			const row = await update(
				"x402_payments",
				[
					{ field: "id", value: stripPrefix(paymentId) },
					{ field: "status", value: "UNDELIVERED" },
					{ field: "kept_at", value: null },
				],
				{ kept_at: keptAt, updated_at: realClock.now() },
			);
			return row ? x402PaymentRecord(row) : null;
		},

		claimX402Payment: async (paymentId, { now, until }) => {
			const id = { field: "id", value: stripPrefix(paymentId) } as const;
			const claimable = x402PaymentLifecycle.sources({ type: "CLAIM" });
			const claimed = await update(
				"x402_payments",
				[id, { field: "status", value: claimable, operator: "in" }],
				{
					status: x402PaymentLifecycle.transition("VERIFIED", {
						type: "CLAIM",
					}),
					claimed_until: until,
					updated_at: now,
				},
			);
			if (claimed) return x402PaymentRecord(claimed);
			const lapsed = await update(
				"x402_payments",
				[
					id,
					{ field: "status", value: "CLAIMED" },
					{ field: "claimed_until", value: now, operator: "lte" },
				],
				{ claimed_until: until, updated_at: now },
			);
			return lapsed ? x402PaymentRecord(lapsed) : null;
		},

		describeX402Payments: describe,

		listX402Payments: async (limit, starting_after, ending_before, where) => {
			const { rows, hasMore } = await cursorPage(
				"x402_payments",
				where?.status ? [{ field: "status", value: where.status }] : [],
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			return {
				object: "list" as const,
				data: await describe(rows.map(x402PaymentRecord)),
				has_more: hasMore,
			};
		},
	};
};
