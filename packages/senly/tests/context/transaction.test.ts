import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { __getSenlyGlobal } from "@/core/context/global";
import {
	getCurrentAdapter,
	queueAfterTransactionHook,
	runWithAdapter,
	runWithTransaction,
} from "@/core/context/transaction";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

const run = promisify(execFile);

const transactionHarness = (order: string[]) => {
	const base = partialFake<DBAdapter>({});
	const transaction = partialFake<DBTransactionAdapter>({});
	let calls = 0;

	base.transaction = async (callback) => {
		calls += 1;
		order.push("transaction:start");
		try {
			const result = await callback(transaction);
			order.push("transaction:commit");
			return result;
		} catch (error) {
			order.push("transaction:rollback");
			throw error;
		}
	};

	return { base, transaction, calls: () => calls };
};

describe("adapter transaction context", () => {
	test("opens a real transaction inside a base-adapter scope", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await runWithAdapter(harness.base, async () => {
			expect(await getCurrentAdapter(harness.base)).toBe(harness.base);

			await runWithTransaction(harness.base, async () => {
				expect(await getCurrentAdapter(harness.base)).toBe(harness.transaction);
				await queueAfterTransactionHook(async () => {
					order.push("hook");
				});
				order.push("transaction:body");

				await runWithTransaction(harness.base, async () => {
					expect(await getCurrentAdapter(harness.base)).toBe(
						harness.transaction,
					);
				});
			});
		});

		expect(harness.calls()).toBe(1);
		expect(order).toEqual([
			"transaction:start",
			"transaction:body",
			"transaction:commit",
			"hook",
		]);
	});

	test("does not run a queued hook after rollback", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await expect(
			runWithAdapter(harness.base, () =>
				runWithTransaction(harness.base, async () => {
					await queueAfterTransactionHook(async () => {
						order.push("hook");
					});
					throw new Error("rollback");
				}),
			),
		).rejects.toThrow("rollback");

		expect(order).toEqual(["transaction:start", "transaction:rollback"]);
	});

	test("runs a hook immediately when no transaction is active", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await runWithAdapter(harness.base, async () => {
			await queueAfterTransactionHook(async () => {
				order.push("hook");
			});
			order.push("body");
		});

		expect(harness.calls()).toBe(0);
		expect(order).toEqual(["hook", "body"]);
	});
});

const noTransactionAdapter = (writes: string[]) => {
	const adapter = partialFake<DBAdapter>({
		id: "kysely",
		options: {
			adapterConfig: { adapterId: "kysely", transaction: false },
		},
	});
	adapter.transaction = async (callback) => {
		writes.push("transaction:start");
		return callback(adapter);
	};
	return adapter;
};

describe("an adapter configured with transaction: false", () => {
	test("refuses money work before its callback writes anything", async () => {
		const writes: string[] = [];
		const adapter = noTransactionAdapter(writes);

		await expect(
			runWithTransaction(
				adapter,
				async () => {
					writes.push("ledger_entries");
				},
				{ requireTransaction: true },
			),
		).rejects.toMatchObject({
			errorCode: "DATABASE_TRANSACTIONS_REQUIRED",
			statusCode: 500,
			context: { missing: "adapter_transactions" },
		});
		expect(writes).toEqual([]);
	});

	test("runs work that does not need a transaction and its after-commit hook", async () => {
		const writes: string[] = [];
		const adapter = noTransactionAdapter(writes);

		const result = await runWithTransaction(adapter, async () => {
			expect(
				await getCurrentAdapter(partialFake<DBTransactionAdapter>({})),
			).toBe(adapter);
			await queueAfterTransactionHook(async () => {
				writes.push("hook");
			});
			writes.push("products");
			return "prod_1";
		});

		expect(result).toBe("prod_1");
		expect(writes).toEqual(["transaction:start", "products", "hook"]);
	});

	test("refuses money work nested inside work that runs without a transaction", async () => {
		const writes: string[] = [];
		const adapter = noTransactionAdapter(writes);

		await expect(
			runWithTransaction(adapter, async () => {
				writes.push("customers");
				await runWithTransaction(
					adapter,
					async () => {
						writes.push("customer_meter_credits");
					},
					{ requireTransaction: true },
				);
			}),
		).rejects.toMatchObject({
			errorCode: "DATABASE_TRANSACTIONS_REQUIRED",
			context: { missing: "adapter_transactions" },
		});
		expect(writes).toEqual(["transaction:start", "customers"]);
	});

	test("runs money work on an adapter that opens transactions", async () => {
		const order: string[] = [];
		const harness = transactionHarness(order);

		await runWithTransaction(
			harness.base,
			async () => {
				order.push("transaction:body");
			},
			{ requireTransaction: true },
		);

		expect(order).toEqual([
			"transaction:start",
			"transaction:body",
			"transaction:commit",
		]);
	});
});

