import {
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/chart";
import type { ReactElement } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import type { UsageDay } from "./usage-series";

const COUNT = new Intl.NumberFormat();
const COMPACT = new Intl.NumberFormat(undefined, {
	notation: "compact",
	maximumFractionDigits: 1,
});
const SHORT_DAY = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	timeZone: "UTC",
});
const LONG_DAY = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

const utc = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** Recharts pulls in d3, so this module loads on its own when a meter page first draws it. */
export const UsageChart = ({
	days,
	label,
}: {
	days: UsageDay[];
	/** What a bar measures: "Events", "Total tokens". */
	label: string;
}): ReactElement => (
	<ChartContainer
		className="meter-usage__chart"
		config={{
			value: { label, color: "var(--senly-color-muted-foreground)" },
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
				tickFormatter={(day: string) => SHORT_DAY.format(utc(day))}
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
						label={day === undefined ? null : LONG_DAY.format(utc(String(day)))}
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
				activeBar={{ fill: "var(--senly-color-foreground)" }}
				radius={[2, 2, 0, 0]}
				isAnimationActive={false}
			/>
		</BarChart>
	</ChartContainer>
);

export default UsageChart;
