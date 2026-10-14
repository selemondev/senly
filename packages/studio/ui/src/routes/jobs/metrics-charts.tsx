// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import {
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/chart";
import type { ReactElement } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import type { HourlyBucket } from "../../../../src/lanes/jobs/contract";
import { OUTCOME_SERIES } from "./activity-series";
import { formatDurationMs } from "./format";

const COUNT = new Intl.NumberFormat("en-US");
const COMPACT = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumFractionDigits: 1,
});
const HOUR = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const LONG_HOUR = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	hour: "numeric",
	minute: "2-digit",
});

const hourTick = (start: string): string => HOUR.format(new Date(start));

/** The tooltip's label is the hovered bucket's `start`. */
const hourLabel = (start: string | number | undefined): string | null =>
	start === undefined ? null : LONG_HOUR.format(new Date(String(start)));

// The right inset holds what of the last hour's label passes its bar slot, so the tick stays inside the plot.
const MARGIN = { top: 8, right: 4, bottom: 0, left: 0 };

/** Completed and failed jobs per hour as stacked bars; a card-coloured edge parts the two series where they meet. */
export const FinishedJobsChart = ({
	hours,
}: {
	hours: ReadonlyArray<{ start: string; completed: number; failed: number }>;
}): ReactElement => (
	<ChartContainer className="jobs-overview__chart" config={OUTCOME_SERIES}>
		<BarChart data={[...hours]} margin={MARGIN} barCategoryGap="8%">
			<CartesianGrid vertical={false} />
			<XAxis
				dataKey="start"
				tickLine={false}
				axisLine={false}
				tickMargin={8}
				minTickGap={24}
				tickFormatter={hourTick}
			/>
			<YAxis
				tickLine={false}
				axisLine={false}
				width="auto"
				tickSize={0}
				tickMargin={6}
				allowDecimals={false}
				tickFormatter={(value: number) => COMPACT.format(value)}
			/>
			<ChartTooltip
				isAnimationActive={false}
				cursor={{ fill: "var(--senly-color-muted)" }}
				content={({ active, payload, label }) => (
					<ChartTooltipContent
						active={active}
						label={hourLabel(label)}
						payload={payload.map((item) => ({
							name: item.name,
							value: COUNT.format(Number(item.value)),
							color: item.color,
							dataKey: String(item.dataKey),
						}))}
					/>
				)}
			/>
			<ChartLegend
				content={({ payload }) => (
					<ChartLegendContent
						payload={payload?.map((item) => ({
							value: item.value,
							color: item.color,
							dataKey: String(item.dataKey),
						}))}
					/>
				)}
			/>
			<Bar
				dataKey="completed"
				name={OUTCOME_SERIES.completed.label}
				stackId="finished"
				fill="var(--color-completed)"
				stroke="var(--senly-color-card)"
				strokeWidth={1}
				isAnimationActive={false}
			/>
			<Bar
				dataKey="failed"
				name={OUTCOME_SERIES.failed.label}
				stackId="finished"
				fill="var(--color-failed)"
				stroke="var(--senly-color-card)"
				strokeWidth={1}
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
		</BarChart>
	</ChartContainer>
);

// Mixed toward the foreground, not the card, so the bars hold 3:1 against the card in both themes.
const AVERAGE_RUN =
	"color-mix(in srgb, var(--senly-color-brand) 60%, var(--senly-color-foreground))";

/** Run time and queue wait differ by an order of magnitude, so each draws on its own axis. */
const DURATION_SERIES = {
	run: {
		p95DurationMs: { label: "p95 run", color: "var(--senly-color-brand)" },
		avgDurationMs: { label: "Average run", color: AVERAGE_RUN },
	},
	wait: {
		avgWaitMs: { label: "Average wait", color: "var(--senly-color-brand)" },
	},
} as const;

/** Steps whose multiples read as round seconds, so ticks land on 0.5 s or 5 s rather than 650 ms. */
const SECOND_STEPS_MS = [
	50, 100, 200, 250, 500, 1_000, 2_000, 2_500, 5_000, 10_000, 15_000, 30_000,
	60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000,
];
const SECONDS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** At most four round intervals from zero to just past the tallest bar. */
const durationTicks = (peakMs: number): number[] => {
	const step =
		SECOND_STEPS_MS.find((candidate) => peakMs / candidate <= 4) ??
		Math.ceil(peakMs / 4 / 3_600_000) * 3_600_000;
	const top = Math.max(step, Math.ceil(peakMs / step) * step);
	return Array.from({ length: top / step + 1 }, (_, index) => index * step);
};

/**
 * Duration per hour as bars, one chart per series group; an hour with nothing finished leaves a gap.
 * Recharts pulls in d3, so this module loads on its own the first time the Metrics tab draws.
 */
export const DurationChart = ({
	buckets,
	series,
}: {
	buckets: readonly HourlyBucket[];
	series: keyof typeof DURATION_SERIES;
}): ReactElement => {
	const config = DURATION_SERIES[series];
	// Two series share each hour's slot: the average draws over the p95 it never exceeds, parted by a card-coloured edge.
	const overlay = series === "run";
	const ticks = durationTicks(
		Math.max(
			0,
			...buckets.map(
				(bucket) => (overlay ? bucket.p95DurationMs : bucket.avgWaitMs) ?? 0,
			),
		),
	);
	return (
		<ChartContainer className="jobs-insights__chart" config={config}>
			<BarChart
				data={[...buckets]}
				margin={MARGIN}
				barCategoryGap="8%"
				barGap={overlay ? "-100%" : 0}
			>
				<CartesianGrid vertical={false} />
				<XAxis
					dataKey="start"
					tickLine={false}
					axisLine={false}
					tickMargin={8}
					minTickGap={24}
					tickFormatter={hourTick}
				/>
				<YAxis
					tickLine={false}
					axisLine={false}
					width="auto"
					tickSize={0}
					tickMargin={6}
					ticks={ticks}
					domain={[0, ticks.at(-1) ?? 0]}
					tickFormatter={(value: number) => SECONDS.format(value / 1_000)}
				/>
				<ChartTooltip
					cursor={{ fill: "var(--senly-color-muted)" }}
					isAnimationActive={false}
					content={({ active, payload, label }) => (
						<ChartTooltipContent
							active={active}
							label={hourLabel(label)}
							payload={payload.map((item) => ({
								name: item.name,
								value: formatDurationMs(
									item.value === null || item.value === undefined
										? null
										: Number(item.value),
								),
								color: item.color,
								dataKey: String(item.dataKey),
							}))}
						/>
					)}
				/>
				<ChartLegend
					content={({ payload }) => (
						<ChartLegendContent
							payload={payload?.map((item) => ({
								value: item.value,
								color: item.color,
								dataKey: String(item.dataKey),
							}))}
						/>
					)}
				/>
				{Object.entries(config).map(([key, { label }]) => (
					<Bar
						key={key}
						dataKey={key}
						name={label}
						fill={`var(--color-${key})`}
						stroke="var(--senly-color-card)"
						strokeWidth={1}
						radius={[2, 2, 0, 0]}
						isAnimationActive={false}
					/>
				))}
			</BarChart>
		</ChartContainer>
	);
};
