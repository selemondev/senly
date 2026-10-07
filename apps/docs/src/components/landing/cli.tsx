import { CliShowcase, type Commands } from "./cli-terminal";
import { TRANSCRIPTS, type TranscriptId } from "./cli-transcripts";
import { CommandChip } from "./kit/client";
import { highlightCommand, terminalColors } from "./kit/highlight";
import { Section } from "./kit/section";
import type { ShowcaseItem } from "./kit/showcase";

const COMMAND = "npx @senly/cli init";

const VIEWS: readonly (ShowcaseItem & { id: TranscriptId })[] = (
	[
		{
			id: "init",
			label: "init",
			description:
				"Starts a new app or adds billing to yours: the billing file, the route and the keys in .env.",
			items: [
				"Scaffolds a new app in an empty folder",
				"Asks only what it can't detect",
				"Shows every change before writing",
				"Installs packages and runs the migration",
			],
		},
		{
			id: "migrate",
			label: "migrate",
			description:
				"Compares your billing schema with the database and applies the difference.",
			items: [
				"Plans every change by table",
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
				"Exits 1 when a check fails",
				"--json for CI",
			],
		},
		{
			id: "listen",
			label: "listen",
			description: "Streams your local app's payment events as they happen.",
			items: [
				"Prints your callback URL",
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
				"Sends the Senly rules with the task",
				"Shows the git diff",
				"Then runs doctor and your type check",
			],
		},
	] satisfies (Omit<ShowcaseItem, "ms"> & { id: TranscriptId })[]
).map((view) => ({ ...view, ms: TRANSCRIPTS[view.id].total }));

export async function Cli() {
	const highlight = (id: TranscriptId) =>
		highlightCommand(TRANSCRIPTS[id].command);
	const [colors, init, migrate, doctor, listen, ai] = await Promise.all([
		terminalColors(),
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
			lede="Seven more commands migrate your database, check your setup and stream payments while you build."
			actionSlot={<CommandChip command={COMMAND} />}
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
