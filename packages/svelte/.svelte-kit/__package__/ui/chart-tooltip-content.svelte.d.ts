import type { ClassValue } from "clsx";
import type { ChartTooltipItem } from "./types.js";
interface Props {
    active?: boolean;
    label?: string;
    payload?: ChartTooltipItem[];
    class?: ClassValue;
}
declare const ChartTooltipContent: import("svelte").Component<Props, {}, "">;
type ChartTooltipContent = ReturnType<typeof ChartTooltipContent>;
export default ChartTooltipContent;
