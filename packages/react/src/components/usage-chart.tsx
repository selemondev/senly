"use client";

import { cn } from "@senly/ui";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/toggle-group";
import {
	type ComponentPropsWithoutRef,
	type ReactNode,
	useId,
	useState,
	useSyncExternalStore,
} from "react";
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	XAxis,
	YAxis,
} from "recharts";

import { AnimatedNumber } from "./animated-number";

export type UsageChartDatum = { date: string } & Record<
	string,
	number | string
>;

export interface UsageChartSeries {
	key: string;
	label: string;
	color?: string;
}

export interface UsageChartRange {
	value: string;
	label: string;
}

export type UsageChartProps = Omit<
	ComponentPropsWithoutRef<"section">,
	"title"
> & {
	title: string;
	description?: string;
	data: UsageChartDatum[];
	series: UsageChartSeries[];
	type?: "area" | "bar";
	/** A number rolls to each new value in the default locale format. */
	total?: ReactNode | number;
	totalLabel?: string;
	ranges?: UsageChartRange[];
	range?: string;
	defaultRange?: string;
	onRangeChange?: (value: string) => void;
	rangeLabel?: string;
	formatValue?: (value: number) => string;
	emptyLabel?: string;
};

const DEFAULT_COLORS = [
	"var(--senly-color-brand, #ff5800)",
	"var(--senly-color-muted-foreground, #5f5f6f)",
	"var(--senly-color-border-strong, #82828a)",
];

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
	const media = window.matchMedia(REDUCED_MOTION_QUERY);
	media.addEventListener("change", onChange);
	return () => media.removeEventListener("change", onChange);
}

function useReducedMotion() {
	return useSyncExternalStore(
		subscribeReducedMotion,
		() => window.matchMedia(REDUCED_MOTION_QUERY).matches,
		() => true,
	);
}

