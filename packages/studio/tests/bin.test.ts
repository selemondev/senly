import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const packageRoot = join(import.meta.dirname, "..");

describe("studio bin", () => {
	// Runners guess the bin from the unscoped name, so `npx @senly/studio` and `bunx @senly/studio` run the `studio` bin.
	it("exposes a single `studio` bin built to JavaScript and shipped with the UI bundles", async () => {
		// SAFETY: package.json is this package's own manifest and declares `bin` as an object and `files` as a list.
		const manifest = JSON.parse(
			await readFile(join(packageRoot, "package.json"), "utf8"),
		) as { bin: Record<string, string>; files: string[] };

		expect(manifest.bin).toEqual({ studio: "./dist/cli.js" });
		expect(manifest.files).toEqual(
			expect.arrayContaining(["dist", "ui/dist", "reference/dist"]),
		);
	});

	// The package manager execs the bin directly, and npx and pnpm dlx run it where Bun may not be installed.
	it("starts the bin with a node shebang", async () => {
		const source = await readFile(join(packageRoot, "src", "cli.ts"), "utf8");

		expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
	});
});
