type ProgressStage = "sent" | "seen" | "final";

const STAGES: readonly ProgressStage[] = ["sent", "seen", "final"];

type ProgressTrackProps = {
	stage: ProgressStage | null;
	labels: Record<ProgressStage, string>;
	name: string;
};

export function ProgressTrack({ stage, labels, name }: ProgressTrackProps) {
	const done = stage === null ? -1 : STAGES.indexOf(stage);
	return (
		<ol className="senly-checkout__progress" aria-label={name}>
			{STAGES.map((stop, index) => {
				const state =
					index <= done ? "done" : index === done + 1 ? "current" : "todo";
				return (
					<li
						key={stop}
						className="senly-checkout__progress-stop"
						data-state={state}
						aria-current={state === "current" ? "step" : undefined}
					>
						<span className="senly-checkout__progress-dot" aria-hidden="true" />
						<span className="senly-checkout__progress-label">
							{labels[stop]}
						</span>
					</li>
				);
			})}
		</ol>
	);
}
