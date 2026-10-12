import { Select } from "bits-ui";
import type { Snippet } from "svelte";
import type { SelectItemData } from "./types.js";
interface Props {
    /** The selected value; an empty string means nothing is selected. */
    value?: string;
    onValueChange?: (value: string) => void;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    disabled?: boolean;
    required?: boolean;
    name?: string;
    /** Labels for values whose items are not mounted, so SelectValue can show them while closed. */
    items?: SelectItemData[];
    children?: Snippet;
}
declare const Select: import("svelte").Component<Props, {}, "value" | "open">;
type Select = ReturnType<typeof Select>;
export default Select;
