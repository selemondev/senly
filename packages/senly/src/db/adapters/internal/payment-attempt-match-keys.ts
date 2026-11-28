import { SenlyError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	integerDecimal,
} from "@/core/db/adapters/internal/adapter-shared";
import { addPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { isAuthorizationMatchKey } from "@/core/payments/match-keys";
import type {
	InternalAdapter,
	PaymentAttemptMatchKeyRecord,
	PaymentReservationGroupKey,
	PaymentReservationGroupRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPaymentAttemptMatchKey,
	DbPaymentReservationGroup,
} from "@/core/types/db/schema/db";

type PaymentAttemptMatchKeysMethodKeys =
	| "createPaymentAttemptMatchKey"
	| "findHeldPaymentAttemptMatchKey"
	| "listPaymentAttemptMatchKeysForAttempt"
	| "listReservedPaymentAttemptMatchKeysForGroup"
	| "listPaymentAttemptMatchKeysForGroup"
	| "releasePaymentAttemptMatchKeys"
	| "releasePaymentAttemptMatchKeyById"
	| "freePaymentAttemptMatchKeys"
	| "freeExpiredQuarantinedMatchKeys"
	| "lockPaymentReservationGroup";

export const paymentAttemptMatchKeyRecord = (
	row: DbPaymentAttemptMatchKey,
): PaymentAttemptMatchKeyRecord => ({
	id: row.id,
	attempt_id: addPrefix("payment_attempts", row.attempt_id),
	provider: row.provider,
	network: row.network,
	match_key: row.match_key,
	group_id: row.group_id,
	offset:
		row.offset === null
			? null
			: integerDecimal("payment_attempt_match_keys", "offset", row.offset),
	active: row.active,
	reserved: row.reserved,
	released_at: row.released_at,
	quarantine_until: row.quarantine_until,
	created_at: row.created_at,
	updated_at: row.updated_at,
});

const paymentReservationGroupRecord = (
	row: DbPaymentReservationGroup,
): PaymentReservationGroupRecord => ({
	id: row.id,
	provider: row.provider,
	network: row.network,
	account: row.account,
	asset_id: row.asset_id,
	step_amount: integerDecimal(
		"payment_reservation_groups",
		"step_amount",
		row.step_amount,
	),
	created_at: row.created_at,
});

const reservationGroupWhere = (group: PaymentReservationGroupKey): Where[] => [
	{ field: "provider", value: group.provider },
	{ field: "network", value: group.network },
	{ field: "account", value: group.account },
	{ field: "asset_id", value: group.asset_id },
	{ field: "step_amount", value: group.step_amount.toString() },
];

export const createPaymentAttemptMatchKeysMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentAttemptMatchKeysMethodKeys> => {
	const { adapter, create, findAll, findMany, findOne, updateMany } = ctx;

	const lockedReservationGroup = async (
		group: PaymentReservationGroupKey,
	): Promise<DbPaymentReservationGroup | undefined> => {
		const [row] = await findMany(
			"payment_reservation_groups",
			reservationGroupWhere(group),
			{ limit: 1, lock: "update" },
		);
		return row;
	};

	return {
		createPaymentAttemptMatchKey: async (data) => {
			const row = await create("payment_attempt_match_keys", {
				attempt_id: data.attempt_id,
				provider: data.provider,
				network: data.network,
				match_key: data.match_key,
				group_id: data.group_id ?? null,
				offset: data.offset?.toString() ?? null,
				active: true,
				reserved: true,
				...createTimestampPair(),
			});
			return paymentAttemptMatchKeyRecord(row);
		},

		findHeldPaymentAttemptMatchKey: async (provider, network, matchKey) => {
			const row = await findOne("payment_attempt_match_keys", [
				{ field: "provider", value: provider },
				{ field: "network", value: network },
				{ field: "match_key", value: matchKey },
				{ field: "reserved", value: true },
				{ field: "active", value: true },
			]);
			return row ? paymentAttemptMatchKeyRecord(row) : null;
		},

		listPaymentAttemptMatchKeysForAttempt: async (attemptId) =>
			(
				await findAll("payment_attempt_match_keys", [
					{ field: "attempt_id", value: attemptId },
				])
			).map(paymentAttemptMatchKeyRecord),

		listReservedPaymentAttemptMatchKeysForGroup: async (groupId) =>
			(
				await findAll("payment_attempt_match_keys", [
					{ field: "group_id", value: groupId },
					{ field: "reserved", value: true },
				])
			).map(paymentAttemptMatchKeyRecord),

		listPaymentAttemptMatchKeysForGroup: async (groupId) =>
			(
				await findAll("payment_attempt_match_keys", [
					{ field: "group_id", value: groupId },
				])
			).map(paymentAttemptMatchKeyRecord),

		releasePaymentAttemptMatchKeys: async (attemptId, release) => {
			const held = await findAll("payment_attempt_match_keys", [
				{ field: "attempt_id", value: attemptId },
				{ field: "active", value: true },
			]);
			const releasable = held
				.filter((row) => !isAuthorizationMatchKey(row.match_key))
				.map((row) => row.id);
			if (releasable.length === 0) return 0;
			return updateMany(
				"payment_attempt_match_keys",
				[
					{ field: "id", value: releasable, operator: "in" },
					{ field: "active", value: true },
				],
				{
					active: false,
					released_at: release.released_at,
					quarantine_until: release.quarantine_until,
					updated_at: realClock.now(),
				},
			);
		},

		releasePaymentAttemptMatchKeyById: async (id, release) =>
			updateMany(
				"payment_attempt_match_keys",
				[
					{ field: "id", value: id },
					{ field: "active", value: true },
				],
				{
					active: false,
					released_at: release.released_at,
					quarantine_until: release.quarantine_until,
					updated_at: realClock.now(),
				},
			),

		freePaymentAttemptMatchKeys: async (groupId, now) =>
			updateMany(
				"payment_attempt_match_keys",
				[
					{ field: "group_id", value: groupId },
					{ field: "reserved", value: true },
					{ field: "active", value: false },
					{ field: "quarantine_until", value: now, operator: "lte" },
				],
				{ reserved: false, updated_at: realClock.now() },
			),

		freeExpiredQuarantinedMatchKeys: async (now) =>
			updateMany(
				"payment_attempt_match_keys",
				[
					{ field: "reserved", value: true },
					{ field: "active", value: false },
					{ field: "quarantine_until", value: now, operator: "lte" },
				],
				{ reserved: false, updated_at: realClock.now() },
			),

		lockPaymentReservationGroup: async (group) =>
			runWithTransaction(
				adapter,
				async () => {
					const existing = await lockedReservationGroup(group);
					if (existing) return paymentReservationGroupRecord(existing);
					try {
						await runWithTransaction(
							adapter,
							() =>
								create("payment_reservation_groups", {
									provider: group.provider,
									network: group.network,
									account: group.account,
									asset_id: group.asset_id,
									step_amount: group.step_amount.toString(),
									created_at: realClock.now(),
								}),
							{ nested: "savepoint", requireTransaction: true },
						);
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) throw error;
					}
					const locked = await lockedReservationGroup(group);
					if (!locked) {
						throw new SenlyError(
							`payment_reservation_groups has no row for ${group.provider}/${group.network} after inserting it; check that nothing deletes reservation groups.`,
						);
					}
					return paymentReservationGroupRecord(locked);
				},
				{ requireTransaction: true },
			),
	};
};
