import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const packageRoot = join(import.meta.dirname, "..");

describe("studio bin", () => {
	// bunx guesses the bin from the unscoped name, so `bunx @senly/studio` runs the `studio` bin.
	it("exposes a single `studio` bin", async () => {
		// SAFETY: package.json is this package's own manifest and declares `bin` as an object.
		const manifest = JSON.parse(
			await readFile(join(packageRoot, "package.json"), "utf8"),
		) as { bin: Record<string, string> };

		expect(manifest.bin).toEqual({ studio: "./src/cli.ts" });
	});

	// The package manager execs the bin directly, and a file without a shebang fails with ENOEXEC.
	it("starts the bin with a bun shebang", async () => {
		const source = await readFile(join(packageRoot, "src", "cli.ts"), "utf8");

		expect(source.startsWith("#!/usr/bin/env bun\n")).toBe(true);
	});
});
