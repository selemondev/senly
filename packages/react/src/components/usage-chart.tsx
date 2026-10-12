"use client";

import {
	createCanvasTextMeasurer,
	isReducedMotion,
	safeKey,
	seriesColor,
	USAGE_CHART_DEFAULTS,
	USAGE_CHART_LAYOUT,
	type UsageChartDatum,
	type UsageChartRange,
	type UsageChartSeries,
	usageChartYAxisWidth,
	watchReducedMotion,
} from "@senly/billing-core/chart";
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
	useLayoutEffect,
	useRef,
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

export type { UsageChartDatum, UsageChartRange, UsageChartSeries };

export type UsageChartProps = Omit<
	ComponentPropsWithoutRef<"section">,
	"title"
> & {
	title: string;
	description?: string;
	data: UsageChartDatum[];
	series: UsageChartSeries[];
	type?: "area" | "bar";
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

function useReducedMotion() {
	return useSyncExternalStore(watchReducedMotion, isReducedMotion, () => true);
}

export function UsageChart({
	title,
	description,
	data,
	series,
	type = "area",
	total,
	totalLabel = USAGE_CHART_DEFAULTS.totalLabel,
	ranges,
	range,
	defaultRange,
	onRangeChange,
	rangeLabel = USAGE_CHART_DEFAULTS.rangeLabel,
	formatValue = (value) => value.toLocaleString(),
	emptyLabel = USAGE_CHART_DEFAULTS.emptyLabel,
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
	const sectionRef = useRef<HTMLElement>(null);
	const [measureText, setMeasureText] = useState<(text: string) => number>();

	useLayoutEffect(() => {
		if (!sectionRef.current) return;
		const style = getComputedStyle(sectionRef.current);
		const measure = createCanvasTextMeasurer(
			`${style.fontStyle} ${style.fontWeight} ${USAGE_CHART_LAYOUT.fontSize}px ${style.fontFamily}`,
		);
		setMeasureText(() => measure);
	}, []);

	const config: ChartConfig = {};
	series.forEach((item, index) => {
		config[safeKey(item.key)] = {
			label: item.label,
			color: seriesColor(item, index),
		};
	});

	const handleRange = (next: string[]) => {
		const value = next[0];
		// Single-select toggle groups emit [] when the pressed item is clicked again.
		if (value === undefined || value === activeRange) return;
		if (range === undefined) setInternalRange(value);
		onRangeChange?.(value);
	};

	const tick = { fontSize: USAGE_CHART_LAYOUT.fontSize };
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
				width={usageChartYAxisWidth({
					data,
					series,
					type,
					formatValue,
					measureText,
				})}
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
			ref={sectionRef}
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
								maxBarSize={USAGE_CHART_LAYOUT.maxBarSize}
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
											dot={
												data.length === 1
													? {
															r: USAGE_CHART_LAYOUT.activeDotRadius,
															strokeWidth: 0,
															fill: `var(--color-${key})`,
															fillOpacity: 1,
														}
													: false
											}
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
