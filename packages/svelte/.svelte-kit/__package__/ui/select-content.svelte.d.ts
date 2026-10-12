import { Select } from "bits-ui";
declare const SelectContent: import("svelte").Component<Omit<Select.ContentProps, "child">, {}, "ref">;
type SelectContent = ReturnType<typeof SelectContent>;
export default SelectContent;
