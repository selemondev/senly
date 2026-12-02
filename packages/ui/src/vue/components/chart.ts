export interface ChartSeries {
	label?: string;
	color?: string;
}

export type ChartConfig = Record<string, ChartSeries>;

export interface ChartTooltipPayloadItem {
	name?: string | number;
	value?: string | number;
	color?: string;
	dataKey?: string | number;
}

export interface ChartLegendPayloadItem {
	value?: string | number;
	color?: string;
	dataKey?: string | number;
}
