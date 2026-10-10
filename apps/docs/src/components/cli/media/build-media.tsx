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

import { captureCli, EXIT, type JsonRun } from "./capture";

/** Finished media for each section of the CLI page, all printed by the real CLI. */
export type CliMediaNodes = {
	hero: ReactNode;
	setup: ReactNode;
	migrations: ReactNode;
	checks: ReactNode;
	payments: ReactNode;
	agents: ReactNode;
	scripts: ReactNode;
};

/** When the CLI returns each of its exit codes. */
const EXIT_CODES = [
	{ code: EXIT.ok, meaning: "The command finished" },
	{ code: EXIT.failure, meaning: "A check or step failed" },
	{
		code: EXIT.usage,
		meaning: "A missing, unknown or invalid command, flag or argument",
	},
	{
		code: EXIT.refused,
		meaning: "The command refused or was cancelled before changing anything",
	},
] as const;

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
	return <SessionTerminal runs={runs} colors={colors} label={label} />;
}

/** The JSON document a run printed, indented so it reads in the window; the CLI prints it on one line. */
const indented = (run: JsonRun): string =>
	JSON.stringify(JSON.parse(run.stdout), null, 2);

/** The command without `npx @senly/cli` and `--json`, as typed after the CLI's name. */
const args = (run: JsonRun): string[] =>
	run.command
		.replace(PREFIX, "")
		.split(" ")
		.filter((word) => word !== "--json");

/** `--yes` as its short form `-y` (packages/cli/src/core/flags.ts), so four tabs fit a 390px-wide window. */
const shortFlag = (flag: string): string => (flag === "--yes" ? "-y" : flag);

/** The subcommand, plus its flags in short form when another run uses the same subcommand. */
function tabName(run: JsonRun, runs: readonly JsonRun[]): string {
	const [subcommand = "", ...flags] = args(run);
	const shared =
		runs.filter((other) => args(other)[0] === subcommand).length > 1;
	if (!shared) return subcommand;
	return [subcommand, ...flags.map(shortFlag)].join(" ");
}

const escapeHtml = (text: string): string =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The run's JSON, highlighted, under the full command painted like a terminal's prompt line. */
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
		<div className="flex flex-col gap-6">
			<CodeWindowView
				label="JSON documents printed with --json"
				files={files}
				defaultFile={files[0]?.name}
			/>
			<table className="w-full border-collapse text-left text-sm">
				<caption className="sr-only">Exit codes</caption>
				<thead>
					<tr className="border-b border-fd-border text-fd-muted-foreground">
						<th
							scope="col"
							className="w-px py-2 pr-6 font-medium whitespace-nowrap"
						>
							Exit code
						</th>
						<th scope="col" className="py-2 font-medium">
							Meaning
						</th>
					</tr>
				</thead>
				<tbody>
					{EXIT_CODES.map(({ code, meaning }) => (
						<tr key={code} className="border-b border-fd-border last:border-0">
							<td className="py-2 pr-6 font-mono tabular-nums">{code}</td>
							<td className="py-2 text-pretty">{meaning}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

async function build(): Promise<CliMediaNodes> {
	const [captures, colors] = await Promise.all([
		captureCli(),
		terminalColors(),
	]);
	const [preview, dataLoss, nameClash, apply] = captures.migrate;
	if (!preview || !dataLoss || !nameClash || !apply)
		throw new Error(
			"migrate captures should be a preview, two refusals and an apply.",
		);
	const [hero, migrations, checks, payments, agents] = await Promise.all([
		terminal([captures.init], colors, "The init command setting up an app"),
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
			"Rule files for coding agents, then a coding agent run",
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

/** Builds every section's media once per server; the page awaits it while rendering. */
export function buildCliMedia(): Promise<CliMediaNodes> {
	media ??= build();
	return media;
}
