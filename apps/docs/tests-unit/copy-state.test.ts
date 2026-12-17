import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCopyController } from "../src/components/landing/kit/use-copy-state";

describe("createCopyController", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps the copied state for 2 seconds after the latest copy", async () => {
		const controller = createCopyController(async () => {});
		controller.copy("bun add @senly/core");
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1500);
		controller.copy("bun add @senly/core");
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1000);
		expect(controller.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1000);
		expect(controller.getSnapshot().value).toBe("idle");
	});

	it("shows failed when the clipboard refuses, then returns to idle", async () => {
		const controller = createCopyController(() =>
			Promise.reject(new Error("denied")),
		);
		controller.copy("css");
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().value).toBe("failed");

		await vi.advanceTimersByTimeAsync(2000);
		expect(controller.getSnapshot().value).toBe("idle");
	});

	it("ignores a second click while the first write is pending", async () => {
		let release = () => {};
		const write = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const controller = createCopyController(write);
		controller.copy("a");
		controller.copy("a");
		expect(write).toHaveBeenCalledTimes(1);

		release();
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().value).toBe("copied");
	});

	it("drops a write that settles after the controller stops", async () => {
		let release = () => {};
		const controller = createCopyController(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		controller.copy("a");
		controller.stop();
		release();
		await vi.advanceTimersByTimeAsync(2000);
		expect(controller.getSnapshot().status).toBe("stopped");
		expect(controller.getSnapshot().value).toBe("copying");
	});
});
