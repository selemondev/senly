import {
	encodeQr,
	isQrFinderModule,
	type NetworkLogo,
	qrAlignmentCentres,
	qrFinderRegions,
} from "@senly/billing-core";
import type { PropType } from "vue";
import { computed, defineComponent, h } from "vue";

import { LogoMark } from "../NetworkLogos";

const QUIET_ZONE = 4;
const DOT_RADIUS = 0.42;
const MARK_SHARE = 0.22;
const MARK_INSET = 0.9;
const INK = "#131316";
const PAPER = "#ffffff";

function plateSpan(size: number): number {
	const span = Math.round(size * MARK_SHARE);
	return span % 2 === size % 2 ? span : span + 1;
}

function inSquare(x: number, y: number, start: number, span: number): boolean {
	return x >= start && x < start + span && y >= start && y < start + span;
}

function draw(value: string, marked: boolean) {
	const code = encodeQr(value, { ecc: marked ? "H" : "M" });
	const span = marked ? plateSpan(code.size) : 0;
	const start = (code.size - span) / 2;
	const alignments = qrAlignmentCentres(code.size).filter(
		({ x, y }) =>
			span === 0 ||
			x + 2 < start ||
			x - 2 >= start + span ||
			y + 2 < start ||
			y - 2 >= start + span,
	);
	const diameter = DOT_RADIUS * 2;
	let dots = "";
	code.modules.forEach((row, y) => {
		row.forEach((dark, x) => {
			if (!dark || isQrFinderModule(code.size, x, y)) return;
			if (span > 0 && inSquare(x, y, start, span)) return;
			if (
				alignments.some(
					({ x: ax, y: ay }) => Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2,
				)
			)
				return;
			dots += `M${x + 0.5 - DOT_RADIUS} ${y + 0.5}a${DOT_RADIUS} ${DOT_RADIUS} 0 1 0 ${diameter} 0a${DOT_RADIUS} ${DOT_RADIUS} 0 1 0 -${diameter} 0`;
		});
	});
	return {
		modules: code.size,
		dots,
		finders: qrFinderRegions(code.size),
		alignments,
		plate: { start, span },
	};
}

export default defineComponent({
	name: "QrCode",
	props: {
		value: { type: String, required: true },
		mark: {
			// SAFETY: Vue validates the runtime Object type; callers pass a typed NetworkLogo or null.
			type: Object as PropType<NetworkLogo | null>,
			default: null,
		},
		label: { type: String, required: true },
		describedBy: { type: String, default: undefined },
		size: { type: Number, default: undefined },
	},
	setup(props) {
		const drawing = computed(() => draw(props.value, Boolean(props.mark)));
		return () => {
			const { modules, dots, finders, alignments, plate } = drawing.value;
			const extent = modules + QUIET_ZONE * 2;
			return h(
				"svg",
				{
					class: "senly-checkout__qr",
					role: "img",
					"aria-label": props.label,
					"aria-describedby": props.describedBy,
					viewBox: `${-QUIET_ZONE} ${-QUIET_ZONE} ${extent} ${extent}`,
					width: props.size,
					height: props.size,
					"shape-rendering": "geometricPrecision",
				},
				[
					h("rect", {
						x: -QUIET_ZONE,
						y: -QUIET_ZONE,
						width: extent,
						height: extent,
						rx: 2.5,
						fill: PAPER,
					}),
					h("path", { d: dots, fill: INK }),
					...finders.map((finder) =>
						h("g", { key: `${finder.x}-${finder.y}` }, [
							h("rect", {
								x: finder.x + 0.5,
								y: finder.y + 0.5,
								width: finder.size - 1,
								height: finder.size - 1,
								rx: 1.75,
								fill: "none",
								stroke: INK,
								"stroke-width": 1,
							}),
							h("rect", {
								x: finder.x + 2,
								y: finder.y + 2,
								width: finder.size - 4,
								height: finder.size - 4,
								rx: 0.9,
								fill: INK,
							}),
						]),
					),
					...alignments.map(({ x, y }) =>
						h("g", { key: `${x}-${y}` }, [
							h("rect", {
								x: x - 1.5,
								y: y - 1.5,
								width: 4,
								height: 4,
								rx: 1.25,
								fill: "none",
								stroke: INK,
								"stroke-width": 1,
							}),
							h("rect", { x, y, width: 1, height: 1, rx: 0.5, fill: INK }),
						]),
					),
					...(props.mark && plate.span > 0
						? [
								h("rect", {
									x: plate.start,
									y: plate.start,
									width: plate.span,
									height: plate.span,
									rx: 1.5,
									fill: PAPER,
								}),
								h(LogoMark, {
									logo: props.mark,
									x: plate.start + MARK_INSET,
									y: plate.start + MARK_INSET,
									width: plate.span - MARK_INSET * 2,
									height: plate.span - MARK_INSET * 2,
								}),
							]
						: []),
				],
			);
		};
	},
});
