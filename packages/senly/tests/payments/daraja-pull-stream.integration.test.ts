import { setDefaultTimeout } from "bun:test";

import { ProviderWatchCursorStatus } from "@senly/machines";
import { daraja } from "@senly/provider/daraja";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
	readWindowStream,
	type ReadWindowStreamInput,
} from "@/core/payments/observe/window-stream";
import { inspectConfigured } from "@/core/providers/configured";
import {
	type MigratedDatabase,
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { installCatalog } from "@/test-support/provider-scope";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"Provider window persistence on %s",
	(engine) => {
		setDefaultTimeout(120000);
		let db: MigratedDatabase;
		let restore: () => void;
		beforeAll(async () => {
			restore = installCatalog(
				inspectConfigured({
					providers: { mobile: daraja() },
					mode: "test",
					baseURL: "https://merchant.example",
				}).input,
			);
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300000);
		afterAll(async () => {
			await db?.teardown();
		}, 60000);
		test.each(["first", "middle", "crash", "budget"] as const)(
			"resumes at the first uncommitted offset after a %s interruption",
			async (interruption) => {
				const key = {
					provider: "mobile",
					network: "mpesa",
					account: "600000",
					stream: "pull-" + interruption,
				};
				const now = new Date();
				const historyMs = 48 * 3600000;
				const start = BigInt(now.getTime() - historyMs);
				const end = { order: BigInt(now.getTime()), token: "" };
				const target = 70;
				const committed: number[] = [];
				const stop =
					interruption === "first" ? 0 : interruption === "budget" ? 64 : 30;
				let offset = 0;
				let interrupt = true;
				const run = () =>
					readWindowStream({
						provider: key.provider,
						account: key.account,
						now,
						stream: {
							id: key.stream,
							network: key.network,
							activeEveryMs: 600000,
							idleEveryMs: 600000,
							historyMs,
						},
						head: async () => ({
							ok: true,
							attempts: 1,
							value: { position: end, headTime: now, latestTime: now },
						}),
						scan: async ({ after }) => {
							expect(after.order).toBe(start);
							offset = Number(after.token);
							if (
								interrupt &&
								offset === stop &&
								interruption !== "crash" &&
								interruption !== "budget"
							)
								return {
									ok: false,
									attempts: 1,
									failure: { kind: "breaker_open" },
								};
							return {
								ok: true,
								attempts: 1,
								value: {
									facts: [],
									dropped: [],
									next:
										offset + 1 === target
											? end
											: { order: start, token: String(offset + 1) },
									nextTime: now,
								},
							};
						},
						storeFacts: async () => {
							if (interrupt && offset === stop && interruption === "crash")
								throw new Error("interrupted storage");
							committed.push(offset);
							return {
								transactions: 1,
								recovered: 1,
								duplicates: 0,
								unmatched: 0,
								errors: 0,
							};
						},
						cursors: db.internal,
					} satisfies ReadWindowStreamInput);
				if (interruption === "crash")
					await expect(run()).rejects.toThrow("interrupted storage");
				else
					expect((await run()).status).toBe(
						interruption === "budget" ? "advanced" : "failed",
					);
				expect(await db.internal.findProviderWatchCursor(key)).toMatchObject({
					status:
						interruption === "budget"
							? ProviderWatchCursorStatus.ACTIVE
							: ProviderWatchCursorStatus.FAILING,
					position: { order: start, token: stop === 0 ? "" : String(stop) },
				});
				interrupt = false;
				expect((await run()).status).toBe("advanced");
				if (interruption === "first")
					expect((await run()).status).toBe("advanced");
				expect(await db.internal.findProviderWatchCursor(key)).toMatchObject({
					status: ProviderWatchCursorStatus.ACTIVE,
					position: end,
				});
				expect(committed).toEqual(Array.from({ length: target }, (_, i) => i));
			},
		);
	},
);
