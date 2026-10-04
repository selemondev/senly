import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";

function Icon({
	className,
	strokeWidth = 1.5,
	children,
}: {
	className?: string;
	strokeWidth?: number;
	children: ReactNode;
}) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={strokeWidth}
			strokeLinecap="round"
			strokeLinejoin="round"
			className={cn("shrink-0", className)}
		>
			{children}
		</svg>
	);
}

export function CheckIcon({ className }: { className?: string }) {
	return (
		<Icon className={cn("size-3", className)} strokeWidth={2}>
			<path d="m3.5 8.5 3 3 6-7" />
		</Icon>
	);
}

export function CircleCheckIcon({ className }: { className?: string }) {
	return (
		<Icon className={className} strokeWidth={1.25}>
			<circle cx="8" cy="8" r="6.25" />
			<path d="m5.6 8.2 1.7 1.7 3.1-3.6" />
		</Icon>
	);
}

export function CloseIcon() {
	return (
		<Icon className="size-3.5">
			<path d="m4.5 4.5 7 7m0-7-7 7" />
		</Icon>
	);
}

export function CopyIcon() {
	return (
		<Icon className="size-3" strokeWidth={1.4}>
			<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
			<path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" />
		</Icon>
	);
}

export function PhoneIcon() {
	return (
		<Icon className="size-3" strokeWidth={1.4}>
			<rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
			<path d="M7 12h2" />
		</Icon>
	);
}

export function PauseIcon() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			className="size-3"
			fill="currentColor"
		>
			<rect x="4" y="3" width="2.5" height="10" rx="0.75" />
			<rect x="9.5" y="3" width="2.5" height="10" rx="0.75" />
		</svg>
	);
}

export function PlayIcon() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			className="size-3"
			fill="currentColor"
		>
			<path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z" />
		</svg>
	);
}

export function CursorIcon() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 20 22"
			className="h-[22px] w-5 fill-fd-foreground stroke-fd-card drop-shadow-sm"
			strokeWidth="1.25"
			strokeLinejoin="round"
		>
			<path d="M3 2v15.5l4.4-4.1 2.9 6.3 2.7-1.2-2.9-6.2 6-.2Z" />
		</svg>
	);
}

export function Spinner() {
	return (
		<span
			aria-hidden="true"
			className="size-3 animate-spin rounded-full border-[1.5px] border-current border-t-transparent opacity-80"
		/>
	);
}

export function LogoMark() {
	return (
		<span className="grid size-6 shrink-0 place-items-center rounded-[6px] bg-fd-foreground text-fd-background">
			<svg
				aria-hidden="true"
				viewBox="0 0 20 20"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				className="size-3.5"
			>
				<path d="M4 16 10 4l6 12M6.6 11h6.8" />
			</svg>
		</span>
	);
}
