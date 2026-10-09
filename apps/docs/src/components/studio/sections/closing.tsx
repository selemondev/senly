import { CommandChip } from "@/components/landing/kit";
import { highlightCommand } from "@/components/landing/kit/highlight";

import { SETUP_COMMAND, SetupGuideLink } from "./hero";

export async function StudioClosing() {
	const tokens = await highlightCommand(SETUP_COMMAND);
	return (
		<section
			id="open-studio"
			aria-labelledby="open-studio-title"
			className="py-12 md:py-24"
		>
			<div className="mx-auto flex max-w-5xl flex-col items-center gap-8 rounded-2xl border border-fd-border bg-fd-card px-5 py-16 text-center sm:px-10 sm:py-20">
				<h2
					id="open-studio-title"
					className="font-display text-3xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-4xl lg:text-5xl"
				>
					Run Studio from a Senly app.
				</h2>
				<div className="flex flex-wrap items-center justify-center gap-3">
					<CommandChip command={SETUP_COMMAND} tokens={tokens} />
					<SetupGuideLink />
				</div>
			</div>
		</section>
	);
}
