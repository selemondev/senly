"use client";

import { CliTerminal } from "./cli-terminal";
import { TRANSCRIPTS, type TranscriptId } from "./cli-transcripts";
import { CommandChip } from "./kit/client";
import { Section } from "./kit/section";
import { Showcase, type ShowcaseItem } from "./kit/showcase";

const COMMAND = "npx @senly/cli init";

const VIEWS: readonly (ShowcaseItem & { id: TranscriptId })[] = (
	[
		{
			id: "init",
			label: "init",
			description:
				"Adds billing to your app: a billing file, the route, and the keys in .env.",
			items: [
				"Detects your framework",
				"Shows every change before writing",
				"Generates a webhook secret",
				"Adds the dev tunnel with --tunnel",
			],
		},
		{
			id: "migrate",
			label: "migrate",
			description:
				"Compares your billing schema with the database and applies the difference.",
			items: [
				"Plans every change by table",
				"Preview with --dry-run",
				"Asks before it changes anything",
				"Holds back changes that lose data",
			],
		},
		{
			id: "doctor",
			label: "doctor",
			description: "Checks your setup and says how to fix what's wrong.",
			items: [
				"Eight checks in one run",
				"A fix for every problem",
				"Fails the run when a check fails",
				"--json for CI",
			],
		},
		{
			id: "listen",
			label: "listen",
			description: "Streams your local app's payment events as they happen.",
			items: [
				"Prints your callback URL",
				"One line per payment event",
				"Reference and latency for each",
				"Stop with Ctrl+C",
			],
		},
		{
			id: "ai",
			label: "ai",
			description:
				"Hands a billing task to your coding agent, with your setup as context.",
			items: [
				"Claude Code, Codex, Cursor and more",
				"Sends the Senly rules with the task",
				"Lists what changed",
				"Runs doctor and your type check after",
			],
		},
	] satisfies (Omit<ShowcaseItem, "ms"> & { id: TranscriptId })[]
).map((view) => ({ ...view, ms: TRANSCRIPTS[view.id].total }));

export function Cli() {
	return (
		<Section
			id="cli"
			wide
			label="CLI"
			title="Billing, from your terminal."
			lede="One command adds Senly to your app. The rest migrate your database, check your setup and stream payments while you build."
			actionSlot={<CommandChip command={COMMAND} />}
			compose={(header) => (
				<Showcase
					header={header}
					views={VIEWS}
					// Pinned to the top, not centred, so the window stays still while the rows open and close.
					stageClassName="lg:mt-52 lg:self-start"
					stage={(index, playing) => (
						<CliTerminal id={VIEWS[index]?.id ?? "init"} playing={playing} />
					)}
				/>
			)}
		/>
	);
}
