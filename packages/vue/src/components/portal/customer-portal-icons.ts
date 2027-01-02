import type { FunctionalComponent, VNode } from "vue";
import { h } from "vue";

const svg = (children: VNode[]) =>
	h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 16 16",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.25",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
		},
		children,
	);

const rect = (
	x: string,
	y: string,
	width: string,
	height: string,
	rx: string,
) => h("rect", { x, y, width, height, rx });

const path = (d: string) => h("path", { d });

const icon =
	(children: () => VNode[]): FunctionalComponent =>
	() =>
		svg(children());

export const OverviewIcon = icon(() => [
	rect("2", "2", "5", "5", "1.25"),
	rect("9", "2", "5", "5", "1.25"),
	rect("2", "9", "5", "5", "1.25"),
	rect("9", "9", "5", "5", "1.25"),
]);

export const PlansIcon = icon(() => [
	path("M8 1.75 14.25 5 8 8.25 1.75 5 8 1.75Z"),
	path("m1.75 8 6.25 3.25L14.25 8"),
	path("m1.75 11 6.25 3.25L14.25 11"),
]);

export const PhoneIcon = icon(() => [
	rect("4.5", "1.5", "7", "13", "1.5"),
	path("M7 12.25h2"),
]);

export const PaymentIcon = icon(() => [
	rect("1.5", "3", "13", "10", "1.5"),
	path("M1.5 6h13M4 10h2"),
]);

export const PencilIcon = icon(() => [
	path("m10 3 3 3M2 14l3.5-.75 8-8a2.12 2.12 0 0 0-3-3l-8 8L2 14Z"),
]);

export const InvoiceIcon = icon(() => [
	path("M3.5 1.75h9v12.5l-2.25-1.25L8 14.25 5.75 13 3.5 14.25V1.75Z"),
	path("M6 5.25h4M6 8h4"),
]);

export const UsageIcon = icon(() => [
	path("M2 13.5h12"),
	path("M4 11V8M7 11V4.5M10 11V6.5M13 11V3"),
]);

export const MenuIcon = icon(() => [path("M2 4h12M2 8h12M2 12h12")]);

export const BackIcon = icon(() => [path("M13 8H3M7 4 3 8l4 4")]);

export const CloseIcon = icon(() => [path("m4 4 8 8M12 4l-8 8")]);

export const PlusIcon = icon(() => [path("M8 3.5v9M3.5 8h9")]);

export const ChevronIcon = icon(() => [path("m4.5 6.25 3.5 3.5 3.5-3.5")]);

export const ChevronRightIcon = icon(() => [path("m6.25 4.5 3.5 3.5-3.5 3.5")]);

export const CheckIcon = icon(() => [path("m3.5 8.25 3 3 6-6.5")]);

export const MinusIcon = icon(() => [path("M5 8h6")]);

const circle = (cx: string, cy: string, r: string) =>
	h("circle", { cx, cy, r });

export const KeyIcon = icon(() => [
	circle("5.25", "10.75", "2.75"),
	path("m7.25 8.75 6-6M11 5l1.75 1.75M9.5 6.5l1.25 1.25"),
]);

export const AgentIcon = icon(() => [
	rect("2.5", "4.5", "11", "8.5", "2"),
	path("M8 2v2.5M6 8.5v.5M10 8.5v.5"),
]);

export const AccountIcon = icon(() => [
	circle("8", "5.5", "2.75"),
	path("M2.75 14c.6-2.6 2.75-4.25 5.25-4.25S12.65 11.4 13.25 14"),
]);

export const DownloadIcon = icon(() => [
	path("M8 2.5v8M4.75 7.5 8 10.75l3.25-3.25M3 13.5h10"),
]);

export const LinkIcon = icon(() => [
	path("M6.75 9.25a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-.5.5"),
	path("M9.25 6.75a2.5 2.5 0 0 0-3.5 0l-2 2a2.5 2.5 0 0 0 3.5 3.5l.5-.5"),
]);
