import { ApiError } from "@senly/errors";
import { Currency, DEFAULT_CURRENCY } from "@senly/shared";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import {
	appendLedgerEntry,
	archiveRule,
	createRecipient,
	createRule,
	createSplitId,
	createSplitPayoutRow,
	decodeSplitCursor,
	findActiveRuleByScope,
	findAllLedgerEntriesByRecipient,
	findLedgerEntriesByPaymentIntent,
	findLedgerEntriesByRecipient,
	findRecipientById,
	findRuleById,
	findSplitPayoutByConversation,
	findSplitPayoutById,
	findSplitPayoutByIdempotencyKey,
	findUnreleasedCreditsDue,
	listRecipients,
	listRules,
	listSplitPayouts,
	lockRecipientRow,
	lockSplitPayoutRow,
	normalizeSplitDestination,
	setRecipientStatus,
	sumRecentPayoutGrossAmount,
	updateRecipient,
	updateSplitPayoutRow,
} from "@/core/plugins/splits/store";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { JsonValue } from "@/core/utils/metadata";
import { partialFake } from "@/test-support/partial-fake";

type TestCell = JsonValue | Date | undefined;
type TestRow = Record<string, TestCell>;

interface UniqueConstraintDef {
	name: string;
	field: string;
}

const uniqueConstraintsFor = (
	model: string,
): readonly UniqueConstraintDef[] => {
	switch (model) {
		case "split_recipients":
			return [
				{ name: "split_recipients_external_id_unique", field: "external_id" },
			];
		case "split_rules":
			return [
				{
					name: "split_rules_active_scope_key_unique",
					field: "active_scope_key",
				},
			];
		case "split_ledger_entries":
			return [
				{
					name: "split_ledger_entries_idempotency_key_unique",
					field: "idempotency_key",
				},
			];
		case "split_payouts":
			return [
				{
					name: "split_payouts_idempotency_key_unique",
					field: "idempotency_key",
				},
				{
					name: "split_payouts_provider_originator_conversation_id_unique",
					field: "provider_originator_conversation_id",
				},
				{
					name: "split_payouts_provider_conversation_id_unique",
					field: "provider_conversation_id",
				},
			];
		default:
			return [];
	}
};

const stringSchema = z.string();
const numberOrBooleanSchema = z.union([z.number(), z.boolean()]);

const comparableValue = (
	value: TestCell | Where["value"],
): number | string | boolean | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.getTime();
	const str = stringSchema.safeParse(value);
	if (str.success) {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(str.data)) {
			const parsed = Date.parse(str.data);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return str.data;
	}
	const primitive = numberOrBooleanSchema.safeParse(value);
	if (primitive.success) return primitive.data;
	return String(value);
};

const matchCondition = (row: TestRow, condition: Where): boolean => {
	const raw = row[condition.field] ?? null;
	const operator = condition.operator ?? "eq";
	const target = condition.value;

	if (operator === "eq") {
		if (target === null) return raw === null;
		return comparableValue(raw) === comparableValue(target);
	}
	if (operator === "ne") {
		if (target === null) return raw !== null;
		return comparableValue(raw) !== comparableValue(target);
	}
	if (operator === "in") {
		if (!Array.isArray(target)) return false;
		const left = comparableValue(raw);
		return target.some((item) => comparableValue(item) === left);
	}
	if (operator === "not_in") {
		if (!Array.isArray(target)) return true;
		const left = comparableValue(raw);
		return !target.some((item) => comparableValue(item) === left);
	}
	const left = comparableValue(raw);
	const right = comparableValue(target);
	if (left === null || right === null) return false;
	if (operator === "lt") return left < right;
	if (operator === "lte") return left <= right;
	if (operator === "gt") return left > right;
	if (operator === "gte") return left >= right;
	return false;
};

const matchesWhere = (row: TestRow, where?: Where[]): boolean => {
	if (!where || where.length === 0) return true;
	const andGroup = where.filter((w) => w.connector !== "OR");
	const orGroup = where.filter((w) => w.connector === "OR");
	const andMatch = andGroup.every((w) => matchCondition(row, w));
	const orMatch =
		orGroup.length === 0 || orGroup.some((w) => matchCondition(row, w));
	return andMatch && orMatch;
};

