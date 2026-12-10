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
import {
	SessionTerminal,
	type SessionRun,
} from "@/components/schema/media/session-terminal";

import { captureCli, type CliCaptures, type JsonRun } from "./capture";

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
	migrations: ReactNode;
	checks: ReactNode;
	payments: ReactNode;
	agents: ReactNode;
	scripts: ReactNode;
};

const PREFIX = "npx @senly/cli ";

const sessionRun = async (transcript: Transcript): Promise<SessionRun> => ({
	transcript,
	tokens: await highlightCommand(transcript.command),
});

async function terminal(
	transcripts: readonly Transcript[],
	colors: TerminalColors,
	label: string,
): Promise<ReactNode> {
	const runs = await Promise.all(transcripts.map(sessionRun));
	return (
		<SessionTerminal
			runs={runs}
			colors={colors}
			label={label}
			title="~/projects/acme-billing"
		/>
	);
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
			label="JSON documents printed with --json"
			files={files}
			defaultFile={files[0]?.name}
		/>
	);
}

async function build(): Promise<CliMediaNodes> {
	const [captures, colors] = await Promise.all([
		loadCaptures(),
		terminalColors(),
	]);
	const [preview, dataLoss, nameClash, apply] = captures.migrate;
	if (!preview || !dataLoss || !nameClash || !apply)
		throw new Error(
			"migrate captures should be a preview, two refusals and an apply.",
		);
	const [hero, migrations, checks, payments, agents] = await Promise.all([
		terminal(
			[captures.init],
			colors,
			"The init command setting up an application",
		),
		terminal(
			[preview, dataLoss, nameClash, apply, captures.generate],
			colors,
			"A migration preview, two refusals, the applied migration and a generated SQL file",
		),
		terminal([captures.doctor], colors, "The doctor command checking a setup"),
		terminal(
			[captures.trigger, captures.listen],
			colors,
			"A sandbox payment, then its events arriving",
		),
		terminal(
			[captures.agents, captures.ai],
			colors,
			"Rule files for coding agents, then a coding agent session",
		),
	]);
	return {
		hero,
		setup: (
			<CodeWindow
				label="Files the init command wrote"
				files={captures.initFiles.map((file) => ({
					...file,
					code: file.code.trimEnd(),
				}))}
			/>
		),
		migrations,
		checks,
		payments,
		agents,
		scripts: <ScriptsMedia runs={captures.json} colors={colors} />,
	};
}

let media: Promise<CliMediaNodes> | undefined;

export function buildCliMedia(): Promise<CliMediaNodes> {
	media ??= build();
	return media;
}
