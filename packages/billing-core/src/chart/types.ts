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

export type UsageChartType = "area" | "bar";

export interface ChartRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ChartPoint {
	x: number;
	y: number;
}