const testRowSchema = z.record(
	z.string(),
	z.custom<TestCell>(() => true),
);

const createInMemoryAdapter = (
	initialNow = new Date("2026-12-10T10:00:00Z"),
	options?: { omitSumEach?: boolean },
) => {
	const tables = new Map<string, TestRow[]>();
	let currentNow = initialNow;
	const lockCalls: Array<{ model: string; lock: "share" | "update" }> = [];
	const createCalls: Array<{ model: string; forceAllowId?: boolean }> = [];

	const tableOf = (model: string): TestRow[] => {
		let rows = tables.get(model);
		if (!rows) {
			rows = [];
			tables.set(model, rows);
		}
		return rows;
	};

	const checkUnique = (
		model: string,
		candidate: TestRow,
		skipRow?: TestRow,
	): void => {
		const constraints = uniqueConstraintsFor(model);
		const rows = tableOf(model);
		for (const constraint of constraints) {
			const val = candidate[constraint.field];
			if (val === null || val === undefined) continue;
			const collides = rows.some(
				(existing) =>
					existing !== skipRow && existing[constraint.field] === val,
			);
			if (collides) {
				const error = Object.assign(
					new Error(
						`duplicate key value violates unique constraint "${constraint.name}"`,
					),
					{ code: "23505", constraint: constraint.name },
				);
				throw error;
			}
		}
	};

	const adapter = partialFake<DBAdapter>({
		id: "in-memory-splits-test",
		now: async () => new Date(currentNow.getTime()),
		create: async ({ model, data, forceAllowId }) => {
			createCalls.push({ model, forceAllowId });
			const row = { ...testRowSchema.parse(data) };
			if (!forceAllowId) {
				row.id = undefined;
			}
			checkUnique(model, row);
			tableOf(model).push(row);
			// SAFETY: in-memory test adapter returns the stored row for the caller's plugin model.
			return { ...row } as never;
		},
		findOne: async ({ model, where }) => {
			const found = tableOf(model).find((row) => matchesWhere(row, where));
			// SAFETY: in-memory test adapter returns the stored row or null for the caller's plugin model.
			return (found ? { ...found } : null) as never;
		},
		findMany: async ({ model, where, limit, offset, sortBy, lock }) => {
			if (lock) {
				lockCalls.push({ model, lock });
			}
			const matched: TestRow[] = [];
			for (const row of tableOf(model)) {
				if (matchesWhere(row, where)) {
					matched.push({ ...row });
				}
			}
			let rows = matched;
			if (sortBy) {
				const dir = sortBy.direction === "desc" ? -1 : 1;
				rows.sort((a, b) => {
					const av = comparableValue(a[sortBy.field]);
					const bv = comparableValue(b[sortBy.field]);
					if (av !== bv) {
						if (av === null) return -1 * dir;
						if (bv === null) return 1 * dir;
						return av < bv ? -1 * dir : 1 * dir;
					}
					const aid = comparableValue(a.id);
					const bid = comparableValue(b.id);
					if (aid === bid) return 0;
					if (aid === null) return -1 * dir;
					if (bid === null) return 1 * dir;
					return aid < bid ? -1 * dir : 1 * dir;
				});
			}
			if (offset !== undefined) rows = rows.slice(offset);
			if (limit !== undefined) rows = rows.slice(0, limit);
			// SAFETY: in-memory test adapter returns stored rows for the caller's plugin model.
			return rows as never;
		},
		update: async ({ model, where, update }) => {
			const rows = tableOf(model);
			const existing = rows.find((row) => matchesWhere(row, where));
			if (!existing) {
				// SAFETY: in-memory test adapter returns null when no row matches update.
				return null as never;
			}
			const next = { ...existing, ...testRowSchema.parse(update) };
			checkUnique(model, next, existing);
			Object.assign(existing, next);
			// SAFETY: in-memory test adapter returns the updated row for the caller's plugin model.
			return { ...existing } as never;
		},
		savepoint: async (fn) => fn(),
	});
	if (!options?.omitSumEach) {
		adapter.sumEach = async ({ sums }) =>
			sums.map(({ model, field, where }) => {
				let total = 0;
				for (const row of tableOf(model)) {
					if (matchesWhere(row, where)) {
						total += Number(row[field] ?? 0);
					}
				}
				return total;
			});
	}
	adapter.transaction = async (cb) => cb(adapter);

	return {
		adapter,
		tables,
		lockCalls,
		createCalls,
		setNow: (date: Date) => {
			currentNow = date;
		},
	};
};

