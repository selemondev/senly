// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import {
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/chart";
import type { KeyboardEvent, ReactElement } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis } from "recharts";

import type {
	JobListState,
	JobsActivity,
} from "../../../../src/lanes/jobs/contract";
import { activitySeries, OUTCOME_SERIES } from "./activity-series";
import { queueLabel } from "./format";

import "./runs.css";

const COUNT = new Intl.NumberFormat();
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const SPAN = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

/** A pair of bucket indexes: `anchor` stays where the drag or Shift-selection began, `end` follows. */
type Span = { anchor: number; end: number };

export type ActivityRange = { from: string; to: string };

const DIMMED = 0.3;

/** Buckets an edge day needs for its label to fit under it at a 320px width. */
const EDGE_DAY_MIN = 3;

const spanBounds = (span: Span): [number, number] => [
	Math.min(span.anchor, span.end),
	Math.max(span.anchor, span.end),
];

/**
 * Recharts pulls in d3, so this module loads on its own when Runs first draws it.
 * Dragging across bars, or arrow keys then Enter, selects a time range. `queue` and `state` name the filter the
 * activity was read with; a completed or failed state draws only that series.
 */
const ActivityChart = ({
	activity,
	range,
	onSelect,
	queue,
	state,
}: {
	activity: JobsActivity;
	range: Partial<ActivityRange>;
	onSelect: (range: ActivityRange) => void;
	queue?: string | undefined;
	state?: JobListState | undefined;
}): ReactElement => {
	const hintId = useId();
	const series = activitySeries(state);
	const { buckets, bucketMs } = activity;
	const [drag, setDrag] = useState<Span | null>(null);
	const [cursor, setCursor] = useState<Span | null>(null);

	const rangeOf = (span: Span): ActivityRange => {
		const [first, last] = spanBounds(span);
		const start = buckets[first]?.start ?? activity.from;
		const lastStart = Date.parse(buckets[last]?.start ?? activity.to);
		return { from: start, to: new Date(lastStart + bucketMs).toISOString() };
	};

	// The drag commits on any mouseup, so releasing past the chart's edge still selects.
	const dragRef = useRef(drag);
	const selectRef = useRef<(span: Span) => void>(() => {});
	useLayoutEffect(() => {
		dragRef.current = drag;
		selectRef.current = (span) => onSelect(rangeOf(span));
	});
	const dragging = drag !== null;
	useEffect(() => {
		if (!dragging) return;
		const release = (): void => {
			const span = dragRef.current;
			setDrag(null);
			if (span !== null) selectRef.current(span);
		};
		window.addEventListener("mouseup", release);
		return () => window.removeEventListener("mouseup", release);
	}, [dragging]);

	const preview = drag ?? cursor;
	const from = range.from === undefined ? null : Date.parse(range.from);
	const to = range.to === undefined ? null : Date.parse(range.to);
	const lit = (index: number, start: string): boolean => {
		if (preview !== null) {
			const [first, last] = spanBounds(preview);
			return index >= first && index <= last;
		}
		const at = Date.parse(start);
		return (from === null || at >= from) && (to === null || at < to);
	};

	const data = buckets.map((bucket, index) => ({
		...bucket,
		lit: lit(index, bucket.start),
	}));

	// One tick per local day, under the middle of its buckets; the last day's sits on its first bucket, as far from
	// the right edge as the day allows. The window cuts its first and last day short, and an edge day with fewer
	// buckets than EDGE_DAY_MIN gets no tick, so its label never clips at the chart's edge.
	const days: string[][] = [];
	for (const bucket of buckets) {
		const current = days.at(-1);
		const day = new Date(bucket.start).toDateString();
		if (
			current !== undefined &&
			new Date(current[0] ?? "").toDateString() === day
		) {
			current.push(bucket.start);
		} else {
			days.push([bucket.start]);
		}
	}
	const dayTicks = days.flatMap((starts, index) =>
		starts.length >= EDGE_DAY_MIN || (index > 0 && index < days.length - 1)
			? [
					(starts === days.at(-1)
						? starts[0]
						: starts[Math.floor((starts.length - 1) / 2)]) ?? "",
				]
			: [],
	);
	const today = new Date().toDateString();

	const spanText = (span: Span): string => {
		const { from: start, to: end } = rangeOf(span);
		const [first, last] = spanBounds(span);
		let completed = 0;
		let failed = 0;
		for (const bucket of buckets.slice(first, last + 1)) {
			completed += bucket.completed;
			failed += bucket.failed;
		}
		const totals = { completed, failed };
		const counts = series
			.map((key) => `${COUNT.format(totals[key])} ${key}`)
			.join(", ");
		return `${SPAN.formatRange(new Date(start), new Date(end))}: ${counts}`;
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
		const last = buckets.length - 1;
		if (last < 0) return;
		const current = cursor ?? { anchor: last, end: last };
		const move = (end: number): void => {
			const next = Math.min(Math.max(end, 0), last);
			setCursor(
				event.shiftKey
					? { anchor: current.anchor, end: next }
					: { anchor: next, end: next },
			);
		};
		switch (event.key) {
			case "ArrowLeft":
				move(cursor === null ? last : current.end - 1);
				break;
			case "ArrowRight":
				move(cursor === null ? last : current.end + 1);
				break;
			case "Home":
				move(0);
				break;
			case "End":
				move(last);
				break;
			case "Enter":
			case " ":
				if (cursor === null) return;
				onSelect(rangeOf(cursor));
				setCursor(null);
				break;
			case "Escape":
				if (cursor === null) return;
				setCursor(null);
				break;
			default:
				return;
		}
		event.preventDefault();
	};

	return (
		<>
			<ChartContainer
				className="job-activity__plot"
				config={Object.fromEntries(
					series.map((key) => [key, OUTCOME_SERIES[key]]),
				)}
				role="group"
				aria-label={
					queue === undefined
						? "Activity, last 7 days"
						: `${queueLabel(queue)} activity, last 7 days`
				}
				aria-describedby={hintId}
				tabIndex={0}
				onKeyDown={onKeyDown}
				onBlur={() => setCursor(null)}
			>
				<BarChart
					data={data}
					margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
					barCategoryGap="12%"
					accessibilityLayer={false}
					onMouseDown={(state) => {
						// Off the bars the index is null, and Number(null) would read as the oldest bucket.
						if (state.activeTooltipIndex == null) return;
						const index = Number(state.activeTooltipIndex);
						if (Number.isInteger(index)) setDrag({ anchor: index, end: index });
					}}
					onMouseMove={(state) => {
						if (state.activeTooltipIndex == null) return;
						const index = Number(state.activeTooltipIndex);
						if (
							drag !== null &&
							Number.isInteger(index) &&
							index !== drag.end
						) {
							setDrag({ anchor: drag.anchor, end: index });
						}
					}}
				>
					<CartesianGrid vertical={false} />
					<XAxis
						dataKey="start"
						ticks={dayTicks}
						interval={0}
						tickLine={false}
						axisLine={false}
						tickMargin={6}
						tickFormatter={(start: string) => {
							const date = new Date(start);
							return date.toDateString() === today
								? "Today"
								: WEEKDAY.format(date);
						}}
					/>
					<ChartTooltip
						cursor={{ fill: "var(--senly-color-muted)" }}
						isAnimationActive={false}
						content={({ active, payload, label }) => (
							<ChartTooltipContent
								active={active && drag === null}
								label={
									label === undefined
										? null
										: SPAN.formatRange(
												new Date(String(label)),
												new Date(Date.parse(String(label)) + bucketMs),
											)
								}
								payload={payload.map((item) => ({
									name: OUTCOME_SERIES[
										item.dataKey === "failed" ? "failed" : "completed"
									].label,
									value: COUNT.format(Number(item.value)),
									color: `var(--color-${String(item.dataKey)})`,
									dataKey: String(item.dataKey),
								}))}
							/>
						)}
					/>
					{series.map((key, index) => (
						<Bar
							key={key}
							dataKey={key}
							stackId="runs"
							fill={`var(--color-${key})`}
							radius={index === series.length - 1 ? [2, 2, 0, 0] : 0}
							isAnimationActive={false}
						>
							{data.map((bucket) => (
								<Cell
									key={bucket.start}
									fillOpacity={bucket.lit ? 1 : DIMMED}
								/>
							))}
						</Bar>
					))}
				</BarChart>
			</ChartContainer>
			<p id={hintId} className="studio-visually-hidden">
				Arrow keys move between buckets, Shift with an arrow extends the range,
				Enter filters runs to it.
			</p>
			{/* Always mounted: a live region inserted along with its text is often not announced. */}
			<p className="studio-visually-hidden" role="status">
				{cursor === null ? "" : spanText(cursor)}
			</p>
		</>
	);
};

export default ActivityChart;
