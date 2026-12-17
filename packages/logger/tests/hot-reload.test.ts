import type { WideEvent } from "evlog";
import { describe, expect, it, vi } from "vitest";

// Re-importing after resetModules is how bun --hot re-runs the app: fresh module state, same globalThis.
const freshLogger = async () => {
	vi.resetModules();
	return import("../src/logger.js");
};

describe("runtime logger across a hot reload", () => {
	it("keeps one exit flush that delivers the reloaded module's buffered records", async () => {
		const listenersBefore = process.listenerCount("beforeExit");
		const first = await freshLogger();
		await first.initRuntimeLogger("first", { silent: true });

		const delivered: WideEvent[] = [];
		const second = await freshLogger();
		await second.initRuntimeLogger("second", {
			silent: true,
			drain: (records) => {
				delivered.push(...records.map((record) => record.event));
			},
			pipeline: { batch: { size: 50, intervalMs: 60_000 } },
		});

		expect(process.listenerCount("beforeExit")).toBe(listenersBefore + 1);

		second.createAppLogger().info("buffered at exit");
		process.emit("beforeExit", 0);

		await vi.waitFor(() => expect(delivered).toHaveLength(1));
		expect(delivered[0]?.service).toBe("second");
	});
});
