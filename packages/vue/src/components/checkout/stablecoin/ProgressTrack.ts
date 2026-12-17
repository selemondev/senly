import { defineComponent, h } from "vue";

export type ProgressStage = "sent" | "seen" | "final";

interface ProgressTrackProps {
	stage?: ProgressStage | null;
	labels: Record<ProgressStage, string>;
	name?: string;
}

const STAGES: readonly ProgressStage[] = ["sent", "seen", "final"];

export default defineComponent(
	(props: ProgressTrackProps) => {
		return () => {
			const stage = props.stage ?? null;
			const done = stage === null ? -1 : STAGES.indexOf(stage);
			return h(
				"ol",
				{ class: "senly-checkout__progress", "aria-label": props.name },
				STAGES.map((stop, index) => {
					const state =
						index <= done ? "done" : index === done + 1 ? "current" : "todo";
					return h(
						"li",
						{
							key: stop,
							class: "senly-checkout__progress-stop",
							"data-state": state,
							"aria-current": state === "current" ? "step" : undefined,
						},
						[
							h("span", {
								class: "senly-checkout__progress-dot",
								"aria-hidden": "true",
							}),
							h(
								"span",
								{ class: "senly-checkout__progress-label" },
								props.labels[stop],
							),
						],
					);
				}),
			);
		};
	},
	{
		name: "ProgressTrack",
		props: ["stage", "labels", "name"],
	},
);
