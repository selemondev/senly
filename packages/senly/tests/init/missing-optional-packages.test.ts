import type { OptionalPackageMissingError } from "@senly/errors";
import { afterEach, describe, expect, it, setDefaultTimeout, vi } from "vitest";

import type { StorageAdapter } from "@/core/types/storage";

const bullmqMissing = () =>
	Object.assign(
		new Error("Cannot find package 'bullmq' imported from /app/queue.js"),
		{ code: "ERR_MODULE_NOT_FOUND" },
	);

const NO_ENVIRONMENT = Object.freeze(Object.create(null));

afterEach(() => {
	vi.doUnmock("bullmq");
	vi.resetModules();
});

describe("init without optional packages", () => {
	setDefaultTimeout(60_000);
	it("rejects with OptionalPackageMissingError naming all four install commands", async () => {
		vi.resetModules();
		// oxlint-disable-next-line anti-slop/no-module-mocking -- bullmq must look absent, and the package is installed here.
		vi.doMock("bullmq", () => {
			throw bullmqMissing();
		});
		const { init } = await import("@/core/context/init");
		const errors = await import("@senly/errors");

		const failure = await init({} as never, NO_ENVIRONMENT).catch(
			(error: unknown) => error,
		);

		expect(failure).toBeInstanceOf(errors.OptionalPackageMissingError);
		const error = failure as OptionalPackageMissingError;
		expect(error.packageName).toBe("bullmq");
		expect(error.installCommands).toEqual({
			npm: "npm install bullmq",
			pnpm: "pnpm add bullmq",
			yarn: "yarn add bullmq",
			bun: "bun add bullmq",
		});
		for (const line of Object.values(error.installCommands)) {
			expect(error.message).toContain(line);
		}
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

		await expect(init({ storage } as never, NO_ENVIRONMENT)).rejects.toBe(
			failure,
		);
	});
});
