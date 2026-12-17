import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import type { ProviderWatchCursorKey } from "@/core/db/adapters/internal/provider-watch-cursors";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["provider_watch_cursors"];

const MAX_38_DIGITS = 10n ** 38n - 1n;
const FOUR_BYTE_CHAR = "𝔸";

const keyFor = (stream: string): ProviderWatchCursorKey => ({
	provider: "DARAJA",
	network: "mpesa",
	account: "acct_600123",
	stream,
});

const waitUntil = async (condition: () => Promise<boolean>) => {
	const deadline = Date.now() + 4_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("condition never held");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"provider_watch_cursors on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES));
			await db.apply(await db.plan());
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const storedPosition = async (key: ProviderWatchCursorKey) =>
			(await db.internal.findProviderWatchCursor(key))?.position ?? null;

		it("creates the cursor on the first advance and stores a higher order", async () => {
			const key = keyFor("pull-higher");
			const created = await db.internal.advanceProviderWatchCursor(key, {
				order: 1_700_000_000_000n,
				token: "window-a",
			});
			expect(created.status).toBe("ACTIVE");
			expect(created.position).toEqual({
				order: 1_700_000_000_000n,
				token: "window-a",
			});

			await db.internal.advanceProviderWatchCursor(key, {
				order: 1_700_000_060_000n,
				token: "window-b",
			});
			expect(await storedPosition(key)).toEqual({
				order: 1_700_000_060_000n,
				token: "window-b",
			});
		});

		it("refuses a lower order and keeps the stored position at 38 digits", async () => {
			const key = keyFor("pull-lower");
			await db.internal.advanceProviderWatchCursor(key, {
				order: MAX_38_DIGITS,
				token: "top",
			});

			await expect(
				db.internal.advanceProviderWatchCursor(key, {
					order: MAX_38_DIGITS - 1n,
					token: "below",
				}),
			).rejects.toThrow(
				`Watch cursor DARAJA/mpesa/acct_600123/pull-lower is at order ${MAX_38_DIGITS}, and order ${MAX_38_DIGITS - 1n} is lower. A watch cursor never moves backwards.`,
			);
			expect(await storedPosition(key)).toEqual({
				order: MAX_38_DIGITS,
				token: "top",
			});
		});

		it("leaves the row untouched when the order and token are the same", async () => {
			const key = keyFor("pull-same");
			const first = await db.internal.advanceProviderWatchCursor(key, {
				order: 42n,
				token: "t-42",
			});
			const again = await db.internal.advanceProviderWatchCursor(key, {
				order: 42n,
				token: "t-42",
			});
			expect(again).toEqual(first);
			expect(await db.internal.findProviderWatchCursor(key)).toEqual(first);
		});

		it("ends on the highest order when advances race", async () => {
			const key = keyFor("pull-race");
			const orders = [3n, 9n, 1n, 7n, 10n, 2n, 8n, 5n, 6n, 4n];
			const results = await Promise.allSettled(
				orders.map((order) =>
					db.internal.advanceProviderWatchCursor(key, {
						order,
						token: `t-${order}`,
					}),
				),
			);
			for (const result of results) {
				if (result.status === "rejected") {
					expect(String(result.reason)).toContain("never moves backwards");
				}
			}
			expect(await storedPosition(key)).toEqual({ order: 10n, token: "t-10" });
		});

		it("stores a cursor with every key column at full length in four-byte characters", async () => {
			const columns = {
				provider: FOUR_BYTE_CHAR.repeat(64),
				network: FOUR_BYTE_CHAR.repeat(64),
				account: FOUR_BYTE_CHAR.repeat(128),
				stream: FOUR_BYTE_CHAR.repeat(64),
			};
			const id = uuidv7();
			await db.insert("provider_watch_cursors", {
				id,
				...columns,
				position_order: "1",
				position_token: "first",
			});
			expect(await db.select("provider_watch_cursors", { id })).toEqual([
				expect.objectContaining(columns),
			]);
		});

		it("keeps the last update time when a waiting advance is refused inside a committed transaction", async () => {
			const key = keyFor("pull-refused-time");
			const created = await db.internal.advanceProviderWatchCursor(key, {
				order: 1n,
				token: "t-1",
			});
			const firstAdvanced = Promise.withResolvers<void>();
			const releaseFirst = Promise.withResolvers<void>();
			const first = runWithTransaction(db.adapter, async () => {
				const advanced = await db.internal.advanceProviderWatchCursor(key, {
					order: 10n,
					token: "t-10",
				});
				firstAdvanced.resolve();
				await releaseFirst.promise;
				return advanced;
			});
			await firstAdvanced.promise;
			const waitsBefore = await db.lockWaits();
			const second = runWithTransaction(db.adapter, () =>
				db.internal
					.advanceProviderWatchCursor(key, { order: 5n, token: "t-5" })
					.then(() => null, String),
			);
			await waitUntil(async () => (await db.lockWaits()) > waitsBefore);
			releaseFirst.resolve();
			const advanced = await first;

			expect(await second).toContain("never moves backwards");
			expect(advanced.updated_at.getTime()).toBeGreaterThan(
				created.updated_at.getTime(),
			);
			expect(await db.internal.findProviderWatchCursor(key)).toEqual(advanced);
		});

		it("moves an active cursor to FAILING without changing its position and recovers to ACTIVE on the next advance", async () => {
			const key = keyFor("pull-fail-recover");
			const created = await db.internal.advanceProviderWatchCursor(key, {
				order: 1_700_000_000_000n,
				token: "window-1",
			});
			expect(created.status).toBe("ACTIVE");

			const failing = await db.internal.failProviderWatchCursor(key, {
				order: 1_699_999_000_000n,
				token: "ignored-fallback",
			});
			expect(failing.status).toBe("FAILING");
			expect(failing.position).toEqual(created.position);

			const stillFailing = await db.internal.failProviderWatchCursor(key, {
				order: 1_699_999_000_000n,
				token: "ignored-fallback",
			});
			expect(stillFailing.status).toBe("FAILING");
			expect(stillFailing.position).toEqual(created.position);

			const recoveredSame = await db.internal.advanceProviderWatchCursor(
				key,
				created.position,
			);
			expect(recoveredSame.status).toBe("ACTIVE");
			expect(recoveredSame.position).toEqual(created.position);

			await db.internal.failProviderWatchCursor(key, created.position);
			const recoveredHigher = await db.internal.advanceProviderWatchCursor(
				key,
				{
					order: 1_700_000_600_000n,
					token: "window-2",
				},
			);
			expect(recoveredHigher.status).toBe("ACTIVE");
			expect(recoveredHigher.position).toEqual({
				order: 1_700_000_600_000n,
				token: "window-2",
			});
		});

		it("creates a FAILING cursor at the fallback position when the first read fails", async () => {
			const key = keyFor("pull-first-fail");
			const fallback = {
				order: 1_700_000_000_000n,
				token: "",
			};
			const failing = await db.internal.failProviderWatchCursor(key, fallback);
			expect(failing.status).toBe("FAILING");
			expect(failing.position).toEqual(fallback);
			expect(await db.internal.findProviderWatchCursor(key)).toEqual(failing);
		});

		it("preserves a PAUSED cursor without throwing when failProviderWatchCursor races with pause", async () => {
			const key = keyFor("pull-paused-fail");
			const created = await db.internal.advanceProviderWatchCursor(key, {
				order: 1_700_000_000_000n,
				token: "window-1",
			});
			await db.update(
				"provider_watch_cursors",
				{ status: "PAUSED" },
				{ stream: key.stream },
			);

			const afterFail = await db.internal.failProviderWatchCursor(
				key,
				created.position,
			);
			expect(afterFail.status).toBe("PAUSED");
			expect(afterFail.position).toEqual(created.position);
		});
	},
);
