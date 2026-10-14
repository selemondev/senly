// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import {
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/chart";
import type { ReactElement } from "react";
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	ComposedChart,
	Line,
	XAxis,
	YAxis,
} from "recharts";

import type { HourlyBucket } from "../../../../src/lanes/jobs/contract";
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

// The right inset holds half the widest hour label, so the last hour's tick stays inside the plot.
const MARGIN = { top: 8, right: 20, bottom: 0, left: 0 };

const THROUGHPUT = {
	completed: { label: "Completed", color: "var(--senly-color-success)" },
	failed: { label: "Failed", color: "var(--senly-color-destructive)" },
} as const;

/** Recharts pulls in d3, so this module loads on its own the first time the Metrics tab draws. */
export const ThroughputChart = ({
	buckets,
}: {
	buckets: readonly HourlyBucket[];
}): ReactElement => (
	<ChartContainer className="jobs-insights__chart" config={THROUGHPUT}>
		<AreaChart data={[...buckets]} margin={MARGIN}>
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
				width={40}
				allowDecimals={false}
				tickFormatter={(value: number) => COMPACT.format(value)}
			/>
			<ChartTooltip
				isAnimationActive={false}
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
			<Area
				dataKey="completed"
				name={THROUGHPUT.completed.label}
				type="monotone"
				stackId="finished"
				stroke="var(--color-completed)"
				fill="var(--color-completed)"
				fillOpacity={0.2}
				strokeWidth={1.5}
				isAnimationActive={false}
			/>
			<Area
				dataKey="failed"
				name={THROUGHPUT.failed.label}
				type="monotone"
				stackId="finished"
				stroke="var(--color-failed)"
				fill="var(--color-failed)"
				fillOpacity={0.2}
				strokeWidth={1.5}
				isAnimationActive={false}
			/>
		</AreaChart>
	</ChartContainer>
);

const FINISHED = {
	completed: { label: "Completed", color: "var(--senly-color-brand)" },
	failed: { label: "Failed", color: "var(--senly-color-destructive)" },
} as const;

/** Completed and failed jobs per hour as stacked bars; a card-coloured edge parts the two series where they meet. */
export const FinishedJobsChart = ({
	hours,
}: {
	hours: ReadonlyArray<{ start: string; completed: number; failed: number }>;
}): ReactElement => (
	<ChartContainer className="jobs-overview__chart" config={FINISHED}>
		<BarChart data={[...hours]} margin={MARGIN} barCategoryGap="20%">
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
				width={40}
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
				name={FINISHED.completed.label}
				stackId="finished"
				fill="var(--color-completed)"
				stroke="var(--senly-color-card)"
				strokeWidth={1}
				maxBarSize={28}
				isAnimationActive={false}
			/>
			<Bar
				dataKey="failed"
				name={FINISHED.failed.label}
				stackId="finished"
				fill="var(--color-failed)"
				stroke="var(--senly-color-card)"
				strokeWidth={1}
				maxBarSize={28}
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
		</BarChart>
	</ChartContainer>
);

const DURATION = {
	// Mixed toward the foreground, not the card, so the bars hold 3:1 against the card in both themes.
	avgDurationMs: {
		label: "Average run",
		color:
			"color-mix(in srgb, var(--senly-color-brand) 60%, var(--senly-color-foreground))",
	},
	p95DurationMs: { label: "p95 run", color: "var(--senly-color-brand)" },
	avgWaitMs: { label: "Average wait", color: "var(--senly-color-foreground)" },
} as const;

/** Run time as paired bars and queue wait as a line, per hour; an hour with nothing finished leaves a gap. */
export const DurationChart = ({
	buckets,
}: {
	buckets: readonly HourlyBucket[];
}): ReactElement => (
	<ChartContainer className="jobs-insights__chart" config={DURATION}>
		<ComposedChart data={[...buckets]} margin={MARGIN} barCategoryGap="20%">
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
				width={64}
				tickFormatter={(value: number) => formatDurationMs(value)}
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
			<Bar
				dataKey="avgDurationMs"
				name={DURATION.avgDurationMs.label}
				fill="var(--color-avgDurationMs)"
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
			<Bar
				dataKey="p95DurationMs"
				name={DURATION.p95DurationMs.label}
				fill="var(--color-p95DurationMs)"
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
			<Line
				dataKey="avgWaitMs"
				name={DURATION.avgWaitMs.label}
				type="monotone"
				stroke="var(--color-avgWaitMs)"
				strokeWidth={1.5}
				dot={false}
				isAnimationActive={false}
			/>
		</ComposedChart>
	</ChartContainer>
);
