import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";
import { FrameDots } from "@/components/landing/kit/frame";

import type { Shot } from "./shots";

const WINDOW_SHADOW =
	"shadow-[0_0_0_1px_rgb(0_0_0/0.03),0_2px_6px_-2px_rgb(0_0_0/0.08),0_24px_56px_-24px_rgb(0_0_0/0.28)]";

export function StudioWindow({
	title,
	children,
	className,
}: {
	title: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			data-theme="light"
			className={cn(
				"isolate flex min-w-0 flex-col overflow-hidden rounded-xl border border-fd-border bg-fd-card text-fd-foreground",
				WINDOW_SHADOW,
				className,
			)}
		>
			<div className="flex h-9 shrink-0 items-center gap-3 border-b border-fd-border bg-fd-muted px-3.5 text-fd-muted-foreground">
				<FrameDots />
				<span className="min-w-0 flex-1 truncate text-center text-xs font-medium">
					{title}
				</span>
				<span aria-hidden="true" className="w-10.5 shrink-0" />
			</div>
			<div className="relative min-h-0 flex-1">{children}</div>
		</div>
	);
}

export interface ShotCrop {
	origin: string;
	scale: number;
}

export function ShotImage({ shot, crop }: { shot: Shot; crop?: ShotCrop }) {
	if (!crop) {
		return (
			<img
				src={shot.src}
				alt={shot.alt}
				width={shot.width}
				height={shot.height}
				loading="lazy"
				decoding="async"
				className="block h-auto w-full bg-fd-muted"
			/>
		);
	}
	return (
		<div className="relative aspect-[16/10] overflow-hidden bg-fd-muted">
			<img
				src={shot.src}
				alt={shot.alt}
				width={shot.width}
				height={shot.height}
				loading="lazy"
				decoding="async"
				style={{ transformOrigin: crop.origin, scale: crop.scale }}
				className="absolute inset-0 size-full object-cover"
			/>
		</div>
	);
}

export function ArrowLink({
	href,
	children,
	className,
}: {
	href: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<a
			href={href}
			className={cn(
				"group inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
				className,
			)}
		>
			{children}
			<svg
				aria-hidden="true"
				viewBox="0 0 8 8"
				className="size-2 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
				fill="currentColor"
			>
				<path d="M1.5 0.75v6.5L7 4z" />
			</svg>
		</a>
	);
}
