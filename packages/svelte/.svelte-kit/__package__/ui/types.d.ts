export interface SelectItemData {
    value: string;
    label: string;
    disabled?: boolean;
}
export interface ChartSeries {
    label?: string;
    color?: string;
}
export type ChartConfig = Record<string, ChartSeries>;
export interface ChartTooltipItem {
    name?: string;
    value?: string | number;
    color?: string;
    dataKey?: string | number;
}
export interface ChartSize {
    width: number;
    height: number;
}
