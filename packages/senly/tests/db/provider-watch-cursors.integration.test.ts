import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

const keyFor = (stream: string): ProviderWatchCursorKey => ({
	provider: "DARAJA",
	network: "mpesa",
	account: "acct_600123",
	stream,
});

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
	},
);
