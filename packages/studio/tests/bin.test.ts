import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const packageRoot = join(import.meta.dirname, "..");

describe("studio bin", () => {
	it("exposes a single `studio` bin built to JavaScript and shipped with the UI bundles", async () => {
		const manifest = JSON.parse(
			await readFile(join(packageRoot, "package.json"), "utf8"),
		) as { bin: Record<string, string>; files: string[] };

		expect(manifest.bin).toEqual({ studio: "./dist/cli.js" });
		expect(manifest.files).toEqual(
			expect.arrayContaining(["dist", "ui/dist", "reference/dist"]),
		);
	});

	it("starts the bin with a node shebang", async () => {
		const source = await readFile(join(packageRoot, "src", "cli.ts"), "utf8");

		expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
	});
});
