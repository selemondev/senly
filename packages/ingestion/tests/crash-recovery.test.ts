import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import type { MeterEvent } from "../src/index";
import { fakeBilling } from "./fake-billing";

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
