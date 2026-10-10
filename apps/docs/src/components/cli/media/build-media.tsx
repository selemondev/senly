import type { ReactNode } from "react";

import type { Transcript } from "@/components/landing/cli-transcripts";
import { CodeWindow } from "@/components/landing/kit/code-window";
import {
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
	{ code: EXIT.usage, meaning: "An unknown command, flag or argument" },
	{
		code: EXIT.refused,
		meaning: "Held back: data loss, a blocked change or no confirmation",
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

function ScriptsMedia({ runs }: { runs: readonly JsonRun[] }) {
	return (
		<div className="flex flex-col gap-6">
			<CodeWindow
				label="JSON documents printed with --json"
				files={runs.map((run) => ({
					name: run.command.replace(PREFIX, ""),
					code: indented(run),
					lang: "json",
				}))}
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
		scripts: <ScriptsMedia runs={captures.json} />,
	};
}

let media: Promise<CliMediaNodes> | undefined;

/** Builds every section's media once per server; the page awaits it while rendering. */
export function buildCliMedia(): Promise<CliMediaNodes> {
	media ??= build();
	return media;
}
