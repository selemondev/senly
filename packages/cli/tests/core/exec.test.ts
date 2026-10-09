import { fstatSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { run, runStdio } from "../../src/core/exec";

const identity = (stats: { dev: number; ino: number }): string =>
	`${stats.dev}:${stats.ino}`;

const parentStdin = (): string | null => {
	try {
		return identity(fstatSync(0));
	} catch {
		return null;
	}
};

// With the parent's stdin at /dev/null, "ignore" would hand the child the same file and prove nothing.
const stdinIsDistinct =
	process.platform !== "win32" &&
	parentStdin() !== null &&
	parentStdin() !== identity(statSync("/dev/null"));

describe("runStdio", () => {
	it("hands an inherited child the terminal's stdin as well as its output", () => {
		expect(runStdio({ inherit: true })).toEqual([
			"inherit",
			"inherit",
			"inherit",
		]);
	});

	it("pipes stdin whenever there is input, inherited or not", () => {
		expect(runStdio({ inherit: true, input: "x" })).toEqual([
			"pipe",
			"inherit",
			"inherit",
		]);
		expect(runStdio({ input: "x" })).toEqual(["pipe", "pipe", "pipe"]);
	});

	it("captures output and closes stdin by default", () => {
		expect(runStdio({})).toEqual(["ignore", "pipe", "pipe"]);
	});
});

describe("run inherit", () => {
	it.runIf(stdinIsDistinct)("gives the child the parent's stdin", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-exec-"));
		try {
			const out = join(dir, "stdin.txt");
			const result = await run(
				process.execPath,
				[
					"-e",
					"const fs = require('node:fs'); const s = fs.fstatSync(0); fs.writeFileSync(process.argv[1], `${s.dev}:${s.ino}`)",
					out,
				],
				{ cwd: process.cwd(), inherit: true, shell: false },
			);
			expect(result.code).toBe(0);
			expect(await readFile(out, "utf8")).toBe(parentStdin());
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("run", () => {
	it("writes input to the child's stdin", async () => {
		const result = await run(
			process.execPath,
			["-e", "process.stdin.pipe(process.stdout)"],
			{
				cwd: process.cwd(),
				input: "line one\nline | two & `three`\n",
				shell: false,
			},
		);
		expect(result).toEqual({
			code: 0,
			stdout: "line one\nline | two & `three`\n",
			stderr: "",
		});
	});

	it("passes an argument with newlines and shell characters intact without a shell", async () => {
		const arg = 'a\nb | c & `d` "e"';
		const result = await run(
			process.execPath,
			["-e", "process.stdout.write(process.argv[1])", arg],
			{ cwd: process.cwd(), shell: false },
		);
		expect(result.stdout).toBe(arg);
	});
});
