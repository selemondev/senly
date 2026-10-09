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

	it("drops intro, outro, note, error and spinner lines", () => {
		const output = createOutput({ json: true });
		output.intro("Senly");
		output.note("npx @senly/cli migrate", "Next steps");
		output.error("Database unreachable");
		const spin = output.spinner();
		spin.start("Waiting");
		spin.message("Still waiting");
		spin.stop("Done");
		spin.error("Failed");
		output.outro("All set");
		expect(stdout).toEqual([]);
		expect(stderr).toEqual([]);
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

// The text of each clack line without its leading glyph; bare guide lines drop out.
const lines = (chunks: string[]): string[] =>
	chunks
		.join("")
		.split("\n")
		.map((line) => line.replace(/^\S {2}/u, ""))
		.filter((line) => line.length > 1);

describe("createOutput human", () => {
	it("renders errors as three lines on stderr", () => {
		const code = exitCodeOf(() =>
			createOutput({ json: false, color: false }).fail(error),
		);
		expect(code).toBe(2);
		expect(lines(stderr)).toEqual([
			"No billing config found",
			"Looked for src/billing.ts.",
			"fix: npx @senly/cli init",
		]);
		expect(stdout).toEqual([]);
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
		expect(lines(stdout)).toEqual([
			"Detecting",
			"Next.js",
			"Done",
			"name      status",
			"database  ok",
		]);
		expect(lines(stderr)).toEqual(["No secret"]);
		expect(stdout.join("")).not.toContain("\u001b");
	});

	it("prints a file diff", () => {
		createOutput({ json: false, color: false }).diff(
			"a.ts",
			"one\n",
			"one\ntwo\n",
		);
		expect(lines(stdout)).toEqual(["a.ts", "  one", "+ two"]);
	});
});

describe("createOutput human framing", () => {
	it("prints intro, note and outro to stdout without escapes when colour is off", () => {
		const output = createOutput({ json: false, color: false });
		output.intro("Senly agents");
		output.note("npx @senly/cli migrate", "Next steps");
		output.outro("All set");
		const text = stdout.join("");
		expect(text).toContain("Senly agents");
		expect(text).toContain("Next steps");
		expect(text).toContain("npx @senly/cli migrate");
		expect(text).toContain("All set");
		expect(text).not.toContain("\u001b");
		expect(stderr).toEqual([]);
	});

	it("prints a non-exiting error line on stderr", () => {
		createOutput({ json: false, color: false }).error("Database unreachable");
		expect(stderr.join("")).toContain("Database unreachable");
		expect(stdout).toEqual([]);
	});

	it("prints a spinner as plain lines when it can't animate", () => {
		const spin = createOutput({ json: false, color: false }).spinner();
		spin.start("Waiting for claude");
		spin.message("Still waiting");
		spin.stop("claude is ready");
		spin.error("claude exited");
		const text = stdout.join("");
		expect(text).toContain("Waiting for claude");
		expect(text).not.toContain("Still waiting");
		expect(text).toContain("claude is ready");
		expect(text).not.toContain("\u001b");
		expect(stderr.join("")).toContain("claude exited");
	});

	it("clears a spinner without printing a closing line", () => {
		const spin = createOutput({ json: false, color: false }).spinner();
		spin.start("Checking the tunnel");
		spin.clear();
		const printed = stdout.join("") + stderr.join("");
		expect(printed.split("Checking the tunnel").length - 1).toBe(1);
	});

	it("doesn't animate on a terminal that reports 0 columns", () => {
		const props = [
			[process.stdout, "isTTY", true],
			[process.stdin, "isTTY", true],
			[process.stdout, "columns", 0],
		] as const;
		const saved = props.map(([stream, key]) =>
			Object.getOwnPropertyDescriptor(stream, key),
		);
		for (const [stream, key, value] of props)
			Object.defineProperty(stream, key, { configurable: true, value });
		try {
			const spin = createOutput({ json: false, color: true }).spinner();
			spin.start("Checking your setup");
			// An animated spinner hides the cursor and draws its label on a timer; a plain one prints it at once.
			expect(stdout.join("")).toContain("Checking your setup");
			spin.stop("Ran 8 checks");
			expect(stdout.join("")).not.toContain("\u001b[?25l");
		} finally {
			props.forEach(([stream, key], index) => {
				const descriptor = saved[index];
				if (descriptor) Object.defineProperty(stream, key, descriptor);
				else Reflect.deleteProperty(stream, key);
			});
		}
	});
});

describe("createOutput colour detection", () => {
	const streams = [process.stdout, process.stderr];
	let saved: (PropertyDescriptor | undefined)[] = [];

	const setTTY = (stdoutTTY: boolean, stderrTTY: boolean): void => {
		Object.defineProperty(process.stdout, "isTTY", {
			configurable: true,
			value: stdoutTTY,
		});
		Object.defineProperty(process.stderr, "isTTY", {
			configurable: true,
			value: stderrTTY,
		});
	};

	beforeEach(() => {
		saved = streams.map((stream) =>
			Object.getOwnPropertyDescriptor(stream, "isTTY"),
		);
		vi.stubEnv("NO_COLOR", undefined);
		vi.stubEnv("FORCE_COLOR", undefined);
		vi.stubEnv("TERM", "xterm-256color");
	});

	afterEach(() => {
		streams.forEach((stream, index) => {
			const descriptor = saved[index];
			if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
			else Reflect.deleteProperty(stream, "isTTY");
		});
		vi.unstubAllEnvs();
	});

	it("colours stderr when only stderr is a terminal", () => {
		setTTY(false, true);
		const output = createOutput({ json: false });
		output.success("Done");
		output.warn("Careful");
		expect(stdout.join("")).toContain("Done");
		expect(stdout.join("")).not.toContain("\u001b");
		expect(stderr.join("")).toContain("\u001b[33m");
	});

	it("colours stdout when only stdout is a terminal", () => {
		setTTY(true, false);
		const output = createOutput({ json: false });
		output.success("Done");
		output.warn("Careful");
		expect(stdout.join("")).toContain("\u001b[32m");
		expect(stderr.join("")).toContain("Careful");
		expect(stderr.join("")).not.toContain("\u001b");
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
