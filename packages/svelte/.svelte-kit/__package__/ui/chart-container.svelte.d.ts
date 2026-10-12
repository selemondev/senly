import type { Snippet } from "svelte";
import type { HTMLAttributes } from "svelte/elements";
import type { ChartConfig, ChartSize } from "./types.js";
type Props = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
    config: ChartConfig;
    ref?: HTMLDivElement | null;
    /** Receives the container's measured size, which is 0×0 until the first layout. */
    children: Snippet<[ChartSize]>;
};
declare const ChartContainer: import("svelte").Component<Props, {}, "ref">;
type ChartContainer = ReturnType<typeof ChartContainer>;
export default ChartContainer;