// Series keys become CSS custom property names and SVG ids, so strip anything
// that is not safe in both.
function safeKey(key: string) {
	return key.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function UsageChart({
	title,
	description,
	data,
	series,
	type = "area",
	total,
	totalLabel = "Total",
	ranges,
	range,
	defaultRange,
	onRangeChange,
	rangeLabel = "Time range",
	formatValue = (value) => value.toLocaleString(),
	emptyLabel = "No usage in this period",
	className,
	...props
}: UsageChartProps) {
	const headingId = useId();
	const gradientPrefix = `senly-usage-${safeKey(headingId)}`;
	const reducedMotion = useReducedMotion();
	const [internalRange, setInternalRange] = useState(
		defaultRange ?? ranges?.[0]?.value,
	);
	const activeRange = range ?? internalRange;

	const config: ChartConfig = {};
	series.forEach((item, index) => {
		config[safeKey(item.key)] = {
			label: item.label,
			color:
				item.color ??
				DEFAULT_COLORS[Math.min(index, DEFAULT_COLORS.length - 1)],
		};
	});

	const handleRange = (next: string[]) => {
		const value = next[0];
		// Single-select toggle groups emit [] when the pressed item is clicked again.
		if (value === undefined || value === activeRange) return;
		if (range === undefined) setInternalRange(value);
		onRangeChange?.(value);
	};

	const tick = { fontSize: 11 };
	const axes = (
		<>
			<CartesianGrid vertical={false} strokeDasharray="3 3" />
			<XAxis
				dataKey="date"
				axisLine={false}
				tickLine={false}
				tickMargin={8}
				minTickGap={24}
				tick={tick}
			/>
			<YAxis
				axisLine={false}
				tickLine={false}
				tickMargin={8}
				width={48}
				tick={tick}
				tickFormatter={(value: number) => formatValue(value)}
			/>
			<ChartTooltip
				cursor={
					type === "bar"
						? { fill: "var(--senly-color-muted, #f0f0f2)" }
						: { stroke: "var(--senly-color-border-strong, #82828a)" }
				}
				isAnimationActive={false}
				content={({ active, label, payload }) => (
					<ChartTooltipContent
						active={active}
						label={String(label)}
						payload={payload?.map((item) => ({
							name: item.name,
							color: item.color,
							value: formatValue(Number(item.value)),
						}))}
					/>
				)}
			/>
		</>
	);

	return (
		<section
			aria-labelledby={headingId}
			className={cn("senly-usage-chart", className)}
			{...props}
		>
			<header className="senly-usage-chart__header">
				<div className="senly-usage-chart__heading">
					<h3 id={headingId} className="senly-usage-chart__title">
						{title}
					</h3>
					{description ? (
						<p className="senly-usage-chart__description">{description}</p>
					) : null}
				</div>
				{ranges && ranges.length > 0 ? (
					<ToggleGroup
						aria-label={rangeLabel}
						className="senly-usage-chart__ranges"
						value={activeRange === undefined ? [] : [activeRange]}
						onValueChange={handleRange}
					>
						{ranges.map((item) => (
							<ToggleGroupItem
								key={item.value}
								value={item.value}
								className="senly-usage-chart__range"
							>
								{item.label}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				) : null}
			</header>
			{total !== undefined ? (
				<div className="senly-usage-chart__total">
					<span className="senly-usage-chart__total-label">{totalLabel}</span>
					<span className="senly-usage-chart__total-value">
						{typeof total === "number" ? (
							<AnimatedNumber value={total} />
						) : (
							total
						)}
					</span>
				</div>
			) : null}
			{series.length > 1 ? (
				<ul className="senly-usage-chart__legend">
					{series.map((item) => (
						<li key={item.key} className="senly-usage-chart__legend-item">
							{/* The --color-* variables live on the chart container, which this legend sits outside of. */}
							<span
								aria-hidden="true"
								className="senly-usage-chart__swatch"
								style={{ background: config[safeKey(item.key)]?.color }}
							/>
							{item.label}
						</li>
					))}
				</ul>
			) : null}
			<div className="senly-usage-chart__plot">
				{data.length === 0 ? (
					<p className="senly-usage-chart__empty">{emptyLabel}</p>
				) : (
					<ChartContainer config={config} role="img" aria-label={title}>
						{type === "bar" ? (
							<BarChart
								data={data}
								margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
							>
								{axes}
								{series.map((item, index) => {
									const key = safeKey(item.key);
									return (
										<Bar
											key={item.key}
											dataKey={item.key}
											name={item.label}
											fill={`var(--color-${key})`}
											stackId="usage"
											radius={
												index === series.length - 1 ? [3, 3, 0, 0] : undefined
											}
											isAnimationActive={!reducedMotion}
										/>
									);
								})}
							</BarChart>
						) : (
							<AreaChart
								data={data}
								margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
							>
								<defs>
									{series.map((item) => {
										const key = safeKey(item.key);
										const color = `var(--color-${key})`;
										return (
											<linearGradient
												key={item.key}
												id={`${gradientPrefix}-${key}`}
												x1="0"
												y1="0"
												x2="0"
												y2="1"
											>
												<stop
													offset="0%"
													style={{ stopColor: color, stopOpacity: 0.24 }}
												/>
												<stop
													offset="100%"
													style={{ stopColor: color, stopOpacity: 0 }}
												/>
											</linearGradient>
										);
									})}
								</defs>
								{axes}
								{series.map((item) => {
									const key = safeKey(item.key);
									return (
										<Area
											key={item.key}
											type="monotone"
											dataKey={item.key}
											name={item.label}
											stroke={`var(--color-${key})`}
											strokeWidth={1.5}
											fill={`url(#${gradientPrefix}-${key})`}
											activeDot={{ r: 3, strokeWidth: 0 }}
											isAnimationActive={!reducedMotion}
										/>
									);
								})}
							</AreaChart>
						)}
					</ChartContainer>
				)}
			</div>
		</section>
	);
}
