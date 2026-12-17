"use client";

import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from "react";
import { forwardRef } from "react";
import { Legend, ResponsiveContainer, Tooltip } from "recharts";

import { cn } from "../lib/utils";

interface ChartSeries {
	label?: ReactNode;
	color?: string;
}

type ChartConfig = Record<string, ChartSeries>;

type ChartContainerProps = ComponentPropsWithoutRef<"div"> & {
	config: ChartConfig;
	children: ReactNode;
};

const ChartContainer = forwardRef<HTMLDivElement, ChartContainerProps>(
	function ChartContainer(
		{ config, className, children, style, ...props },
		ref,
	) {
		const colorVars: Record<string, string> = {};
		for (const [key, series] of Object.entries(config)) {
			if (series.color) colorVars[`--color-${key}`] = series.color;
		}
		// SAFETY: React's CSSProperties omits CSS custom property keys (--color-*), which are valid inline styles.
		const containerStyle = { ...colorVars, ...style } as CSSProperties;
		return (
			<div
				ref={ref}
				data-slot="chart"
				className={cn("senly-chart", className)}
				style={containerStyle}
				{...props}
			>
				<ResponsiveContainer width="100%" height="100%">
					{children}
				</ResponsiveContainer>
			</div>
		);
	},
);

const ChartTooltip = Tooltip;
const ChartLegend = Legend;

interface ChartTooltipPayloadItem {
	name?: ReactNode;
	value?: ReactNode;
	color?: string;
	dataKey?: string | number;
}

interface ChartTooltipContentProps {
	active?: boolean;
	label?: ReactNode;
	payload?: ChartTooltipPayloadItem[];
	className?: string;
}

function ChartTooltipContent({
	active,
	label,
	payload,
	className,
}: ChartTooltipContentProps) {
	if (!active || !payload || payload.length === 0) return null;
	return (
		<div className={cn("senly-chart__tooltip", className)}>
			{label != null ? (
				<div className="senly-chart__tooltip-label">{label}</div>
			) : null}
			<div className="senly-chart__tooltip-items">
				{payload.map((item, index) => (
					<div
						key={`${item.dataKey ?? index}`}
						className="senly-chart__tooltip-item"
					>
						<span
							className="senly-chart__tooltip-swatch"
							style={{ background: item.color }}
						/>
						<span className="senly-chart__tooltip-name">{item.name}</span>
						<span className="senly-chart__tooltip-value">{item.value}</span>
					</div>
				))}
			</div>
		</div>
	);
}

interface ChartLegendPayloadItem {
	value?: ReactNode;
	color?: string;
	dataKey?: string | number;
}

interface ChartLegendContentProps {
	payload?: ChartLegendPayloadItem[];
	className?: string;
}

function ChartLegendContent({ payload, className }: ChartLegendContentProps) {
	if (!payload || payload.length === 0) return null;
	return (
		<div className={cn("senly-chart__legend", className)}>
			{payload.map((item, index) => (
				<div
					key={`${item.dataKey ?? index}`}
					className="senly-chart__legend-item"
				>
					<span
						className="senly-chart__legend-swatch"
						style={{ background: item.color }}
					/>
					{item.value}
				</div>
			))}
		</div>
	);
}

export type { ChartConfig };
export {
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
};
