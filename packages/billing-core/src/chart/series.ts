import type { UsageChartSeries } from "./types";

export const USAGE_CHART_COLORS = [
	"var(--senly-color-brand, #ff5800)",
	"var(--senly-color-muted-foreground, #5f5f6f)",
	"var(--senly-color-border-strong, #82828a)",
] as const;

export interface ResolvedChartSeries {
	key: string;
	label: string;
	safeKey: string;
	color: string;
	/** `var(--color-<safeKey>)`, resolved by the chart container's custom properties. */
	colorVar: string;
	index: number;
}

// Series keys become CSS custom property names and SVG ids, so strip anything
// that is not safe in both.
export function safeKey(key: string): string {
	return key.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function seriesColor(series: UsageChartSeries, index: number): string {
	return (
		series.color ??
		USAGE_CHART_COLORS[Math.min(index, USAGE_CHART_COLORS.length - 1)] ??
		USAGE_CHART_COLORS[0]
	);
}

export function resolveSeries(
	series: readonly UsageChartSeries[],
): ResolvedChartSeries[] {
	return series.map((item, index) => {
		const key = safeKey(item.key);
		return {
			key: item.key,
			label: item.label,
			safeKey: key,
			color: seriesColor(item, index),
			colorVar: `var(--color-${key})`,
			index,
		};
	});
}

/** Inline style for the chart container: one `--color-<safeKey>` per series. */
export function seriesColorVars(series: readonly UsageChartSeries[]) {
	return Object.fromEntries(
		resolveSeries(series).map((item) => [
			`--color-${item.safeKey}`,
			item.color,
		]),
	);
}

export function usageChartGradientId(instanceId: string, seriesKey: string) {
	return `senly-usage-${safeKey(instanceId)}-${safeKey(seriesKey)}`;
}
