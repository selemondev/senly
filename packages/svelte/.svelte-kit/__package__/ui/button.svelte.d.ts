import type { HTMLButtonAttributes } from "svelte/elements";
import type { ButtonSize, ButtonVariant } from "./variants.js";
type Props = HTMLButtonAttributes & {
    variant?: ButtonVariant;
    size?: ButtonSize;
    /** Keeps a disabled button in the tab order, marked with aria-disabled, as Base UI's prop does. */
    focusableWhenDisabled?: boolean;
    ref?: HTMLButtonElement | null;
};
declare const Button: import("svelte").Component<Props, {}, "ref">;
type Button = ReturnType<typeof Button>;
export default Button;
