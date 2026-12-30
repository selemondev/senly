import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import pkg from "../../package.json" with { type: "json" };
import { senlySkill } from "../../src/commands/agents/block";
import { renderCompletion } from "../../src/core/completion";
import { splitCommand } from "../../src/core/errors";
import { applySkillCommands, renderSkillCommands } from "../../src/core/skill";
import {
	type CommandDoc,
	describeAll,
	type HelpDocument,
	searchCommands,
} from "../../src/framework/describe";
import { parseCommand, resolveCommand } from "../../src/framework/parse";
import { main } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import { runMain } from "../support/cli";

useNpxRunner();

const json = async <T = CommandDoc>(...argv: string[]): Promise<T> => {
	const result = await runMain([...argv, "--json"]);
	expect(result.code).toBe(0);
	return JSON.parse(result.stdout);
};

describe("--help --json", () => {
	it("prints the path, summary, arguments, options and result schema of a command", async () => {
		const doc = await json("clocks", "pay", "--help");

		expect(doc).toMatchObject({
			path: ["clocks", "pay"],
			summary: "Simulate an inbound payment transfer on a test clock",
			usage: "clocks pay <clock> [options]",
			arguments: [{ name: "clock", required: true, variadic: false }],
			result: { type: "object" },
		});
		const names = doc.options.map((o) => o.name);
		expect(names).toEqual([
			"amount",
			"asset",
			"attempt",
			"network",
			"payer",
			"reference",
			"runtime",
			"url",
		]);
		expect(doc.options).toContainEqual({
			name: "amount",
			short: null,
			type: "string",
			hint: "<AMOUNT>",
			default: null,
			negatable: false,
			negated: false,
			required: true,
			summary: expect.any(String),
		});
	});

	it("lists the subcommands of a group", async () => {
		const doc = await json("clocks", "--help");

		expect(doc.path).toEqual(["clocks"]);
		expect(doc.commands).toContainEqual({
			name: "list",
			summary: "List test clocks",
			aliases: ["ls"],
		});
		expect(doc.result).toBeNull();
	});

	it("prints the same document for help <command> --json", async () => {
		expect(await json("help", "clocks", "pay")).toEqual(
			await json("clocks", "pay", "--help"),
		);
	});

	it("prints nothing but the document on stdout and exits 0", async () => {
		const result = await runMain(["migrate", "--help", "--json"]);

		expect(result.code).toBe(0);
		expect(result.stderr).toBe("");
		expect(JSON.parse(result.stdout).path).toEqual(["migrate"]);
	});
});

