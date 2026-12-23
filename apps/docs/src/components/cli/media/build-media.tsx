import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ReactNode } from "react";

import type { Transcript } from "@/components/landing/cli-transcripts";
import { CodeWindow } from "@/components/landing/kit/code-window";
import { CodeWindowView } from "@/components/landing/kit/code-window-view";
import {
	highlightCode,
	highlightCommand,
	terminalColors,
	type TerminalColors,
} from "@/components/landing/kit/highlight";

import { captureCli, type CliCaptures, type JsonRun } from "./capture";
import { type DemoRun, Workflows } from "./workflows";

const GENERATED_CAPTURES_PATH = join(
	process.cwd(),
	"src/components/cli/media/generated-captures.json",
);

function loadCaptures(): Promise<CliCaptures> {
	if (existsSync(GENERATED_CAPTURES_PATH)) {
		try {
			// SAFETY: generated-captures.json is written by scripts/generate-cli-media.ts with { fingerprint, captures }.
			const parsed = JSON.parse(
				readFileSync(GENERATED_CAPTURES_PATH, "utf8"),
			) as { captures?: CliCaptures };
			if (parsed.captures) return Promise.resolve(parsed.captures);
		} catch {}
	}
	return captureCli();
}

export type CliMediaNodes = {
	hero: ReactNode;
	setup: ReactNode;
	scripts: ReactNode;
};

const PREFIX = "npx @senlys/cli@next ";

// Keep the highlights tied to the captured CLI output, even when line numbers change.
function demo(
	transcript: Transcript,
	detailPrefix: string,
	steps: [string, string, DemoRun["steps"][number]["tone"]][],
): DemoRun {
	const lines = transcript.entries.flatMap((entry) =>
		"text" in entry ? [entry.text.trim().replace(/^[✓✗!]\s*/, "")] : [],
	);
	const capturedLine = (prefix: string) => {
		const text = lines.find((line) => line.startsWith(prefix));
		if (!text)
			throw new Error(
				`Missing CLI output for ${transcript.command}: ${prefix}`,
			);
		return text;
	};
	return {
		command: transcript.command,
		detail: capturedLine(detailPrefix).replace(/\s+/g, " "),
		steps: steps.map(([pending, prefix, tone]) => {
			const text = capturedLine(prefix);
			return {
				text: text.replace(/(\w+_)[a-f0-9-]{28}([a-f0-9]{8})\b/g, "$1…$2"),
				pending,
				tone,
			};
		}),
	};
}

const indented = (run: JsonRun): string =>
	JSON.stringify(JSON.parse(run.stdout), null, 2);

const args = (run: JsonRun): string[] =>
	run.command
		.replace(PREFIX, "")
		.split(" ")
		.filter((word) => word !== "--json");

/** `--yes` as its short form `-y`, so four tabs fit a 390px-wide window. */
const shortFlag = (flag: string): string => (flag === "--yes" ? "-y" : flag);

function tabName(run: JsonRun, runs: readonly JsonRun[]): string {
	const [subcommand = "", ...flags] = args(run);
	const shared =
		runs.filter((other) => args(other)[0] === subcommand).length > 1;
	if (!shared) return subcommand;
	return [subcommand, ...flags.map(shortFlag)].join(" ");
}

const escapeHtml = (text: string): string =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function jsonHtml(run: JsonRun, colors: TerminalColors): Promise<string> {
	const [json, tokens] = await Promise.all([
		highlightCode(indented(run), "json"),
		highlightCommand(run.command),
	]);
	const command = tokens
		.map(
			(token) =>
				`<span style="color:${token.dark}">${escapeHtml(token.content)}</span>`,
		)
		.join("");
	const line = `<span class="line"><span style="color:${colors.dim}">$ </span>${command}</span>\n`;
	if (!json.includes("<code>"))
		throw new Error("Highlighted JSON should open with <code>.");
	return json.replace("<code>", `<code>${line}`);
}

async function ScriptsMedia({
	runs,
	colors,
}: {
	runs: readonly JsonRun[];
	colors: TerminalColors;
}) {
	const files = await Promise.all(
		runs.map(async (run) => ({
			name: tabName(run, runs),
			html: await jsonHtml(run, colors),
		})),
	);
	return (
		<CodeWindowView
			rows={16}
			label="JSON documents printed with --json"
			files={files}
			defaultFile="migrate"
		/>
	);
}

async function build(): Promise<CliMediaNodes> {
	const [captures, colors] = await Promise.all([
		loadCaptures(),
		terminalColors(),
	]);
	const [preview] = captures.migrate;
	if (!preview) throw new Error("Missing migration recording");
	const runs = {
		payments: demo(captures.trigger, "Triggered ", [
			["Creating a test clock", "Created test clock", "ok"],
			["Creating a test customer", "Created customer", "ok"],
			["Creating a test payment", "Created payment", "ok"],
			["Confirming the payment", "Confirming the payment", "ok"],
			["Waiting for payment_intent.succeeded", "The app recorded", "ok"],
		]),
		migrations: demo(preview, "Dry run. Nothing was changed.", [
			["Loading configuration", "Billing file", "ok"],
			["Loading database", "Database", "ok"],
			["Reading the database", "Read the database", "ok"],
			["Comparing schemas", "5 changes", "ok"],
			["Checking effects", "Effects digest", "ok"],
		]),
		checks: demo(captures.doctor, "Fix: set REDIS_URL", [
			["Detecting runtime", "Runtime", "ok"],
			["Loading configuration", "Config", "ok"],
			["Checking the database", "Database", "ok"],
			["Checking Redis", "Redis", "warn"],
		]),
		agents: demo(captures.ai, "Checks fail after", [
			["Contacting Claude Code", "Claude Code is working", "ok"],
			["Editing the plan", "1 file changed", "ok"],
			["Checking types", "Types check", "ok"],
			["Waiting for the result", "Claude Code finished", "ok"],
			["Running diagnostics", "Doctor found problems", "warn"],
		]),
	};
	return {
		hero: <Workflows runs={runs} />,
		setup: (
			<CodeWindow
				label="Files the init command wrote"
				files={captures.initFiles.map((file) => ({
					...file,
					code: file.code.trimEnd(),
				}))}
			/>
		),
		scripts: <ScriptsMedia runs={captures.json} colors={colors} />,
	};
}

let media: Promise<CliMediaNodes> | undefined;

export function buildCliMedia(): Promise<CliMediaNodes> {
	media ??= build();
	return media;
}
