import type { PropType } from "vue";
import { defineComponent, h } from "vue";

export type ProgressStage = "sent" | "seen" | "final";

const STAGES: readonly ProgressStage[] = ["sent", "seen", "final"];

export default defineComponent({
	name: "ProgressTrack",
	props: {
		stage: {
			type: String as PropType<ProgressStage | null>,
			default: null,
		},
		labels: {
			type: Object as PropType<Record<ProgressStage, string>>,
			required: true,
		},
		name: { type: String, default: undefined },
	},
	setup(props) {
		return () => {
			const done = props.stage === null ? -1 : STAGES.indexOf(props.stage);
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
});
