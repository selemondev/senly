import type { FunctionalComponent, VNode } from "vue";
import { h } from "vue";

const ICON = {
	viewBox: "0 0 16 16",
	fill: "none",
	stroke: "currentColor",
	"aria-hidden": "true",
	focusable: "false",
};

function icon(
	attrs: Record<string, string>,
	children: () => VNode[],
): FunctionalComponent {
	return () => h("svg", { ...ICON, ...attrs }, children());
}

const ROUND = { "stroke-linecap": "round", "stroke-linejoin": "round" };

export const CheckIcon = icon({ "stroke-width": "1.5", ...ROUND }, () => [
	h("path", { d: "M3.75 8.25l2.75 2.75 5.75-6" }),
]);

export const PaidCheckIcon = icon({ "stroke-width": "1.5", ...ROUND }, () => [
	h("path", { d: "M3.75 8.25l2.75 2.75 5.75-6", pathLength: "1" }),
]);

export const CoinIcon = icon(
	{
		width: "16",
		height: "16",
		"stroke-width": "1.5",
		"stroke-linecap": "round",
	},
	() => [
		h("circle", { cx: "8", cy: "8", r: "6.25" }),
		h("path", {
			d: "M9.75 6.1c-.3-.5-.95-.85-1.75-.85-1 0-1.75.55-1.75 1.3 0 1.7 3.5.9 3.5 2.75 0 .75-.75 1.4-1.75 1.4-.85 0-1.5-.4-1.8-.95M8 4.25v1M8 10.75v1",
		}),
	],
);

export const BackIcon = icon(
	{ width: "16", height: "16", "stroke-width": "1.5", ...ROUND },
	() => [h("path", { d: "M12.75 8H3.5M7.5 4 3.5 8l4 4" })],
);

export const InfoIcon = icon(
	{
		width: "16",
		height: "16",
		"stroke-width": "1.5",
		"stroke-linecap": "round",
	},
	() => [
		h("circle", { cx: "8", cy: "8", r: "6.25" }),
		h("path", { d: "M8 7.25v3.75M8 4.9v.15" }),
	],
);

export const AlertIcon = icon(
	{
		width: "16",
		height: "16",
		"stroke-width": "1.5",
		"stroke-linecap": "round",
	},
	() => [
		h("circle", { cx: "8", cy: "8", r: "6.25" }),
		h("path", { d: "M8 4.75v4M8 10.9v.15" }),
	],
);

export const CloseIcon = icon(
	{
		width: "10",
		height: "10",
		"stroke-width": "1.75",
		"stroke-linecap": "round",
	},
	() => [h("path", { d: "M4.5 4.5l7 7M11.5 4.5l-7 7" })],
);

export const PhoneIcon = icon(
	{ width: "16", height: "16", "stroke-width": "1.5", ...ROUND },
	() => [
		h("rect", {
			x: "4.25",
			y: "1.75",
			width: "7.5",
			height: "12.5",
			rx: "1.75",
		}),
		h("path", { d: "M7.25 11.5h1.5" }),
	],
);

export const TagIcon = icon(
	{ width: "12", height: "12", "stroke-width": "1.5", ...ROUND },
	() => [
		h("path", {
			d: "M2.25 8.4V3.25a1 1 0 0 1 1-1H8.4a1 1 0 0 1 .7.3l4.6 4.6a1 1 0 0 1 0 1.4l-5.15 5.15a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1-.3-.7Z",
		}),
		h("circle", {
			cx: "5.5",
			cy: "5.5",
			r: "0.9",
			fill: "currentColor",
			stroke: "none",
		}),
	],
);

export function progressIcons(block: string): FunctionalComponent {
	return () => [
		h(
			"svg",
			{
				...ICON,
				class: `${block}-ring`,
				"stroke-width": "1",
				"stroke-linecap": "round",
			},
			[h("circle", { class: `${block}-arc`, cx: "8", cy: "8", r: "7" })],
		),
		h(
			"svg",
			{ ...ICON, class: `${block}-tick`, "stroke-width": "1", ...ROUND },
			[h("path", { class: `${block}-check`, d: "M5.25 8.25l1.9 1.9 3.6-3.9" })],
		),
	];
}
