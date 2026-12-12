"use client";

import { lazy } from "react";

import type { Commands } from "./cli-terminal";
import type { TranscriptId } from "./cli-transcripts";
import { DeferOnView } from "./defer-on-view";
import type { TerminalColors } from "./kit/highlight";
import { Showcase, type ShowcaseItem } from "./kit/showcase";

const CliTerminal = lazy(() =>
	import("./cli-terminal").then(({ CliTerminal }) => ({
		default: CliTerminal,
	})),
);

export function CliShowcase({
	views,
	commands,
	colors,
}: {
	views: readonly (ShowcaseItem & { id: TranscriptId })[];
	commands: Commands;
	colors: TerminalColors;
}) {
	return (
		<Showcase
			views={views}
			stage={(index, playing, replay) => (
				<DeferOnView minHeightClass="min-h-[22rem]">
					<CliTerminal
						id={views[index]?.id ?? "init"}
						replay={replay}
						playing={playing}
						commands={commands}
						colors={colors}
					/>
				</DeferOnView>
			)}
		/>
	);
}