describe("splits store", () => {
	describe("prefixed IDs and cursors", () => {
		it("generates unique prefixed IDs matching spr_, spru_, sple_, and sppo_", () => {
			const spr = createSplitId("spr");
			const spru = createSplitId("spru");
			const sple = createSplitId("sple");
			const sppo = createSplitId("sppo");

			expect(spr).toMatch(/^spr_/);
			expect(spru).toMatch(/^spru_/);
			expect(sple).toMatch(/^sple_/);
			expect(sppo).toMatch(/^sppo_/);
			expect(spr.length).toBeLessThanOrEqual(48);
			expect(spru.length).toBeLessThanOrEqual(48);
			expect(sple.length).toBeLessThanOrEqual(48);
			expect(sppo.length).toBeLessThanOrEqual(48);
			expect(createSplitId("spr")).not.toBe(spr);
		});

		it("rejects malformed pagination cursors with INVALID_CURSOR", () => {
			expect(() => decodeSplitCursor("not-valid-base64!")).toThrow(
				expect.objectContaining({ errorCode: "INVALID_CURSOR" }),
			);
			expect(() =>
				decodeSplitCursor(Buffer.from("bad-date|spr_1").toString("base64url")),
			).toThrow(expect.objectContaining({ errorCode: "INVALID_CURSOR" }));
		});
	});

	describe("normalizeSplitDestination", () => {
		it("normalizes Kenyan mobile formats to E.164 +254...", () => {
			expect(
				normalizeSplitDestination({
					type: "mobile_money",
					phoneNumber: "0712345678",
				}),
			).toEqual({ type: "mobile_money", phoneNumber: "+254712345678" });

			expect(
				normalizeSplitDestination({
					type: "mobile_money",
					phoneNumber: "254712345678",
				}),
			).toEqual({ type: "mobile_money", phoneNumber: "+254712345678" });

			expect(
				normalizeSplitDestination({
					type: "mobile_money",
					phoneNumber: "+254712345678",
				}),
			).toEqual({ type: "mobile_money", phoneNumber: "+254712345678" });
		});

		it("preserves an international recipient number for provider validation", () => {
			expect(
				normalizeSplitDestination({
					type: "mobile_money",
					phoneNumber: "+14155550100",
				}),
			).toEqual({
				type: "mobile_money",
				phoneNumber: "+14155550100",
			});
		});

		it("throws SPLIT_INVALID_DESTINATION on malformed phone numbers", () => {
			for (const bad of [
				"",
				"12345",
				"+100+1234567",
				"not-a-phone",
				"0800123456",
			]) {
				expect(() =>
					normalizeSplitDestination({
						type: "mobile_money",
						phoneNumber: bad,
					}),
				).toThrow(
					expect.objectContaining({ code: "SPLIT_INVALID_DESTINATION" }),
				);
			}
		});
	});

	describe("recipients", () => {
		it("creates, retrieves, updates, pauses/resumes, locks, and paginates recipients", async () => {
			const db = createInMemoryAdapter(new Date("2026-12-10T10:00:00.000Z"));

			const r1 = await createRecipient(db.adapter, {
				name: "Vendor A",
				externalId: "ext_a",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
				minimumPayout: [{ amount: 2500, currency: DEFAULT_CURRENCY }],
				payoutFee: [{ amount: 150, currency: DEFAULT_CURRENCY }],
				metadata: { tier: "gold" },
			});
			expect(r1.id).toMatch(/^spr_/);
			expect(r1.destination.phoneNumber).toBe("+254712345678");
			expect(r1.status).toBe("active");
			expect(r1.mode).toBe("instant");
			expect(r1.minimumPayout).toEqual([
				{ amount: 2500, currency: DEFAULT_CURRENCY },
			]);
			expect(r1.payoutFee).toEqual([
				{ amount: 150, currency: DEFAULT_CURRENCY },
			]);
			expect(r1.metadata).toEqual({ tier: "gold" });
			expect(db.createCalls[0]?.forceAllowId).toBe(true);

			const found = await findRecipientById(db.adapter, r1.id);
			expect(found).toEqual(r1);

			db.setNow(new Date("2026-12-10T10:01:00.000Z"));
			const updated = await updateRecipient(db.adapter, {
				recipientId: r1.id,
				name: "Vendor A Updated",
				destination: { type: "mobile_money", phoneNumber: "254711223344" },
				mode: "manual",
			});
			expect(updated.name).toBe("Vendor A Updated");
			expect(updated.destination.phoneNumber).toBe("+254711223344");
			expect(updated.mode).toBe("manual");

			const paused = await setRecipientStatus(db.adapter, r1.id, "paused");
			expect(paused.status).toBe("paused");
			const resumed = await setRecipientStatus(db.adapter, r1.id, "active");
			expect(resumed.status).toBe("active");

			const locked = await lockRecipientRow(db.adapter, r1.id);
			expect(locked?.id).toBe(r1.id);
			expect(db.lockCalls).toContainEqual({
				model: "split_recipients",
				lock: "update",
			});

			await expect(
				setRecipientStatus(db.adapter, "spr_missing", "paused"),
			).rejects.toMatchObject({ code: "SPLIT_RECIPIENT_NOT_FOUND" });

			db.setNow(new Date("2026-12-10T10:02:00.000Z"));
			const r2 = await createRecipient(db.adapter, {
				name: "Vendor B",
				destination: { type: "mobile_money", phoneNumber: "0722000111" },
			});
			const r3 = await createRecipient(db.adapter, {
				name: "Vendor C",
				destination: { type: "mobile_money", phoneNumber: "0733000111" },
			});

			const page1 = await listRecipients(db.adapter, { limit: 2 });
			expect(page1.data).toHaveLength(2);
			expect(page1.nextCursor).not.toBeNull();
			const decoded = decodeSplitCursor(page1.nextCursor!);
			expect(decoded.id).toBe(page1.data[1]?.id);

			const page2 = await listRecipients(db.adapter, {
				limit: 2,
				cursor: page1.nextCursor!,
			});
			expect(page2.data).toHaveLength(1);
			expect(page2.nextCursor).toBeNull();
			const allIds = [...page1.data, ...page2.data].map((item) => item.id);
			expect(new Set(allIds)).toEqual(new Set([r1.id, r2.id, r3.id]));
		});

		it("validates minimumPayout and payoutFee money arrays on recipients", async () => {
			const db = createInMemoryAdapter();
			await expect(
				createRecipient(db.adapter, {
					name: "Low Min",
					destination: { type: "mobile_money", phoneNumber: "0712345678" },
					minimumPayout: [{ amount: 500, currency: DEFAULT_CURRENCY }],
				}),
			).rejects.toThrow();

			await expect(
				createRecipient(db.adapter, {
					name: "Neg Fee",
					destination: { type: "mobile_money", phoneNumber: "0712345678" },
					payoutFee: [{ amount: -10, currency: DEFAULT_CURRENCY }],
				}),
			).rejects.toThrow();

			await expect(
				createRecipient(db.adapter, {
					name: "Dup Currency",
					destination: { type: "mobile_money", phoneNumber: "0712345678" },
					minimumPayout: [
						{ amount: 1000, currency: DEFAULT_CURRENCY },
						{ amount: 2000, currency: DEFAULT_CURRENCY },
					],
				}),
			).rejects.toThrow();
		});
	});

	describe("rules", () => {
		it("validates shares, checks recipient existence, prevents duplicate recipients, and enforces single active rule per scope and currency", async () => {
			const db = createInMemoryAdapter();
			const r1 = await createRecipient(db.adapter, {
				name: "Creator 1",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});
			const r2 = await createRecipient(db.adapter, {
				name: "Creator 2",
				destination: { type: "mobile_money", phoneNumber: "0722345678" },
			});

			await expect(
				createRule(db.adapter, {
					scope: { type: "account" },
					currency: DEFAULT_CURRENCY,
					shares: [
						{ recipientId: r1.id, basisPoints: 7000 },
						{ recipientId: r2.id, basisPoints: 4000 },
					],
				}),
			).rejects.toMatchObject({ code: "SPLIT_SHARES_EXCEED_TOTAL" });

			await expect(
				createRule(db.adapter, {
					scope: { type: "account" },
					currency: DEFAULT_CURRENCY,
					shares: [{ recipientId: "spr_does_not_exist", basisPoints: 5000 }],
				}),
			).rejects.toMatchObject({ code: "SPLIT_RECIPIENT_NOT_FOUND" });

			await expect(
				createRule(db.adapter, {
					scope: { type: "account" },
					currency: DEFAULT_CURRENCY,
					shares: [
						{ recipientId: r1.id, basisPoints: 3000 },
						{ recipientId: r1.id, basisPoints: 2000 },
					],
				}),
			).rejects.toThrow(/Duplicate recipientId/);

			const rule1 = await createRule(db.adapter, {
				scope: { type: "product", productId: "prod_1" },
				currency: DEFAULT_CURRENCY,
				shares: [{ recipientId: r1.id, basisPoints: 8000 }],
				releaseDelayHours: 24,
			});
			expect(rule1.id).toMatch(/^spru_/);
			expect(rule1.active).toBe(true);
			expect(rule1.archivedAt).toBeNull();
			expect(await findRuleById(db.adapter, rule1.id)).toEqual(rule1);
			expect(
				await findActiveRuleByScope(
					db.adapter,
					{ type: "product", productId: "prod_1" },
					DEFAULT_CURRENCY,
				),
			).toEqual(rule1);

			await expect(
				createRule(db.adapter, {
					scope: { type: "product", productId: "prod_1" },
					currency: DEFAULT_CURRENCY,
					shares: [{ recipientId: r2.id, basisPoints: 5000 }],
				}),
			).rejects.toMatchObject({ code: "SPLIT_RULE_CONFLICT" });

			const archived = await archiveRule(db.adapter, rule1.id);
			expect(archived.active).toBe(false);
			expect(archived.archivedAt).not.toBeNull();
			expect(
				await findActiveRuleByScope(
					db.adapter,
					{ type: "product", productId: "prod_1" },
					DEFAULT_CURRENCY,
				),
			).toBeNull();

			const rule2 = await createRule(db.adapter, {
				scope: { type: "product", productId: "prod_1" },
				currency: DEFAULT_CURRENCY,
				shares: [{ recipientId: r2.id, basisPoints: 5000 }],
			});
			expect(rule2.active).toBe(true);
			expect(rule2.id).not.toBe(rule1.id);

			const listedActive = await listRules(db.adapter, {
				scopeType: "product",
				active: true,
			});
			expect(listedActive.data.map((r) => r.id)).toEqual([rule2.id]);
		});

		it("translates unique constraint race on split_rules into SPLIT_RULE_CONFLICT", async () => {
			const db = createInMemoryAdapter();
			const recipient = await createRecipient(db.adapter, {
				name: "Race Target",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});
			await createRule(db.adapter, {
				scope: { type: "account" },
				currency: DEFAULT_CURRENCY,
				shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
			});

			const racingAdapter = partialFake<DBAdapter>({
				...db.adapter,
				findOne: async () => null,
			});
			await expect(
				createRule(racingAdapter, {
					scope: { type: "account" },
					currency: DEFAULT_CURRENCY,
					shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
				}),
			).rejects.toMatchObject({ code: "SPLIT_RULE_CONFLICT" });
		});
	});

	describe("ledger entries", () => {
		it("appends idempotently on idempotencyKey without duplicating rows (including unique race)", async () => {
			const db = createInMemoryAdapter();
			const recipient = await createRecipient(db.adapter, {
				name: "Seller",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});

			const first = await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 50_000,
				ruleId: "spru_1",
				refundPolicy: "carry_negative",
				paymentIntentId: "pi_1",
				lineItemId: "li_1",
				availableAt: null,
				idempotencyKey: `alloc:pi_1:li_1:${recipient.id}`,
			});
			expect(first.created).toBe(true);
			expect(first.entry.id).toMatch(/^sple_/);
			expect(first.entry.refundPolicy).toBe("carry_negative");
			expect(first.entry.idempotencyKey).toBe(
				`alloc:pi_1:li_1:${recipient.id}`,
			);

			const second = await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 50_000,
				ruleId: "spru_1",
				refundPolicy: "carry_negative",
				paymentIntentId: "pi_1",
				lineItemId: "li_1",
				availableAt: null,
				idempotencyKey: `alloc:pi_1:li_1:${recipient.id}`,
			});
			expect(second.created).toBe(false);
			expect(second.entry.id).toBe(first.entry.id);

			let findOneCalls = 0;
			const racingAdapter = partialFake<DBAdapter>({
				...db.adapter,
				findOne: async (args) => {
					findOneCalls += 1;
					if (findOneCalls === 1) return null;
					return db.adapter.findOne(args);
				},
			});
			const raced = await appendLedgerEntry(racingAdapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 50_000,
				ruleId: "spru_1",
				refundPolicy: "carry_negative",
				paymentIntentId: "pi_1",
				lineItemId: "li_1",
				availableAt: null,
				idempotencyKey: `alloc:pi_1:li_1:${recipient.id}`,
			});
			expect(raced.created).toBe(false);
			expect(raced.entry.id).toBe(first.entry.id);
			expect(db.tables.get("split_ledger_entries")).toHaveLength(1);
		});

		it("finds ledger entries by recipient (paginated and full), by payment intent, and unreleased due credits", async () => {
			const db = createInMemoryAdapter(new Date("2026-12-10T10:00:00.000Z"));
			const recipient = await createRecipient(db.adapter, {
				name: "Seller",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});

			const dueCredit = await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 10_000,
				paymentIntentId: "pi_due",
				availableAt: new Date("2026-12-10T11:00:00.000Z"),
				idempotencyKey: "alloc:pi_due",
			});

			db.setNow(new Date("2026-12-10T10:01:00.000Z"));
			const releasedCredit = await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 20_000,
				paymentIntentId: "pi_released",
				availableAt: new Date("2026-12-10T11:00:00.000Z"),
				idempotencyKey: "alloc:pi_released",
			});
			await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_released",
				amount: 0,
				paymentIntentId: "pi_released",
				idempotencyKey: `release:${releasedCredit.entry.id}`,
			});

			db.setNow(new Date("2026-12-10T10:02:00.000Z"));
			await appendLedgerEntry(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 30_000,
				paymentIntentId: "pi_future",
				availableAt: new Date("2026-12-10T18:00:00.000Z"),
				idempotencyKey: "alloc:pi_future",
			});

			const due = await findUnreleasedCreditsDue(db.adapter, {
				asOf: new Date("2026-12-10T12:00:00.000Z"),
			});
			expect(due.map((e) => e.id)).toEqual([dueCredit.entry.id]);

			const byPi = await findLedgerEntriesByPaymentIntent(
				db.adapter,
				"pi_released",
			);
			expect(byPi).toHaveLength(2);

			const page1 = await findLedgerEntriesByRecipient(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				limit: 2,
			});
			expect(page1.data).toHaveLength(2);
			expect(page1.nextCursor).not.toBeNull();
			const page2 = await findLedgerEntriesByRecipient(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				limit: 2,
				cursor: page1.nextCursor!,
			});
			expect(page2.data).toHaveLength(2);
			expect(page2.nextCursor).toBeNull();

			const all = await findAllLedgerEntriesByRecipient(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(all).toHaveLength(4);
		});
	});

	describe("payouts", () => {
		it("creates, looks up by id/idempotencyKey/conversation, locks, updates, lists, and sums 24h rolling gross amount", async () => {
			const now = new Date("2026-12-10T12:00:00.000Z");
			const db = createInMemoryAdapter(now);
			const recipient = await createRecipient(db.adapter, {
				name: "Payout Target",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});
			const otherRecipient = await createRecipient(db.adapter, {
				name: "Other Target",
				destination: { type: "mobile_money", phoneNumber: "0722345678" },
			});

			const pPending = await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 10_000,
				feeAmount: 500,
				netAmount: 9_500,
				status: "pending",
				idempotencyKey: "po:pending",
				createdAt: new Date("2026-12-10T11:00:00.000Z"),
			});
			expect(pPending.id).toMatch(/^sppo_/);

			const pProcessing = await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 20_000,
				feeAmount: 0,
				netAmount: 20_000,
				status: "processing",
				providerOriginatorConversationId: "orig_1",
				providerConversationId: "conv_1",
				idempotencyKey: "po:processing",
				createdAt: new Date("2026-12-10T06:00:00.000Z"),
			});

			await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 30_000,
				feeAmount: 0,
				netAmount: 30_000,
				status: "succeeded",
				idempotencyKey: "po:succeeded",
				createdAt: new Date("2026-12-09T12:00:00.000Z"),
			});

			await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 99_000,
				feeAmount: 0,
				netAmount: 99_000,
				status: "failed",
				idempotencyKey: "po:failed",
				createdAt: new Date("2026-12-10T11:30:00.000Z"),
			});

			await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 88_000,
				feeAmount: 0,
				netAmount: 88_000,
				status: "succeeded",
				idempotencyKey: "po:old",
				createdAt: new Date("2026-12-09T11:59:59.000Z"),
			});

			await createSplitPayoutRow(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 44_000,
				feeAmount: 0,
				netAmount: 44_000,
				status: "succeeded",
				idempotencyKey: "po:future",
				createdAt: new Date("2026-12-10T12:00:01.000Z"),
			});

			await createSplitPayoutRow(db.adapter, {
				recipientId: otherRecipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 77_000,
				feeAmount: 0,
				netAmount: 77_000,
				status: "succeeded",
				idempotencyKey: "po:other",
				createdAt: new Date("2026-12-10T11:00:00.000Z"),
			});

			const rollingSum = await sumRecentPayoutGrossAmount(db.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				now,
			});
			expect(rollingSum).toBe(60_000);

			const fallbackAdapter = partialFake<DBAdapter>({
				...db.adapter,
				sumEach: undefined,
			});
			expect(
				await sumRecentPayoutGrossAmount(fallbackAdapter, {
					recipientId: recipient.id,
					currency: DEFAULT_CURRENCY,
					now,
				}),
			).toBe(60_000);

			expect(await findSplitPayoutById(db.adapter, pPending.id)).toEqual(
				pPending,
			);
			expect(
				await findSplitPayoutByIdempotencyKey(db.adapter, "po:pending"),
			).toEqual(pPending);
			expect(
				await findSplitPayoutByConversation(db.adapter, {
					originatorConversationId: "orig_1",
				}),
			).toEqual(pProcessing);
			expect(
				await findSplitPayoutByConversation(db.adapter, {
					conversationId: "conv_1",
				}),
			).toEqual(pProcessing);

			const lockedPayout = await lockSplitPayoutRow(db.adapter, pPending.id);
			expect(lockedPayout?.id).toBe(pPending.id);
			expect(db.lockCalls).toContainEqual({
				model: "split_payouts",
				lock: "update",
			});

			const settled = await updateSplitPayoutRow(db.adapter, {
				splitPayoutId: pProcessing.id,
				status: "succeeded",
				completedAt: now,
			});
			expect(settled?.status).toBe("succeeded");
			expect(settled?.completedAt).toBe(now.toISOString());

			const listPage = await listSplitPayouts(db.adapter, {
				recipientId: recipient.id,
				status: "succeeded",
				limit: 2,
			});
			expect(listPage.data).toHaveLength(2);
			expect(listPage.nextCursor).not.toBeNull();
		});

		it("rejects unsupported currencies and invalid rule shares with 400 VALIDATION_ERROR", async () => {
			const db = createInMemoryAdapter();
			const recipient = await createRecipient(db.adapter, {
				name: "Validation Vendor",
				destination: { type: "mobile_money", phoneNumber: "0712345689" },
			});

			await expect(
				createRule(db.adapter, {
					scope: { type: "account" },
					currency: Currency.USD,
					shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
				}),
			).rejects.toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});

			let dupError: unknown;
			try {
				await createRule(db.adapter, {
					scope: { type: "account" },
					currency: DEFAULT_CURRENCY,
					shares: [
						{ recipientId: recipient.id, basisPoints: 2000 },
						{ recipientId: recipient.id, basisPoints: 3000 },
					],
				});
			} catch (error) {
				dupError = error;
			}
			expect(dupError).toBeInstanceOf(ApiError);
			expect(dupError).toMatchObject({
				errorCode: "VALIDATION_ERROR",
				statusCode: 400,
			});
		});
	});
});
