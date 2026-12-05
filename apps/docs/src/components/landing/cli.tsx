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
			description: "Add billing to an existing app or start a new one.",
		},
		{
			id: "migrate",
			label: "migrate",
			description: "Update your database to match the billing schema.",
		},
		{
			id: "doctor",
			label: "doctor",
			description: "Check your setup and see how to fix each problem.",
		},
		{
			id: "listen",
			label: "listen",
			description: "Watch test payments arrive at your local app.",
		},
		{
			id: "ai",
			label: "ai",
			description:
				"Give a billing task to your coding agent with your Senly setup as context.",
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
			lede="Update your database, check your setup, and watch test payments arrive."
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
