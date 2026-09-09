"use client";

import { Avatar as AvatarPrimitive } from "@base-ui/react/avatar";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Avatar = forwardRef<
	HTMLSpanElement,
	ComponentPropsWithoutRef<typeof AvatarPrimitive.Root>
>(function Avatar({ className, ...props }, ref) {
	return (
		<AvatarPrimitive.Root
			ref={ref}
			data-slot="avatar"
			className={cn("senly-avatar", className)}
			{...props}
		/>
	);
});

const AvatarImage = forwardRef<
	HTMLImageElement,
	ComponentPropsWithoutRef<typeof AvatarPrimitive.Image>
>(function AvatarImage({ className, ...props }, ref) {
	return (
		<AvatarPrimitive.Image
			ref={ref}
			data-slot="avatar-image"
			className={cn("senly-avatar__image", className)}
			{...props}
		/>
	);
});

const AvatarFallback = forwardRef<
	HTMLSpanElement,
	ComponentPropsWithoutRef<typeof AvatarPrimitive.Fallback>
>(function AvatarFallback({ className, ...props }, ref) {
	return (
		<AvatarPrimitive.Fallback
			ref={ref}
			data-slot="avatar-fallback"
			className={cn("senly-avatar__fallback", className)}
			{...props}
		/>
	);
});

export { Avatar, AvatarFallback, AvatarImage };
