import type { ReactNode } from "react";

import { cn } from "./cn";

interface ChapterHeaderBaseProps {
	/** Gives the H2 the id `${id}-title`, for the enclosing section's aria-labelledby. */
	id?: string;
	label: string;
	title: string;
	/** Muted second half of the title; use instead of a lede when the subline should run wide. */
	continuation?: string;
	lede?: string;
	align?: "left" | "center";
}

/** Exactly one action per chapter: a text link, or a custom node such as a CommandChip. */
export type ChapterHeaderProps = ChapterHeaderBaseProps &
	(
		| { action: { label: string; href: string }; actionSlot?: never }
		| { action?: never; actionSlot?: ReactNode }
	);

export function ChapterHeader({
	id,
	label,
	title,
	continuation,
	lede,
	align = "left",
	action,
	actionSlot,
}: ChapterHeaderProps) {
	const center = align === "center";
	const external = action ? /^https?:/.test(action.href) : false;
	return (
		<header
			className={cn(
				"flex flex-col gap-4",
				lede ? "max-w-2xl" : "max-w-4xl",
				center ? "mx-auto items-center text-center" : "items-start",
			)}
		>
			<p className="text-sm font-medium text-brand-text">{label}</p>
			<h2
				id={id ? `${id}-title` : undefined}
				className="font-display text-3xl font-semibold tracking-tight text-balance text-fd-foreground sm:text-4xl lg:text-5xl"
			>
				{title}
				{continuation ? (
					<span className="text-fd-muted-foreground"> {continuation}</span>
				) : null}
			</h2>
			{lede ? (
				<p className="max-w-xl text-base text-pretty text-fd-muted-foreground md:text-lg">
					{lede}
				</p>
			) : null}
			{action ? (
				<a
					href={action.href}
					{...(external ? { target: "_blank", rel: "noreferrer" } : {})}
					className="group -my-1 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline"
				>
					{action.label}
					<svg
						aria-hidden="true"
						viewBox="0 0 8 8"
						className="size-2 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
						fill="currentColor"
					>
						<path d="M1.5 0.75v6.5L7 4z" />
					</svg>
				</a>
			) : (
				actionSlot
			)}
		</header>
	);
}
