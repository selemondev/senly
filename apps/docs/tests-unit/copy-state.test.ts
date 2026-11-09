import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActor, fromPromise } from "xstate";

import { copyMachine } from "../src/components/landing/kit/use-copy-state";

function copier(write: (text: string) => Promise<void>) {
	const actor = createActor(
		copyMachine.provide({
			actors: {
				writeClipboard: fromPromise<void, string>(({ input }) => write(input)),
			},
		}),
	);
	actor.start();
	return actor;
}

describe("copyMachine", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps the copied state for 2 seconds after the latest copy", async () => {
		const actor = copier(async () => {});
		actor.send({ type: "COPY", text: "bun add @senly/core" });
		await vi.advanceTimersByTimeAsync(0);
		expect(actor.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1500);
		actor.send({ type: "COPY", text: "bun add @senly/core" });
		await vi.advanceTimersByTimeAsync(0);
		expect(actor.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1000);
		expect(actor.getSnapshot().value).toBe("copied");

		await vi.advanceTimersByTimeAsync(1000);
		expect(actor.getSnapshot().value).toBe("idle");
	});

	it("shows failed when the clipboard refuses, then returns to idle", async () => {
		const actor = copier(() => Promise.reject(new Error("denied")));
		actor.send({ type: "COPY", text: "css" });
		await vi.advanceTimersByTimeAsync(0);
		expect(actor.getSnapshot().value).toBe("failed");

		await vi.advanceTimersByTimeAsync(2000);
		expect(actor.getSnapshot().value).toBe("idle");
	});

	it("ignores a second click while the first write is pending", async () => {
		let release = () => {};
		const write = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const actor = copier(write);
		actor.send({ type: "COPY", text: "a" });
		actor.send({ type: "COPY", text: "a" });
		expect(write).toHaveBeenCalledTimes(1);

		release();
		await vi.advanceTimersByTimeAsync(0);
		expect(actor.getSnapshot().value).toBe("copied");
	});

	it("drops a write that settles after the actor stops", async () => {
		let release = () => {};
		const actor = copier(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		actor.send({ type: "COPY", text: "a" });
		actor.stop();
		release();
		await vi.advanceTimersByTimeAsync(2000);
		expect(actor.getSnapshot().status).toBe("stopped");
		expect(actor.getSnapshot().value).toBe("copying");
	});
});
