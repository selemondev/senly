import {
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/react/chart";
import type { ReactElement } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { dayLabel } from "./usage-series";
import type { UsageDay } from "./usage-series";

const COUNT = new Intl.NumberFormat();
const COMPACT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 1,
});

export const UsageChart = ({
	days,
	label,
	timeZone,
}: {
	days: UsageDay[];
	label: string;
	timeZone: string;
}): ReactElement => (
	<ChartContainer
		className="meter-usage__chart"
		config={{
			value: { label, color: "var(--senly-color-brand)" },
		}}
	>
		<BarChart
			data={days}
			margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
			barCategoryGap="20%"
		>
			<CartesianGrid vertical={false} />
			<XAxis
				dataKey="day"
				tickLine={false}
				axisLine={false}
				tickMargin={8}
				minTickGap={24}
				tickFormatter={(day: string) => dayLabel(day, "short", timeZone)}
			/>
			<YAxis
				tickLine={false}
				axisLine={false}
				width={40}
				allowDecimals={false}
				tickFormatter={(value: number) => COMPACT.format(value)}
			/>
			<ChartTooltip
				cursor={{ fill: "var(--senly-color-muted)" }}
				isAnimationActive={false}
				content={({ active, payload, label: day }) => (
					<ChartTooltipContent
						active={active}
						label={
							day === undefined ? null : dayLabel(String(day), "long", timeZone)
						}
						payload={payload.map((item) => ({
							name: label,
							value: COUNT.format(Number(item.value)),
							color: "var(--color-value)",
							dataKey: "value",
						}))}
					/>
				)}
			/>
			<Bar
				dataKey="value"
				name={label}
				fill="var(--color-value)"
				activeBar={{ fill: "var(--meter-usage-active)" }}
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
		</BarChart>
	</ChartContainer>
);

export default UsageChart;
