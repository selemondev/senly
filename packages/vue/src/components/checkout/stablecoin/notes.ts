import type { FunctionalComponent } from "vue";
import { h } from "vue";

type Tone = "success" | "error" | "neutral";

const STATUS_PATHS: Record<Tone, string> = {
	success: "M6.5 10.25l2.5 2.5 4.5-5",
	error: "M7.5 7.5l5 5M12.5 7.5l-5 5",
	neutral: "M10 5.75V10l2.75 1.75",
};

export const Status: FunctionalComponent<{ tone: Tone }> = (props, { slots }) =>
	h(
		"div",
		{ class: "senly-checkout__stablecoin-status", "data-tone": props.tone },
		[
			h("span", { class: "senly-checkout__stablecoin-status-icon" }, [
				h(
					"svg",
					{
						viewBox: "0 0 20 20",
						width: "20",
						height: "20",
						fill: "none",
						stroke: "currentColor",
						"stroke-width": "1.5",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						"aria-hidden": "true",
						focusable: "false",
					},
					[
						h("circle", { cx: "10", cy: "10", r: "8.25" }),
						h("path", { d: STATUS_PATHS[props.tone] }),
					],
				),
			]),
			h(
				"p",
				{ class: "senly-checkout__stablecoin-status-body" },
				slots.default?.(),
			),
		],
	);
Status.props = ["tone"];

export const Note: FunctionalComponent<{
	tone: "error" | "warning" | "info";
}> = (props, { slots }) =>
	h(
		"p",
		{
			class: "senly-checkout__stablecoin-note",
			"data-tone": props.tone,
			role: props.tone === "error" ? "alert" : undefined,
		},
		slots.default?.(),
	);
Note.props = ["tone"];

export const Spinner: FunctionalComponent = () =>
	h("div", { class: "senly-checkout__stablecoin-status" }, [
		h("span", {
			class: "senly-checkout__stablecoin-spinner",
			"aria-hidden": "true",
		}),
	]);
