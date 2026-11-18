<script lang="ts" module>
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
</script>

<script lang="ts">
	import {
		encodeQr,
		isQrFinderModule,
		type NetworkLogo,
		qrAlignmentCentres,
		qrFinderRegions,
	} from "@senly/billing-core";

	import LogoMark from "./LogoMark.svelte";

	type Props = {
		value: string;
		mark?: NetworkLogo | null;
		label: string;
		describedBy?: string;
		size?: number;
	};

	let { value, mark, label, describedBy, size }: Props = $props();
	const marked = $derived(Boolean(mark));
	const drawing = $derived.by(() => {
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
	});
	const extent = $derived(drawing.modules + QUIET_ZONE * 2);
</script>

<svg
	class="senly-checkout__qr"
	role="img"
	aria-label={label}
	aria-describedby={describedBy}
	viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${extent} ${extent}`}
	width={size}
	height={size}
	shape-rendering="geometricPrecision"
	><rect
		x={-QUIET_ZONE}
		y={-QUIET_ZONE}
		width={extent}
		height={extent}
		rx={2.5}
		fill={PAPER}
	/><path d={drawing.dots} fill={INK} />{#each drawing.finders as finder (`${finder.x}-${finder.y}`)}<g
			><rect
				x={finder.x + 0.5}
				y={finder.y + 0.5}
				width={finder.size - 1}
				height={finder.size - 1}
				rx={1.75}
				fill="none"
				stroke={INK}
				stroke-width={1}
			/><rect
				x={finder.x + 2}
				y={finder.y + 2}
				width={finder.size - 4}
				height={finder.size - 4}
				rx={0.9}
				fill={INK}
			/></g
		>{/each}{#each drawing.alignments as { x, y } (`${x}-${y}`)}<g
			><rect
				x={x - 1.5}
				y={y - 1.5}
				width={4}
				height={4}
				rx={1.25}
				fill="none"
				stroke={INK}
				stroke-width={1}
			/><rect {x} {y} width={1} height={1} rx={0.5} fill={INK} /></g
		>{/each}{#if mark && drawing.plate.span > 0}<rect
			x={drawing.plate.start}
			y={drawing.plate.start}
			width={drawing.plate.span}
			height={drawing.plate.span}
			rx={1.5}
			fill={PAPER}
		/><LogoMark
			logo={mark}
			x={drawing.plate.start + MARK_INSET}
			y={drawing.plate.start + MARK_INSET}
			width={drawing.plate.span - MARK_INSET * 2}
			height={drawing.plate.span - MARK_INSET * 2}
		/>{/if}</svg
>
