import { ArrowLink } from "@/components/studio/window";

import { CliShowcase, type Commands } from "./cli-terminal";
import { TRANSCRIPTS, type TranscriptId } from "./cli-transcripts";
import { CommandChip } from "./kit/client";
import {
	highlightCommand,
	highlightRunCommands,
	terminalColors,
} from "./kit/highlight";
import { Section } from "./kit/section";
import type { ShowcaseItem } from "./kit/showcase";

const VIEWS: readonly (ShowcaseItem & { id: TranscriptId })[] = (
	[
		{
			id: "init",
			label: "init",
			description:
				"Adds billing to an existing application or starts a new one.",
			items: [
				"Starts a new application in an empty folder",
				"Detects your framework, package manager and database",
				"Shows every change first",
				"Installs the packages and creates the billing tables",
			],
		},
		{
			id: "migrate",
			label: "migrate",
			description: "Updates your database to match the billing schema.",
			items: [
				"Shows every change it will make",
				"Previews with --dry-run",
				"Asks before it changes anything",
				"Refuses changes that lose data",
			],
		},
		{
			id: "doctor",
			label: "doctor",
			description: "Checks your setup and says how to fix each problem.",
			items: [
				"Checks the runtime, database, schema and routes",
				"Prints a fix under each warning and failure",
				"Fails your CI run when a check fails",
				"Prints JSON with --json",
			],
		},
		{
			id: "listen",
			label: "listen",
			description:
				"Shows each test payment as it reaches your local application.",
			items: [
				"Sends test payments to your local application",
				"Logs one line per payment event",
				"Shows the amount, reference and latency",
				"Stops on Ctrl+C",
			],
		},
		{
			id: "ai",
			label: "ai",
			description:
				"Hands a billing task to your coding agent, with your Senly setup as context.",
			items: [
				"Works with Claude Code, Codex, Cursor, Gemini CLI or GitHub Copilot",
				"Gives the agent Senly's billing rules",
				"Shows the files the agent changed",
				"Runs the doctor checks afterwards",
			],
		},
	] satisfies (Omit<ShowcaseItem, "ms"> & { id: TranscriptId })[]
).map((view) => ({ ...view, ms: TRANSCRIPTS[view.id].total }));

export async function Cli() {
	const highlight = (id: TranscriptId) =>
		highlightCommand(TRANSCRIPTS[id].command);
	const [colors, chip, init, migrate, doctor, listen, ai] = await Promise.all([
		terminalColors(),
		highlightRunCommands("@senly/cli", "init"),
		highlight("init"),
		highlight("migrate"),
		highlight("doctor"),
		highlight("listen"),
		highlight("ai"),
	]);
	const commands: Commands = { init, migrate, doctor, listen, ai };
	return (
		<Section
			id="cli"
			wide
			label="CLI"
			title="Set up billing in one command"
			lede="Other commands update your database, check your setup and show test payments as they arrive."
			actionSlot={
				<div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
					<CommandChip run={chip} />
					<ArrowLink href="/cli" className="-my-1">
						Explore the CLI
					</ArrowLink>
				</div>
			}
		>
			<CliShowcase views={VIEWS} commands={commands} colors={colors} />
		</Section>
	);
}
