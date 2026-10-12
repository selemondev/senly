import { Select } from "bits-ui";
import type { Snippet } from "svelte";
type Props = Omit<Select.ValueProps, "child" | "children"> & {
    /** Renders the selected value; receives "" when nothing is selected. */
    children?: Snippet<[string]>;
};
declare const SelectValue: import("svelte").Component<Props, {}, "ref">;
type SelectValue = ReturnType<typeof SelectValue>;
export default SelectValue;
