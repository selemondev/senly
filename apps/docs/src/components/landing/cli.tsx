import { ArrowLink } from "@/components/studio/window";

import { CliShowcase } from "./cli-showcase";
import type { Commands } from "./cli-terminal";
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
		},
		{
			id: "migrate",
			label: "migrate",
			description: "Updates your database to match the billing schema.",
		},
		{
			id: "doctor",
			label: "doctor",
			description: "Checks your setup and says how to fix each problem.",
		},
		{
			id: "listen",
			label: "listen",
			description:
				"Shows each test payment as it reaches your local application.",
		},
		{
			id: "ai",
			label: "ai",
			description:
				"Hands a billing task to your coding agent, with your Senly setup as context.",
		},
	] satisfies (Omit<ShowcaseItem, "ms"> & { id: TranscriptId })[]
).map((view) => ({ ...view, ms: TRANSCRIPTS[view.id].total }));

export async function Cli() {
	const highlight = (id: TranscriptId) =>
		highlightCommand(TRANSCRIPTS[id].command);
	const [colors, chip, init, migrate, doctor, listen, ai] = await Promise.all([
		terminalColors(),
		highlightRunCommands("@senlys/cli@next", "init"),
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
			lede="Scaffold routes and tables with init, apply schema migrations, check your config with doctor, and watch test payments locally."
			actionSlot={
				<div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
					<CommandChip run={chip} />
					<ArrowLink href="/docs/cli" className="-my-1">
						Explore the CLI
					</ArrowLink>
				</div>
			}
		>
			<CliShowcase views={VIEWS} commands={commands} colors={colors} />
		</Section>
	);
}
