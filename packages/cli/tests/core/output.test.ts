import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError, EXIT } from "../../src/core/errors";
import { createOutput } from "../../src/core/output";

let stdout: string[];
let stderr: string[];

class ExitCalled extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	stdout = [];
	stderr = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(
			code === undefined || code === null ? undefined : Number(code),
		);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

const error = new CliError({
	code: "CONFIG_NOT_FOUND",
	message: "No billing config found",
	why: "Looked for src/billing.ts.",
	fix: "npx @senly/cli init",
	exit: 2,
});

const exitCodeOf = (fn: () => void): number | undefined => {
	try {
		fn();
	} catch (thrown) {
		if (thrown instanceof ExitCalled) return thrown.code;
		throw thrown;
	}
	throw new Error("expected process.exit");
};

describe("createOutput json", () => {
	it("writes exactly one result line to stdout", () => {
		createOutput({ json: true }).result({ a: 1 });
		expect(stdout.join("")).toBe('{"ok":true,"data":{"a":1}}\n');
		expect(stderr).toEqual([]);
	});

	it("keeps progress lines out of stdout", () => {
		const output = createOutput({ json: true });
		output.step("Checking");
		output.info("info");
		output.success("done");
		output.diff("a.ts", null, "x\n");
		output.table([["a", "b"]]);
		expect(stdout).toEqual([]);
	});

	it("renders the error as json and exits with its code", () => {
		const code = exitCodeOf(() => createOutput({ json: true }).fail(error));
		expect(code).toBe(2);
		expect(JSON.parse(stdout.join(""))).toEqual({
			ok: false,
			error: {
				code: "CONFIG_NOT_FOUND",
				message: "No billing config found",
				why: "Looked for src/billing.ts.",
				fix: "npx @senly/cli init",
			},
		});
	});
});

describe("createOutput human", () => {
	it("renders errors as three lines on stderr", () => {
		const code = exitCodeOf(() =>
			createOutput({ json: false, color: false }).fail(error),
		);
		expect(code).toBe(2);
		expect(stderr.join("")).toBe(
			"✗ No billing config found\n  Looked for src/billing.ts.\n  fix: npx @senly/cli init\n",
		);
	});

	it("prints a string result and ignores structured data", () => {
		const output = createOutput({ json: false, color: false });
		output.result({ a: 1 });
		output.result("npx @senly/cli migrate");
		expect(stdout.join("")).toBe("npx @senly/cli migrate\n");
	});

	it("prints step, info, warn, success and a padded table", () => {
		const output = createOutput({ json: false, color: false });
		output.step("Detecting");
		output.info("Next.js");
		output.warn("No secret");
		output.success("Done");
		output.table([
			["name", "status"],
			["database", "ok"],
		]);
		expect(stdout.join("")).toBe(
			"\n◆ Detecting\n  Next.js\n✓ Done\n  name      status\n  database  ok\n",
		);
		expect(stderr.join("")).toBe("▲ No secret\n");
	});

	it("prints a file diff", () => {
		createOutput({ json: false, color: false }).diff(
			"a.ts",
			"one\n",
			"one\ntwo\n",
		);
		expect(stdout.join("")).toBe("a.ts\n  one\n+ two\n");
	});
});

describe("CliError", () => {
	it("defaults to the failure exit code", () => {
		const plain = new CliError({ code: "X", message: "m", why: "w", fix: "f" });
		expect(plain.exit).toBe(EXIT.failure);
		expect(plain.message).toBe("m");
		expect(EXIT).toEqual({ ok: 0, failure: 1, usage: 2, refused: 3 });
	});
});
