import type { HTMLAttributes } from "svelte/elements";
import type { BadgeVariant } from "./variants.js";
type Props = HTMLAttributes<HTMLSpanElement> & {
    variant?: BadgeVariant;
    ref?: HTMLSpanElement | null;
};
declare const Badge: import("svelte").Component<Props, {}, "ref">;
type Badge = ReturnType<typeof Badge>;
export default Badge;
