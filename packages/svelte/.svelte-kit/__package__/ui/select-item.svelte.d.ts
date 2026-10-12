import type { WithoutChild } from "bits-ui";
import { Select } from "bits-ui";
import type { Snippet } from "svelte";
type Props = Omit<WithoutChild<Select.ItemProps>, "children"> & {
    children?: Snippet;
};
declare const SelectItem: import("svelte").Component<Props, {}, "ref">;
type SelectItem = ReturnType<typeof SelectItem>;
export default SelectItem;
