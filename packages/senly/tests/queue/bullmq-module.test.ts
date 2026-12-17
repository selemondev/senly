import { beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
	vi.resetModules();
});

describe("bullmq loading", () => {
	it("refuses to hand out bullmq before it was loaded", async () => {
		const { bullmq } = await import("@/core/queue/bullmq");
		expect(() => bullmq()).toThrow(/bullmq/);
	});

	it("hands out the loaded module after loadBullmq", async () => {
		const { bullmq, loadBullmq } = await import("@/core/queue/bullmq");
		const loaded = await loadBullmq();
		expect(loaded.Queue).toBeInstanceOf(Function);
		expect(bullmq()).toBe(loaded);
	});
});
