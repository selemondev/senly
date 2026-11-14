import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../../src/core/errors";
import { detectMode, type ModeInput } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";

let stdout: string[];
let stderr: string[];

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
});

afterEach(() => {
	vi.restoreAllMocks();
});

const outputFor = (
	input: Partial<ModeInput> & { out?: boolean; err?: boolean } = {},
) => {
	const { out = false, err = false, ...rest } = input;
	return createOutput(
		detectMode({
			json: false,
			nonInteractive: false,
			color: true,
			debug: false,
			env: { TERM: "xterm-256color" },
			stdin: { isTTY: out && err },
			stdout: { isTTY: out, columns: 80 },
			stderr: { isTTY: err, columns: 80 },
			...rest,
		}),
	);
};

const text = (chunks: string[]): string => chunks.join("");

describe("createOutput json", () => {
	it("writes exactly one document line to stdout when piped", () => {
		outputFor({ json: true }).document({
			clock: { id: "clock_1" },
			outcome: "created",
		});
		expect(text(stdout)).toBe(
			'{"clock":{"id":"clock_1"},"outcome":"created"}\n',
		);
		expect(stderr).toEqual([]);
	});

	it("indents the document by two spaces on a terminal", () => {
		outputFor({ json: true, out: true }).document({ a: 1 });
		expect(text(stdout)).toBe('{\n  "a": 1\n}\n');
	});

	it("keeps progress, receipts, notes and tables off both streams", () => {
		const output = outputFor({ json: true });
		output.progress("Checking");
		output.info("info");
		output.success("done");
		output.receipt("Created", "clock_1");
		output.rows([["Name", "x"]]);
		output.note("body", "title");
		output.command("npx @senly/cli migrate", "Run:");
		output.blank();
		output.diff("a.ts", null, "x\n");
		output.table(["a"], [["b"]]);
		const spin = output.spinner();
		spin.start("Waiting");
		spin.message("Still waiting");
		spin.stop("Done");
		expect(stdout).toEqual([]);
		expect(stderr).toEqual([]);
	});

	it("still reports warnings and errors on stderr", () => {
		const output = outputFor({ json: true });
		output.warn("Careful");
		output.error("Broken");
		expect(text(stderr)).toContain("Careful");
		expect(text(stderr)).toContain("Broken");
		expect(stdout).toEqual([]);
	});

	it("writes an error as one json line on stderr and leaves stdout empty", () => {
		outputFor({ json: true }).fail(
			new CliError({
				reason: "config_not_found",
				message: "Couldn't find a billing file.",
				data: { cwd: "/app" },
			}),
		);
		expect(stdout).toEqual([]);
		expect(text(stderr).trimEnd().split("\n")).toHaveLength(1);
		expect(JSON.parse(text(stderr))).toMatchObject({
			status: "error",
			reason: "config_not_found",
			message: "Couldn't find a billing file.",
			next: [],
			data: { cwd: "/app" },
		});
	});
});

