import { afterEach, describe, expect, it, vi } from "vitest";

import type { StorageAdapter } from "@/core/types/storage";

const bullmqMissing = () =>
	Object.assign(
		new Error("Cannot find package 'bullmq' imported from /app/queue.js"),
		{ code: "ERR_MODULE_NOT_FOUND" },
	);

afterEach(() => {
	vi.doUnmock("bullmq");
	vi.resetModules();
});

describe("init without optional packages", { timeout: 60_000 }, () => {
	it("rejects with the bullmq install message before it opens Redis or creates a queue", async () => {
		vi.resetModules();
		// oxlint-disable-next-line anti-slop/no-module-mocking -- bullmq must look absent, and the package is installed here.
		vi.doMock("bullmq", () => {
			throw bullmqMissing();
		});
		const { init } = await import("@/core/context/init");

		await expect(init({} as never)).rejects.toThrow(/npm install bullmq/);
	});

	it("waits for the storage adapter to preload and rejects with its error", async () => {
		vi.resetModules();
		const { init } = await import("@/core/context/init");
		const failure = new Error("storage packages are missing");
		const storage: StorageAdapter = {
			put: async () => undefined,
			getSignedUrl: async () => "",
			delete: async () => undefined,
			preload: async () => {
				throw failure;
			},
		};

		await expect(init({ storage } as never)).rejects.toBe(failure);
	});
});
