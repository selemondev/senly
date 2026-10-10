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
				"Adds billing to your app, or starts a new one, in a single run.",
			items: [
				"Starts a new app in an empty folder",
				"Asks only what it needs",
				"Shows every change first",
				"Installs everything and sets up your database",
			],
		},
		{
			id: "migrate",
			label: "migrate",
			description: "Keeps your database in step with your billing setup.",
			items: [
				"Lists every change it will make",
				"Previews with --dry-run",
				"Asks before it changes anything",
				"Holds back changes that lose data",
			],
		},
		{
			id: "doctor",
			label: "doctor",
			description: "Checks your setup and says how to fix what's wrong.",
			items: [
				"Runs nine checks in one pass",
				"Prints the fix for each problem",
				"Fails your CI run when a check fails",
				"--json for CI",
			],
		},
		{
			id: "listen",
			label: "listen",
			description:
				"Shows each test payment as it reaches the app on your machine.",
			items: [
				"Lets test payments reach your machine",
				"Logs one line per payment event",
				"Shows reference and latency",
				"Stops on Ctrl+C",
			],
		},
		{
			id: "ai",
			label: "ai",
			description:
				"Hands a billing task to your coding agent, with your setup as context.",
			items: [
				"Runs Claude Code, Codex, Cursor, Gemini or Copilot",
				"Briefs it on how Senly works",
				"Shows what changed",
				"Then checks its work",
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
			lede="Seven more commands keep your database up to date, check your setup and show payments as they arrive."
			actionSlot={
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<CommandChip run={chip} />
					<ArrowLink href="/cli" className="-my-1">
						Explore the CLI
					</ArrowLink>
				</div>
			}
			compose={(header) => (
				<CliShowcase
					header={header}
					views={VIEWS}
					commands={commands}
					colors={colors}
				/>
			)}
		/>
	);
}
