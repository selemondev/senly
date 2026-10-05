"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@senly/ui/hover-card";
import { Progress } from "@senly/ui/progress";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	useContext,
} from "react";

// Cost comes from the host (children) instead of tokenlens' price lookup, so prices stay ours.

const ICON_RADIUS = 10;

type ContextSchema = { usedTokens: number; maxTokens: number };

const ContextContext = createContext<ContextSchema | null>(null);

const useContextValue = () => {
	const context = useContext(ContextContext);
	if (!context)
		throw new Error("Context components must be used within Context");
	return context;
};

const percent = new Intl.NumberFormat("en-US", {
	style: "percent",
	maximumFractionDigits: 1,
});
const compact = new Intl.NumberFormat("en-US", { notation: "compact" });

export type ContextProps = ComponentProps<typeof HoverCard> & ContextSchema;

export const Context = ({ usedTokens, maxTokens, ...props }: ContextProps) => (
	<ContextContext.Provider value={{ usedTokens, maxTokens }}>
		<HoverCard {...props} />
	</ContextContext.Provider>
);

const ContextIcon = () => {
	const { usedTokens, maxTokens } = useContextValue();
	const circumference = 2 * Math.PI * ICON_RADIUS;
	return (
		<svg aria-hidden="true" height="18" viewBox="0 0 24 24" width="18">
			<circle
				cx="12"
				cy="12"
				fill="none"
				opacity="0.25"
				r={ICON_RADIUS}
				stroke="currentColor"
				strokeWidth="2"
			/>
			<circle
				cx="12"
				cy="12"
				fill="none"
				r={ICON_RADIUS}
				stroke="currentColor"
				strokeDasharray={`${circumference} ${circumference}`}
				strokeDashoffset={circumference * (1 - usedTokens / maxTokens)}
				strokeLinecap="round"
				strokeWidth="2"
				style={{ transformOrigin: "center", transform: "rotate(-90deg)" }}
			/>
		</svg>
	);
};

export type ContextTriggerProps = ComponentProps<typeof Button>;

export const ContextTrigger = ({
	children,
	className,
	...props
}: ContextTriggerProps) => {
	const { usedTokens, maxTokens } = useContextValue();
	return (
		<HoverCardTrigger
			render={
				<Button
					className={cn("gap-1.5", className)}
					type="button"
					variant="ghost"
					size="sm"
					{...props}
				/>
			}
		>
			{children ?? (
				<>
					<span className="font-medium text-muted-foreground">
						{percent.format(usedTokens / maxTokens)}
					</span>
					<ContextIcon />
				</>
			)}
		</HoverCardTrigger>
	);
};

export type ContextContentProps = ComponentProps<typeof HoverCardContent>;

export const ContextContent = ({
	className,
	...props
}: ContextContentProps) => (
	<HoverCardContent
		className={cn("min-w-60 divide-y overflow-hidden p-0", className)}
		{...props}
	/>
);

export const ContextContentHeader = ({
	children,
	className,
	...props
}: ComponentProps<"div">) => {
	const { usedTokens, maxTokens } = useContextValue();
	return (
		<div className={cn("w-full space-y-2 p-3", className)} {...props}>
			{children ?? (
				<>
					<div className="flex items-center justify-between gap-3 text-xs">
						<p>{percent.format(usedTokens / maxTokens)}</p>
						<p className="font-mono text-muted-foreground">
							{compact.format(usedTokens)} / {compact.format(maxTokens)}
						</p>
					</div>
					<Progress value={(usedTokens / maxTokens) * 100} />
				</>
			)}
		</div>
	);
};

export const ContextContentBody = ({
	className,
	...props
}: ComponentProps<"div">) => (
	<div className={cn("w-full space-y-1 p-3", className)} {...props} />
);

export const ContextContentFooter = ({
	className,
	...props
}: ComponentProps<"div">) => (
	<div
		className={cn(
			"flex w-full items-center justify-between gap-3 bg-secondary p-3 text-xs",
			className,
		)}
		{...props}
	/>
);

export type ContextUsageProps = ComponentProps<"div"> & {
	label: ReactNode;
	value: ReactNode;
};

/** One labelled usage row, standing in for the registry's Context{Input,Output}Usage rows. */
export const ContextUsage = ({
	label,
	value,
	className,
	...props
}: ContextUsageProps) => (
	<div
		className={cn("flex items-center justify-between text-xs", className)}
		{...props}
	>
		<span className="text-muted-foreground">{label}</span>
		<span className="tabular-nums">{value}</span>
	</div>
);
