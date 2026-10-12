import { cn } from "./cn.js";
export function buttonVariants(options = {}) {
    const { variant = "default", size = "default" } = options;
    return cn("senly-button", `senly-button--${variant}`, `senly-button--size-${size}`, options.class);
}
export function badgeVariants(options = {}) {
    const { variant = "default" } = options;
    return cn("senly-badge", `senly-badge--${variant}`, options.class);
}
