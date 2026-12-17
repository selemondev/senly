import { createHash } from "node:crypto";

import { IdempotencyKeyReuseError } from "@senly/errors";
import { IdempotencyRecordStatus } from "@senly/machines/idempotency_record/idempotency_record.machine";
import { describe, expect, test } from "vitest";

import type { IdempotencyStoreContext } from "@/core/idempotency";
import {
	findIdempotencyReplay,
	idempotencyRequestHashes,
} from "@/core/idempotency";
import type { IdempotencyRecord } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

type JsonPrimitive = string | number | boolean | null | undefined;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

const localeSorted = (value: JsonValue): JsonValue => {
	if (Array.isArray(value)) return value.map(localeSorted);
	if (value === null || !(value instanceof Object)) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, entry]) => entry !== undefined)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, entry]) => [key, localeSorted(entry)]),
	);
};

const hashBeforeCodeUnitOrder = (body: JsonValue): string =>
	createHash("sha256")
		.update(JSON.stringify(localeSorted(body)))
		.digest("hex");

const storedRecord = (requestHash: string): IdempotencyRecord => ({
	id: "idem_1",
	scope: "customer_balance_transaction.create",
	key: "retry-1",
	request_hash: requestHash,
	status: IdempotencyRecordStatus.COMPLETED,
	response_body: JSON.stringify({ id: "cbtxn_1" }),
	response_status: 201,
	error_body: null,
	locked_until: null,
	completed_at: 1_900_000_000,
	failed_at: null,
	expires_at: Math.floor(Date.now() / 1000) + 3_600,
	created_at: 1_900_000_000,
	updated_at: 1_900_000_000,
});

const storeHolding = (record: IdempotencyRecord) =>
	partialFake<IdempotencyStoreContext>({
		internalAdapter: { findIdempotencyRecord: async () => record },
	});

const lookup = (record: IdempotencyRecord, body: JsonValue) =>
	findIdempotencyReplay(storeHolding(record), {
		scope: record.scope,
		key: record.key,
		...idempotencyRequestHashes(body),
	});

describe("a record stored under the localeCompare fingerprint", () => {
	const mixedCase = {
		customer_id: "cus_1",
		metadata: { b_1: "x", B_2: "y", a10: "z", a2: "w", _tag: "v" },
	};
	const digitsAndUnderscores = {
		amount: -500,
		metadata: { item_10: 1, item_2: 2, item2_: 3, Item_1: 4, "9": 5, _: 6 },
	};

	test.each([
		["mixed-case keys", mixedCase],
		["digit and underscore keys", digitsAndUnderscores],
	])(
		"still replays a retry with %s after the sort order changed",
		async (_name, body) => {
			const { requestHash } = idempotencyRequestHashes(body);
			const legacy = hashBeforeCodeUnitOrder(body);
			expect(requestHash).not.toBe(legacy);

			const replay = await lookup(storedRecord(legacy), body);

			expect(replay).toMatchObject({ kind: "replay", responseStatus: 201 });
		},
	);

	test("a different body is still refused as key reuse", async () => {
		const stored = storedRecord(hashBeforeCodeUnitOrder(mixedCase));

		await expect(
			lookup(stored, { ...mixedCase, customer_id: "cus_2" }),
		).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
	});
});
