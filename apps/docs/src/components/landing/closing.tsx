import { AgentPrompt } from "./agent-prompt";
import { ClosingField } from "./closing-field";

export function Closing() {
	return (
		<section
			id="get-started"
			data-playback-scope=""
			aria-labelledby="get-started-title"
			className="relative isolate -mx-4 scroll-mt-16 overflow-hidden px-5 sm:px-10"
		>
			<ClosingField />
			<div className="relative mx-auto flex max-w-3xl flex-col items-center gap-10 py-20 text-center sm:py-28 lg:py-32">
				<div className="flex flex-col items-center gap-4">
					<h2
						id="get-started-title"
						className="font-display text-4xl leading-[1.05] font-semibold tracking-[-0.03em] text-balance text-fd-foreground sm:text-5xl lg:text-6xl"
					>
						Own your billing stack
					</h2>
					<p className="max-w-[36rem] text-base leading-relaxed text-balance text-fd-muted-foreground md:text-lg">
						Copy the prompt and paste it into a coding agent.
					</p>
				</div>
				<AgentPrompt />
			</div>
		</section>
	);
}