describe("createOutput human", () => {
	it("puts the result on stdout and everything else on stderr", () => {
		const output = outputFor();
		output.print("clock_1");
		output.table(["id", "name"], [["clock_1", "Test clock"]]);
		output.progress("Reading the database…");
		output.success("Ran 8 checks");
		output.warn("No secret");
		output.error("Database unreachable");
		expect(text(stdout)).toBe("clock_1\nid\tname\nclock_1\tTest clock\n");
		expect(text(stderr)).toContain("Reading the database…");
		expect(text(stderr)).toContain("✓ Ran 8 checks");
		expect(text(stderr)).toContain("! No secret");
		expect(text(stderr)).toContain("✗ Database unreachable");
	});

	it("pads table columns on a terminal and uses tabs when piped, keeping the header", () => {
		outputFor({ out: true }).table(["name", "status"], [["database", "ok"]]);
		expect(text(stdout)).toBe("name      status\ndatabase  ok\n");
		stdout.length = 0;
		outputFor().table(["name", "status"], [["database", "ok"]]);
		expect(text(stdout)).toBe("name\tstatus\ndatabase\tok\n");
	});

	it("prints label and value rows with the label in 16 columns", () => {
		const output = outputFor();
		output.rows([["Billing file", "src/billing.ts"]], "ok");
		output.rows([["Runtime", "node"]]);
		output.receipt("Deleted", "acme-renewals");
		expect(text(stderr)).toBe(
			[
				"✓ Billing file    src/billing.ts",
				"  Runtime         node",
				"✓ Deleted         acme-renewals",
				"",
			].join("\n"),
		);
	});

	it("prints a command on its own line indented four spaces with no $", () => {
		outputFor().command("npx @senly/cli migrate", "Apply the changes:");
		expect(text(stderr)).toBe(
			"Apply the changes:\n    npx @senly/cli migrate\n",
		);
	});

	it("prints a file diff on stderr", () => {
		outputFor().diff("a.ts", "one\n", "one\ntwo\n");
		expect(stdout).toEqual([]);
		const printed = text(stderr);
		expect(printed).toContain("a.ts");
		expect(printed).toContain("+ two");
	});

	it("prints the debug line only with --debug", () => {
		outputFor().debug("hidden");
		expect(stderr).toEqual([]);
		outputFor({ debug: true }).debug("shown whsec_abc123");
		expect(text(stderr)).toContain("shown whsec_…");
	});

	it("uses plain glyphs when TERM is dumb", () => {
		const output = outputFor({ env: { TERM: "dumb" } });
		output.success("Done");
		output.error("Failed");
		expect(text(stderr)).toBe("+ Done\nx Failed\n");
	});
});

describe("createOutput spinner", () => {
	it("prints one plain line per phase without a terminal", () => {
		const spin = outputFor().spinner();
		spin.start("Waiting for claude");
		spin.message("Still waiting");
		spin.stop("claude is ready");
		spin.error("claude exited");
		const printed = text(stderr);
		expect(printed).toContain("Waiting for claude\n");
		expect(printed).toContain("Still waiting\n");
		expect(printed).toContain("✓ claude is ready");
		expect(printed).toContain("✗ claude exited");
		expect(printed).not.toContain("\u001b");
		expect(stdout).toEqual([]);
	});

	it("animates on stderr only when stderr is a color terminal outside CI", () => {
		const spin = outputFor({ out: true, err: true }).spinner();
		spin.start("Checking the setup");
		expect(text(stderr)).toContain("\u001b[?25l");
		spin.stop("Ran 8 checks");
		expect(text(stderr)).toContain("\u001b[?25h");
		expect(stdout).toEqual([]);
	});

	it("does not animate in CI", () => {
		const spin = outputFor({
			out: true,
			err: true,
			env: { TERM: "xterm", CI: "1" },
		}).spinner();
		spin.start("Checking the setup");
		spin.stop("Ran 8 checks");
		expect(text(stderr)).not.toContain("\u001b[?25l");
		expect(text(stderr)).toContain("Checking the setup");
	});

	it("clears a spinner without printing a closing line", () => {
		const spin = outputFor().spinner();
		spin.start("Checking the tunnel");
		spin.clear();
		expect(text(stderr).split("Checking the tunnel").length - 1).toBe(1);
	});
});

describe("createOutput color", () => {
	it("colors stderr only when stderr is a terminal", () => {
		const output = outputFor({ err: true });
		output.warn("Careful");
		output.print("plain");
		expect(text(stderr)).toContain("\u001b[33m");
		expect(text(stdout)).not.toContain("\u001b");
	});

	it("honors --no-color, NO_COLOR and FORCE_COLOR", () => {
		outputFor({ err: true, color: false }).warn("a");
		outputFor({ err: true, env: { TERM: "xterm", NO_COLOR: "1" } }).warn("b");
		expect(text(stderr)).not.toContain("\u001b");
		stderr.length = 0;
		outputFor({ env: { TERM: "xterm", FORCE_COLOR: "1" } }).warn("c");
		expect(text(stderr)).toContain("\u001b[33m");
	});

	it("strips escape sequences from text written while color is off", () => {
		outputFor().progress("\u001b[31mred\u001b[39m");
		expect(text(stderr)).toBe("red\n");
	});
});
