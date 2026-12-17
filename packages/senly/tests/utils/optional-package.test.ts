import { OptionalPackageMissingError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import {
	importOptionalPackage,
	importPeer,
} from "@/core/utils/optional-package";

const notFound = (specifier: string) =>
	Object.assign(
		new Error(`Cannot find package '${specifier}' imported from /app/index.js`),
		{
			code: "ERR_MODULE_NOT_FOUND",
		},
	);

describe("importOptionalPackage", () => {
	it("returns the loaded module", async () => {
		const loaded = await importOptionalPackage(
			"bullmq",
			"queues",
			async () => ({
				ok: true,
			}),
		);
		expect(loaded).toEqual({ ok: true });
	});

	it("names the package to install when it is missing", async () => {
		const failure = await importOptionalPackage(
			"bullmq",
			"background queues",
			() => Promise.reject(notFound("bullmq")),
		).catch((error: Error) => error);
		expect(failure).toBeInstanceOf(OptionalPackageMissingError);
		if (!(failure instanceof OptionalPackageMissingError)) return;
		expect(failure.message).toContain("bullmq");
		expect(failure.message).toContain("background queues");
		expect(failure.message).toContain("npm install bullmq");
		expect(failure.message).toContain("bun add bullmq");
	});

	it("names the package when the runtime cannot find it", async () => {
		const missing = "@senly/package-that-is-never-installed";
		const failure = await importOptionalPackage(
			missing,
			"a missing feature",
			() => importPeer(missing),
		).catch((error: Error) => error);
		expect(failure).toBeInstanceOf(OptionalPackageMissingError);
		if (!(failure instanceof OptionalPackageMissingError)) return;
		expect(failure.packageName).toBe(missing);
	});

	it("recognises the Bun and CommonJS not-found wordings", async () => {
		for (const message of [
			"Cannot find module 'pg' from '/app/x.js'",
			"Cannot find package 'pg' from '/app/x.js'",
		]) {
			await expect(
				importOptionalPackage("pg", "Postgres", () =>
					Promise.reject(new Error(message)),
				),
			).rejects.toThrow(/npm install pg/);
		}
	});

	it("rethrows a failure that is not a missing package", async () => {
		const failure = new Error("boom");
		await expect(
			importOptionalPackage("bullmq", "queues", () => Promise.reject(failure)),
		).rejects.toBe(failure);
	});

	it("rethrows when a different module is the one that is missing", async () => {
		const failure = notFound("msgpackr");
		await expect(
			importOptionalPackage("bullmq", "queues", () => Promise.reject(failure)),
		).rejects.toBe(failure);
	});
});

describe("importOptionalPackage with a wrapped failure", () => {
	it("recognises a missing package behind a cause", async () => {
		const wrapped = new Error("could not load module", {
			cause: notFound("bullmq"),
		});
		await expect(
			importOptionalPackage("bullmq", "queues", () => Promise.reject(wrapped)),
		).rejects.toThrow(/npm install bullmq/);
	});
});
