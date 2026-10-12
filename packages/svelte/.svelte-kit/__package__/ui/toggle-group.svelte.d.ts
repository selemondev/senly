import { ToggleGroup } from "bits-ui";
import type { Snippet } from "svelte";
import type { HTMLAttributes } from "svelte/elements";
type Props = Omit<HTMLAttributes<HTMLDivElement>, "children" | "id"> & {
    id?: string;
    value?: string[];
    onValueChange?: (value: string[]) => void;
    multiple?: boolean;
    disabled?: boolean;
    loop?: boolean;
    orientation?: "horizontal" | "vertical";
    ref?: HTMLElement | null;
    children?: Snippet;
};
declare const ToggleGroup: import("svelte").Component<Props, {}, "ref" | "value">;
type ToggleGroup = ReturnType<typeof ToggleGroup>;
export default ToggleGroup;
