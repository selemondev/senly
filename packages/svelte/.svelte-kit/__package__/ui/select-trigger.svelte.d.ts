import { Select } from "bits-ui";
type Props = Omit<Select.TriggerProps, "child"> & {
    /** `sm` is 28px, flush with `sm` and `icon-sm` buttons. */
    size?: "default" | "sm";
};
declare const SelectTrigger: import("svelte").Component<Props, {}, "ref">;
type SelectTrigger = ReturnType<typeof SelectTrigger>;
export default SelectTrigger;