describe("a runtime without AsyncLocalStorage", () => {
	const withoutAsyncHooks = `
export async function resolve(specifier, context, next) {
	if (specifier === "node:async_hooks" || specifier === "async_hooks") {
		throw Object.assign(new Error("No such built-in module: " + specifier), {
			code: "ERR_UNKNOWN_BUILTIN_MODULE",
		});
	}
	try {
		return await next(specifier, context);
	} catch (error) {
		const unresolved = ["ERR_MODULE_NOT_FOUND", "ERR_UNSUPPORTED_DIR_IMPORT"];
		if (!unresolved.includes(error?.code) || !specifier.startsWith(".")) throw error;
		for (const suffix of [".ts", "/index.ts"]) {
			try {
				return await next(specifier + suffix, context);
			} catch {}
		}
		throw error;
	}
}`;
	const dataUrl = (source: string) =>
		`data:text/javascript,${encodeURIComponent(source)}`;
	const registerLoader = dataUrl(
		`import { register } from "node:module"; register(${JSON.stringify(dataUrl(withoutAsyncHooks))});`,
	);
	const transactionModule = fileURLToPath(
		new URL("../../src/context/transaction.ts", import.meta.url),
	);
	const script = `
import { runWithTransaction } from ${JSON.stringify(transactionModule)};
const outcomes = {};
for (const [name, options] of [["money", { requireTransaction: true }], ["other", {}]]) {
	const order = [];
	const adapter = {
		transaction: async (callback) => {
			order.push("transaction:start");
			return callback({});
		},
	};
	try {
		await runWithTransaction(adapter, async () => order.push("transaction:body"), options);
		outcomes[name] = { order };
	} catch (error) {
		outcomes[name] = { order, errorCode: error.errorCode, context: error.context };
	}
}
console.log("OUTCOMES " + JSON.stringify(outcomes));
`;

	test("refuses money work and other work before opening a transaction", async () => {
		const { stdout } = await run(
			"node",
			["--import", registerLoader, "--input-type=module", "-e", script],
			{ timeout: 30_000 },
		);
		const line = stdout.split("\n").find((l) => l.startsWith("OUTCOMES "));
		const refused = {
			order: [],
			errorCode: "DATABASE_TRANSACTIONS_REQUIRED",
			context: { missing: "async_local_storage" },
		};

		expect(JSON.parse(line?.slice("OUTCOMES ".length) ?? "null")).toEqual({
			money: refused,
			other: refused,
		});
	}, 60_000);
});

describe("concurrent transactions", () => {
	const senlyContext = __getSenlyGlobal().context;
	let savedStorage: (typeof senlyContext)["adapterAsyncStorage"];

	beforeEach(() => {
		savedStorage = senlyContext.adapterAsyncStorage;
		delete senlyContext.adapterAsyncStorage;
	});

	afterEach(() => {
		if (savedStorage) senlyContext.adapterAsyncStorage = savedStorage;
	});

	test("each callback sees only its own transaction adapter, from the first call onward", async () => {
		const opened: DBTransactionAdapter[] = [];
		const base = partialFake<DBAdapter>({});
		base.transaction = async (callback) => {
			const trx = partialFake<DBTransactionAdapter>({
				id: `trx_${opened.length}`,
			});
			opened.push(trx);
			return callback(trx);
		};
		const count = 8;
		let started = 0;
		const { promise: allStarted, resolve: releaseAll } =
			Promise.withResolvers<void>();

		const seen = await Promise.all(
			Array.from({ length: count }, () =>
				runWithTransaction(base, async () => {
					const before = await getCurrentAdapter(base);
					started += 1;
					if (started === count) releaseAll();
					await allStarted;
					return { before, after: await getCurrentAdapter(base) };
				}),
			),
		);

		expect(opened).toHaveLength(count);
		expect(seen.map(({ before }) => before)).toEqual(
			seen.map(({ after }) => after),
		);
		expect(new Set(seen.map(({ after }) => after))).toEqual(new Set(opened));
	});
});

describe("deadlock retries", () => {
	const deadlockingAdapter = (failures: number) => {
		const adapter = partialFake<DBAdapter>({});
		let attempts = 0;
		adapter.transaction = async (callback) => {
			attempts += 1;
			if (attempts <= failures) {
				throw Object.assign(new Error("Deadlock found"), {
					code: "ER_LOCK_DEADLOCK",
				});
			}
			return callback(partialFake<DBTransactionAdapter>({}));
		};
		return { adapter, attempts: () => attempts };
	};

	const stubImmediateTimeout = (delays: number[]) =>
		vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, ms) => {
			delays.push(ms ?? 0);
			if (callback instanceof Function) callback();
			return partialFake<ReturnType<typeof setTimeout>>({});
		});

	test("retries a deadlock after a growing random delay and returns the later success", async () => {
		const delays: number[] = [];
		const timeout = stubImmediateTimeout(delays);
		const random = vi.spyOn(Math, "random").mockReturnValue(1);
		try {
			const { adapter, attempts } = deadlockingAdapter(3);

			await expect(runWithTransaction(adapter, async () => "ok")).resolves.toBe(
				"ok",
			);
			expect({ attempts: attempts(), delays }).toEqual({
				attempts: 4,
				delays: [10, 20, 40],
			});
		} finally {
			timeout.mockRestore();
			random.mockRestore();
		}
	});

	test("throws the deadlock after the eighth attempt without a final delay", async () => {
		const delays: number[] = [];
		const timeout = stubImmediateTimeout(delays);
		try {
			const { adapter, attempts } = deadlockingAdapter(100);

			await expect(
				runWithTransaction(adapter, async () => "ok"),
			).rejects.toMatchObject({ code: "ER_LOCK_DEADLOCK" });
			expect({ attempts: attempts(), delays: delays.length }).toEqual({
				attempts: 8,
				delays: 7,
			});
		} finally {
			timeout.mockRestore();
		}
	});
});
