import type { ClassValue } from "clsx";
export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
export type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";
export type BadgeVariant = "default" | "secondary" | "outline" | "destructive";
export interface ButtonVariantOptions {
    variant?: ButtonVariant;
    size?: ButtonSize;
    class?: ClassValue;
}
export interface BadgeVariantOptions {
    variant?: BadgeVariant;
    class?: ClassValue;
}
export declare function buttonVariants(options?: ButtonVariantOptions): string;
export declare function badgeVariants(options?: BadgeVariantOptions): string;
