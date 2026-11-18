type ProgressStage = "sent" | "seen" | "final";

const STAGES: readonly ProgressStage[] = ["sent", "seen", "final"];

type ProgressTrackProps = {
	stage: ProgressStage;
	labels: Record<ProgressStage, string>;
};

export function ProgressTrack({ stage, labels }: ProgressTrackProps) {
	const done = STAGES.indexOf(stage);
	return (
		<ol className="senly-checkout__progress">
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
