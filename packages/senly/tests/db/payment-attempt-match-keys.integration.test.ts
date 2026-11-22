import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import type { PaymentReservationGroupKey } from "@/core/types/context";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	classifyRefusal,
	MIGRATED_ENGINES,
	refusalOf,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["payment_reservation_groups", "payment_attempt_match_keys"];
const FOUR_BYTE_CHAR = "𝔸";
const MAX_38_DIGITS = "9".repeat(38);

const fullLength = (length: number) => FOUR_BYTE_CHAR.repeat(length);

const waitUntil = async (condition: () => Promise<boolean>) => {
	const deadline = Date.now() + 4_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("condition never held");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
};

const groupKey = (): PaymentReservationGroupKey => ({
	provider: "BINANCE",
	network: "eip155:1",
	account: `0x${uuidv7().replaceAll("-", "")}`,
	asset_id: "eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7",
	step_amount: 1_500_000_000n,
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment attempt match keys on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradedTables: Set<string>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES), {
				caseInvariants: false,
			});
			const upgrade = await db.plan();
			upgradedTables = new Set(
				upgrade.statements
					.filter((entry) => entry.kind !== "registry")
					.map((entry) => entry.table),
			);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createAttempt = async (): Promise<string> => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			const attemptId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
			});
			await db.insert("payment_attempts", {
				id: attemptId,
				payment_intent_id: intentId,
				provider: "BINANCE",
				network: "eip155:1",
				account: "0x00000000000000000000000000000000000000aa",
				flow: "PAYER_TRANSFER",
				amount: 150_000,
				currency: "USD",
				asset_id: "eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7",
				asset_symbol: "USDT",
				asset_decimals: 6,
				asset_unit: "USD",
				asset_amount: "1500000000",
			});
			return attemptId;
		};

		const keyRow = (
			attemptId: string,
			fields: Record<string, unknown> = {},
		): Record<string, unknown> => ({
			id: uuidv7(),
			attempt_id: attemptId,
			provider: "BINANCE",
			network: "eip155:1",
			match_key: `amount:${uuidv7()}`,
			...fields,
		});

		const insertKey = (
			attemptId: string,
			fields: Record<string, unknown> = {},
		) => db.insert("payment_attempt_match_keys", keyRow(attemptId, fields));

		const insertGroup = async (fields: Record<string, unknown> = {}) => {
			const row = {
				id: uuidv7(),
				...groupKey(),
				step_amount: "1500000000",
				...fields,
			};
			await db.insert("payment_reservation_groups", row);
			return row;
		};

		it("adds only the two tables, and a second migrate run plans nothing", async () => {
			expect(upgradedTables).toEqual(new Set(NEW_TABLES));
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it("lets exactly one of two concurrent inserts reserve one key", async () => {
			const matchKey = `amount:${uuidv7()}`;
			const [first, second] = await Promise.all([
				createAttempt(),
				createAttempt(),
			]);
			const outcomes = await Promise.all(
				[first, second].map((attemptId) =>
					insertKey(attemptId, { match_key: matchKey }).then(
						() => "reserved",
						classifyRefusal,
					),
				),
			);
			expect(outcomes.filter((outcome) => outcome === "reserved")).toHaveLength(
				1,
			);
			expect(outcomes.find((outcome) => outcome !== "reserved")).toEqual({
				kind: "unique",
				text: expect.stringContaining("payment_attempt_match_key_reserved_idx"),
			});
		});

		it("refuses an active key that is not reserved", async () => {
			expect(
				await refusalOf(
					insertKey(await createAttempt(), { active: true, reserved: false }),
				),
			).toEqual({
				kind: "check",
				text: expect.stringContaining("payment_attempt_match_key_active_check"),
			});
		});

		it("stores two keys that differ only by letter case as two rows", async () => {
			const attemptId = await createAttempt();
			const upper = `0xAbCdEf${uuidv7()}`;
			const lower = upper.toLowerCase();
			await insertKey(attemptId, { match_key: upper });
			await insertKey(attemptId, { match_key: lower });
			for (const matchKey of [upper, lower]) {
				const rows = await db.select("payment_attempt_match_keys", {
					match_key: matchKey,
				});
				expect(rows.map((row) => row.match_key)).toEqual([matchKey]);
			}
		});

		it("lets a free key's string be reserved again, but not while it is quarantined", async () => {
			const matchKey = `amount:${uuidv7()}`;
			await insertKey(await createAttempt(), {
				match_key: matchKey,
				active: false,
				reserved: false,
			});
			await insertKey(await createAttempt(), { match_key: matchKey });
			expect(
				await refusalOf(
					insertKey(await createAttempt(), {
						match_key: matchKey,
						active: false,
						reserved: true,
					}),
				),
			).toEqual({
				kind: "unique",
				text: expect.stringContaining("payment_attempt_match_key_reserved_idx"),
			});
		});

		it("refuses a group without an offset and an offset without a group", async () => {
			const attemptId = await createAttempt();
			const group = await insertGroup();
			for (const fields of [
				{ group_id: group.id, offset: null },
				{ group_id: null, offset: "7" },
			]) {
				expect(await refusalOf(insertKey(attemptId, fields))).toEqual({
					kind: "check",
					text: expect.stringContaining(
						"payment_attempt_match_key_group_offset_check",
					),
				});
			}
			await expect(
				insertKey(attemptId, { group_id: group.id, offset: "7" }),
			).resolves.toBeUndefined();
		});

		it("builds the reserved key index and the reservation group primary key with every column at full length", async () => {
			const groupColumns = {
				provider: fullLength(64),
				network: fullLength(64),
				account: fullLength(128),
				asset_id: fullLength(128),
				step_amount: MAX_38_DIGITS,
			};
			const group = await insertGroup(groupColumns);
			expect(
				await db.select("payment_reservation_groups", { id: group.id }),
			).toEqual([expect.objectContaining(groupColumns)]);
			expect(await refusalOf(insertGroup(groupColumns))).toEqual({
				kind: "unique",
				text: expect.stringContaining(
					engine === "postgres:16"
						? "payment_reservation_groups_pkey"
						: "PRIMARY",
				),
			});

			const keyColumns = {
				provider: fullLength(64),
				network: fullLength(64),
				match_key: fullLength(255),
			};
			const attemptId = await createAttempt();
			const key = keyRow(attemptId, keyColumns);
			await db.insert("payment_attempt_match_keys", key);
			expect(
				await db.select("payment_attempt_match_keys", { id: key.id }),
			).toEqual([expect.objectContaining(keyColumns)]);
			expect(await refusalOf(insertKey(attemptId, keyColumns))).toEqual({
				kind: "unique",
				text: expect.stringContaining("payment_attempt_match_key_reserved_idx"),
			});
		});

		it("holds, quarantines and frees a key through the internal adapter", async () => {
			const attemptId = await createAttempt();
			const matchKey = `amount:${uuidv7()}`;
			const group = await runWithTransaction(db.adapter, () =>
				db.internal.lockPaymentReservationGroup(groupKey()),
			);
			const held = await db.internal.createPaymentAttemptMatchKey({
				attempt_id: attemptId,
				provider: "BINANCE",
				network: "eip155:1",
				match_key: matchKey,
				group_id: group.id,
				offset: BigInt(MAX_38_DIGITS),
			});
			expect(held).toMatchObject({
				attempt_id: `pat_${attemptId}`,
				group_id: group.id,
				offset: BigInt(MAX_38_DIGITS),
				active: true,
				reserved: true,
				released_at: null,
			});
			expect(
				(
					await db.internal.findHeldPaymentAttemptMatchKey(
						"BINANCE",
						"eip155:1",
						matchKey,
					)
				)?.id,
			).toBe(held.id);

			const releasedAt = new Date("2026-11-20T10:00:00.000Z");
			const quarantineUntil = new Date("2026-11-20T10:32:00.000Z");
			expect(
				await db.internal.releasePaymentAttemptMatchKeys(`pat_${attemptId}`, {
					released_at: releasedAt,
					quarantine_until: quarantineUntil,
				}),
			).toBe(1);
			expect(
				await db.internal.findHeldPaymentAttemptMatchKey(
					"BINANCE",
					"eip155:1",
					matchKey,
				),
			).toBeNull();
			expect(
				await db.internal.freePaymentAttemptMatchKeys(
					group.id,
					new Date(quarantineUntil.getTime() - 1),
				),
			).toBe(0);
			expect(
				(
					await db.internal.listReservedPaymentAttemptMatchKeysForGroup(
						group.id,
					)
				).map((key) => [key.id, key.active, key.quarantine_until]),
			).toEqual([[held.id, false, quarantineUntil]]);

			expect(
				await db.internal.freePaymentAttemptMatchKeys(
					group.id,
					quarantineUntil,
				),
			).toBe(1);
			expect(
				await db.internal.listReservedPaymentAttemptMatchKeysForGroup(group.id),
			).toEqual([]);
			const [freed] =
				await db.internal.listPaymentAttemptMatchKeysForAttempt(attemptId);
			expect(freed).toMatchObject({
				id: held.id,
				active: false,
				reserved: false,
				released_at: releasedAt,
			});

			const next = await db.internal.createPaymentAttemptMatchKey({
				attempt_id: await createAttempt(),
				provider: "BINANCE",
				network: "eip155:1",
				match_key: matchKey,
			});
			expect(next).toMatchObject({
				group_id: null,
				offset: null,
				active: true,
			});
		});

		it("releases only the named attempt's keys and frees only the named group's keys", async () => {
			const lockGroup = () =>
				runWithTransaction(db.adapter, () =>
					db.internal.lockPaymentReservationGroup(groupKey()),
				);
			const seed = async () => {
				const attemptId = await createAttempt();
				const group = await lockGroup();
				await db.internal.createPaymentAttemptMatchKey({
					attempt_id: attemptId,
					provider: "BINANCE",
					network: "eip155:1",
					match_key: `amount:${uuidv7()}`,
					group_id: group.id,
					offset: 1n,
				});
				await insertKey(attemptId, {
					group_id: group.id,
					offset: "2",
					active: false,
					reserved: true,
					released_at: new Date("2026-01-01T00:00:00.000Z"),
					quarantine_until: new Date("2026-01-01T00:02:00.000Z"),
				});
				return { attemptId, group };
			};
			const target = await seed();
			const other = await seed();
			const otherKeys = await db.internal.listPaymentAttemptMatchKeysForAttempt(
				other.attemptId,
			);
			expect(otherKeys.map((key) => [key.active, key.reserved]).sort()).toEqual(
				[
					[false, true],
					[true, true],
				],
			);

			expect(
				await db.internal.releasePaymentAttemptMatchKeys(target.attemptId, {
					released_at: new Date("2026-11-20T10:00:00.000Z"),
					quarantine_until: new Date("2026-11-20T10:02:00.000Z"),
				}),
			).toBe(1);
			expect(
				await db.internal.freePaymentAttemptMatchKeys(
					target.group.id,
					new Date("2026-11-20T10:02:00.000Z"),
				),
			).toBe(2);

			expect(
				(
					await db.internal.listPaymentAttemptMatchKeysForAttempt(
						target.attemptId,
					)
				).map((key) => [key.active, key.reserved]),
			).toEqual([
				[false, false],
				[false, false],
			]);
			expect(
				await db.internal.listPaymentAttemptMatchKeysForAttempt(
					other.attemptId,
				),
			).toEqual(otherKeys);
		});

		it("creates one reservation group row when five transactions lock a new group at once", async () => {
			const key = { ...groupKey(), step_amount: BigInt(MAX_38_DIGITS) };
			const groups = await Promise.all(
				Array.from({ length: 5 }, () =>
					runWithTransaction(db.adapter, () =>
						db.internal.lockPaymentReservationGroup(key),
					),
				),
			);
			expect(new Set(groups.map((group) => group.id)).size).toBe(1);
			expect(groups[0]).toMatchObject(key);
			expect(
				await db.select("payment_reservation_groups", { account: key.account }),
			).toHaveLength(1);
		});

		it("makes a second transaction wait for a reservation group until the first commits", async () => {
			const key = groupKey();
			await runWithTransaction(db.adapter, () =>
				db.internal.lockPaymentReservationGroup(key),
			);
			const firstLocked = Promise.withResolvers<void>();
			const releaseFirst = Promise.withResolvers<void>();
			const first = runWithTransaction(db.adapter, async () => {
				await db.internal.lockPaymentReservationGroup(key);
				firstLocked.resolve();
				await releaseFirst.promise;
			});
			await firstLocked.promise;
			const waitsBefore = await db.lockWaits();
			let secondLocked = false;
			const second = runWithTransaction(db.adapter, () =>
				db.internal.lockPaymentReservationGroup(key),
			).then(() => {
				secondLocked = true;
			});
			await waitUntil(async () => (await db.lockWaits()) > waitsBefore);
			expect(secondLocked).toBe(false);
			releaseFirst.resolve();
			await first;
			await second;
			expect(secondLocked).toBe(true);
		});
	},
);