describe("help --all --json", () => {
	it("matches the committed snapshot", async () => {
		const result = await runMain(["help", "--all", "--json"]);

		expect(result.code).toBe(0);
		const snapshot = JSON.stringify(JSON.parse(result.stdout), null, 2).replace(
			`(default ${pkg.version})`,
			"(default <CLI_VERSION>)",
		);
		await expect(`${snapshot}\n`).toMatchFileSnapshot(
			"../snapshots/help-all.snapshot",
		);
	});

	it("lists every command with its global options once", async () => {
		const doc = await json<HelpDocument>("help", "--all");

		const paths = doc.commands.map((c) => c.path.join(" "));
		expect(paths).toEqual(
			expect.arrayContaining([
				"init",
				"migrate",
				"clocks pay",
				"clocks outcomes add",
				"agents run",
				"completion",
				"help",
			]),
		);
		expect(doc.globalOptions.map((o) => o.name)).toContain("json");
	});

	it("prints a plain list without --json", async () => {
		const result = await runMain(["help", "--all"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(
			/^clocks pay\s+Simulate an inbound payment transfer/m,
		);
	});
});

describe("help search", () => {
	it("prints the commands that match, best match first, offline", async () => {
		const doc = await json<{
			query: string;
			results: { command: string; score: number }[];
		}>("help", "search", "test", "clock");
		const { results } = doc;

		expect(doc.query).toBe("test clock");
		expect(results.length).toBeGreaterThan(0);
		expect(results.length).toBeLessThanOrEqual(10);
		expect(results[0]?.command.startsWith("clocks")).toBe(true);
		expect(results.map((hit) => hit.score)).toEqual(
			results.map((hit) => hit.score).toSorted((a, b) => b - a),
		);
	});

	it("prints at most 10 commands", async () => {
		const document = await describeAll(main);

		expect(searchCommands(document, "a the to").length).toBeLessThanOrEqual(10);
		expect(searchCommands(document, "test").length).toBeLessThanOrEqual(10);
		expect(document.commands.length).toBeGreaterThan(10);
		expect(searchCommands(document, "clock", 3)).toHaveLength(3);
	});

	it("finds a command by an option name", async () => {
		const result = await runMain(["help", "search", "dry-run"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(/^migrate\s/m);
	});

	it("says when nothing matches", async () => {
		const result = await runMain(["help", "search", "zzzzqx"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("No commands match zzzzqx.\n");
	});

	it("fails without words to search for", async () => {
		const result = await runMain(["help", "search"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Missing words to search for");
	});
});

describe("every help example", () => {
	it("parses against its command", async () => {
		const document = await describeAll(main);
		const examples = document.commands.flatMap((doc) =>
			doc.examples.map((example) => ({ command: doc.path.join(" "), example })),
		);

		expect(examples.length).toBeGreaterThan(40);
		for (const { command, example } of examples) {
			const argv = splitCommand(example).slice(2);
			const resolved = await resolveCommand(main, argv);
			expect(resolved.unknown, `${command}: ${example}`).toBeUndefined();
			expect(
				() => parseCommand(resolved.cmd, resolved.path, resolved.rest),
				`${command}: ${example}`,
			).not.toThrow();
		}
	});
});

describe("completion", () => {
	const script = async (shell: string): Promise<string> => {
		const result = await runMain(["completion", shell]);
		expect(result.code).toBe(0);
		return result.stdout;
	};

	const complete = async (words: string[]): Promise<string[]> => {
		const file = await script("bash");
		const output = execFileSync(
			"bash",
			[
				"-c",
				`source /dev/stdin <<'SCRIPT'\n${file}\nSCRIPT\nCOMP_WORDS=(${words.map((w) => `'${w}'`).join(" ")}); COMP_CWORD=${words.length - 1}; _senly_complete; printf '%s\\n' "\${COMPREPLY[@]}"`,
			],
			{ encoding: "utf8" },
		);
		return output.split("\n").filter(Boolean);
	};

	it("completes top-level commands in bash", async () => {
		expect(await complete(["senly", "cl"])).toEqual([
			"cloudflare",
			"clocks",
			"clock",
		]);
		expect(await complete(["senly", "co"])).toEqual(["completion"]);
	});

	it("completes nested commands and their aliases in bash", async () => {
		expect(await complete(["senly", "clocks", "p"])).toEqual(["pay"]);
		expect(await complete(["senly", "clock", "outcomes", ""])).toEqual(["add"]);
		expect(await complete(["senly", "clocks", "l"])).toEqual(["list", "ls"]);
	});

	it("completes options of the command in bash, skipping option values", async () => {
		expect(await complete(["senly", "migrate", "--dr"])).toEqual(["--dry-run"]);
		expect(await complete(["senly", "--cwd", "x", "clocks", ""])).toContain(
			"advance",
		);
		expect(await complete(["senly", "generate", "--out"])).toEqual([
			"--output",
		]);
	});

	it("prints a zsh script that registers the senly command", async () => {
		const text = await script("zsh");

		expect(text.startsWith("#compdef senly\n")).toBe(true);
		expect(text).toContain("compdef _senly senly");
		expect(text).toContain(
			"'/clocks' 'create list ls inspect advance outcomes pay delete rm'",
		);
	});

	it("prints a fish script with a description for each command and option", async () => {
		const text = await script("fish");

		expect(text).toContain(
			"complete -c senly -n '__fish_use_subcommand' -a clocks -d 'Move test clock time forward and simulate payment outcomes'",
		);
		expect(text).toContain(
			"-l dry-run -d 'Show the changes without making them'",
		);
		expect(text).toContain("-l cwd -r -d 'Working folder'");
	});

	it("fails for a shell it has no script for", async () => {
		const result = await runMain(["completion", "powershell"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Can't complete for powershell.");
	});

	it("renders the same script from the same help document", async () => {
		const document = await describeAll(main);

		expect(renderCompletion("bash", document)).toBe(await script("bash"));
	});
});

describe("the agent skill", () => {
	it("lists the commands that help --all --json prints", async () => {
		const skill = await senlySkill("npm");

		expect(
			applySkillCommands(skill, renderSkillCommands(await describeAll(main))),
		).toBe(skill);
	});
});
