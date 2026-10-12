import type { HTMLInputAttributes } from "svelte/elements";
type Props = Omit<HTMLInputAttributes, "value"> & {
    value?: string | number | null;
    ref?: HTMLInputElement | null;
};
declare const Input: import("svelte").Component<Props, {}, "ref" | "value">;
type Input = ReturnType<typeof Input>;
export default Input;
