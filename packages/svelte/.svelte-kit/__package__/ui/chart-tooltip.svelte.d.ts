import type { Snippet } from "svelte";
import type { ChartSize } from "./types.js";
interface Props {
    active?: boolean;
    /** Anchor point inside the chart container, in pixels. */
    x: number;
    y: number;
    /** The container size from ChartContainer; the tooltip flips to stay inside it. */
    bounds: ChartSize;
    offset?: number;
    children?: Snippet;
}
declare const ChartTooltip: import("svelte").Component<Props, {}, "">;
type ChartTooltip = ReturnType<typeof ChartTooltip>;
export default ChartTooltip;
