import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import {
	CounterStrategy,
	GaugeStrategy,
	Ingestion,
	type MeterEvent,
} from "../src/index";
import { fakeBilling } from "./fake-billing";
import { checkpointStore } from "./fixtures/checkpoint-store";

const worker = fileURLToPath(
	new URL("./fixtures/crash-worker.ts", import.meta.url),
);

for (const strategy of ["counter", "gauge"]) {
	test.each(["before-save", "before-submit", "before-ack", "during-cleanup"])(
		strategy + " recovers after process exit at %s",
		async (phase) => {
			const cwd = mkdtempSync(join(tmpdir(), "ingestion-"));
			const run = (step: string, retry = false) => {
				const result = spawnSync(
					process.execPath,
					[worker, strategy, step, retry ? "retry" : ""],
					{ cwd, encoding: "utf8", timeout: 5000 },
				);
				expect(result.status, result.stderr).toBe(step === "recover" ? 0 : 42);
			};
			const submissions = join(cwd, "submissions");
			try {
				run(phase);
				const submitted = phase === "before-ack" || phase === "during-cleanup";
				expect(existsSync(submissions)).toBe(submitted);
				// The producer must retry a sample that never reached the durable checkpoint.
				run("recover", phase === "before-save");
				run("recover");
				const batches = readFileSync(submissions, "utf8").trim().split("\n");
				expect(batches).toHaveLength(submitted ? 2 : 1);
				const fake = fakeBilling();
				for (const batch of batches) {
					const events: MeterEvent[] = JSON.parse(batch, (key, value) =>
						key === "timestamp" ? new Date(value) : value,
					);
					await fake.billing.meterEvents.batch({ events });
				}
				expect(fake.total("units")).toBe(strategy === "counter" ? 10 : 15);
			} finally {
				rmSync(cwd, { recursive: true, force: true });
			}
		},
	);
}

test.each(["counter", "gauge"])(
	"%s rejects a stale process and resumes from the other process's checkpoint",
	async (strategy) => {
		const cwd = mkdtempSync(join(tmpdir(), "ingestion-"));
		const db = new DatabaseSync(join(cwd, "checkpoints.sqlite"));
		const store = checkpointStore(db);
		const fake = fakeBilling();
		const errors: string[] = [];
		const origin = Date.UTC(2025, 0, 1);
		const open = () => {
			const ingestion = Ingestion({
				billing: fake.billing,
				store,
				onError: (error) => errors.push(error.code),
			});
			const options = { property: "units", interval: 0 };
			const client = ingestion
				.strategy(
					strategy === "counter"
						? new CounterStrategy(options)
						: new GaugeStrategy({ ...options, per: "second" }),
				)
				.ingest("usage")
				.client({ externalCustomerId: "site" });
			return { ingestion, client };
		};
		try {
			const stale = open();
			await stale.client.record(10, { at: origin });
			const winner = spawnSync(
				process.execPath,
				[worker, strategy, "recover", "retry"],
				{ cwd, encoding: "utf8", timeout: 5000 },
			);
			expect(winner.status, winner.stderr).toBe(0);
			const committed: MeterEvent[] = JSON.parse(
				readFileSync(join(cwd, "submissions"), "utf8"),
				(key, value) => (key === "timestamp" ? new Date(value) : value),
			);
			await fake.billing.meterEvents.batch({ events: committed });
			await stale.client.record(30, { at: origin + 2000 });
			await stale.ingestion.close();
			expect(errors).toEqual(["CHECKPOINT_CONFLICT"]);
			expect(fake.calls).toHaveLength(1);
			expect(stale.ingestion.stats().pendingEvents).toBe(0);
			const next = open();
			await next.client.record(30, { at: origin + 2000 });
			await next.ingestion.close();
			expect(fake.total("units")).toBe(strategy === "counter" ? 20 : 40);
			expect(errors).toEqual(["CHECKPOINT_CONFLICT"]);
		} finally {
			db.close();
			rmSync(cwd, { recursive: true, force: true });
		}
	},
);
