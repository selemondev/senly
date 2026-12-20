import { setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { OptionalPackageMissingError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { init } from "@/core/context/init";
import { withBullmqImporter } from "@/core/queue/bullmq";
import type { StorageAdapter } from "@/core/types/storage";

const NO_ENVIRONMENT = Object.freeze(Object.create(null));

describe("init without optional packages", () => {
	setDefaultTimeout(60_000);
	it("rejects with OptionalPackageMissingError naming all four install commands", async () => {
		const isolatedDir = mkdtempSync(join(tmpdir(), "senly-no-bullmq-"));
		const loaderPath = join(isolatedDir, "load-bullmq.mjs");
		writeFileSync(
			loaderPath,
			'export const load = () => import("bullmq");\n',
			"utf8",
		);
		try {
			// SAFETY: the generated module exports only `load`, which calls `import("bullmq")`.
			const isolated = (await import(pathToFileURL(loaderPath).href)) as {
				load: () => Promise<never>;
			};
			let caught: Error | null = null;
			try {
				await withBullmqImporter(isolated.load, () =>
					// SAFETY: init fails in loadBullmq before reading options.
					init({} as never, NO_ENVIRONMENT),
				);
			} catch (error) {
				if (error instanceof Error) caught = error;
			}

			expect(caught).toBeInstanceOf(OptionalPackageMissingError);
			if (!(caught instanceof OptionalPackageMissingError)) {
				throw new Error("Expected OptionalPackageMissingError");
			}
			expect(caught.packageName).toBe("bullmq");
			expect(caught.installCommands).toEqual({
				npm: "npm install bullmq",
				pnpm: "pnpm add bullmq",
				yarn: "yarn add bullmq",
				bun: "bun add bullmq",
			});
			for (const line of Object.values(caught.installCommands)) {
				expect(caught.message).toContain(line);
			}
		} finally {
			rmSync(isolatedDir, { recursive: true, force: true });
		}
	});

	it("waits for the storage adapter to preload and rejects with its error", async () => {
		const failure = new Error("storage packages are missing");
		const storage: StorageAdapter = {
			put: async () => undefined,
			getSignedUrl: async () => "",
			delete: async () => undefined,
			preload: async () => {
				throw failure;
			},
		};

		// SAFETY: init rejects in storage.preload before reading other options.
		await expect(init({ storage } as never, NO_ENVIRONMENT)).rejects.toBe(
			failure,
		);
	});
});
