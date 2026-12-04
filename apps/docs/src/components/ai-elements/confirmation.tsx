"use client";

import { cn } from "@senly/ui/react";
import { Alert, AlertDescription } from "@senly/ui/react/alert";
import { Button } from "@senly/ui/react/button";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	useContext,
} from "react";

import type { ToolApproval, ToolState } from "./types";

type ConfirmationContextValue = { approval: ToolApproval; state: ToolState };

const ConfirmationContext = createContext<ConfirmationContextValue | null>(
	null,
);

const useConfirmation = () => {
	const context = useContext(ConfirmationContext);
	if (!context)
		throw new Error("Confirmation components must be used within Confirmation");
	return context;
};

const RESOLVED: ToolState[] = [
	"approval-responded",
	"output-denied",
	"output-available",
];

export type ConfirmationProps = ComponentProps<typeof Alert> & {
	approval?: ToolApproval;
	state: ToolState;
};

export const Confirmation = ({
	className,
	approval,
	state,
	...props
}: ConfirmationProps) => {
	if (!approval || state === "input-streaming" || state === "input-available")
		return null;
	return (
		<ConfirmationContext.Provider value={{ approval, state }}>
			<Alert className={cn("flex flex-col gap-2", className)} {...props} />
		</ConfirmationContext.Provider>
	);
};

export type ConfirmationTitleProps = ComponentProps<typeof AlertDescription>;

export const ConfirmationTitle = ({
	className,
	...props
}: ConfirmationTitleProps) => (
	<AlertDescription className={cn("inline", className)} {...props} />
);

export const ConfirmationRequest = ({ children }: { children?: ReactNode }) =>
	useConfirmation().state === "approval-requested" ? children : null;

export const ConfirmationAccepted = ({
	children,
}: {
	children?: ReactNode;
}) => {
	const { approval, state } = useConfirmation();
	return approval?.approved && RESOLVED.includes(state) ? children : null;
};

export const ConfirmationRejected = ({
	children,
}: {
	children?: ReactNode;
}) => {
	const { approval, state } = useConfirmation();
	return approval?.approved === false && RESOLVED.includes(state)
		? children
		: null;
};

export type ConfirmationActionsProps = ComponentProps<"div">;

export const ConfirmationActions = ({
	className,
	...props
}: ConfirmationActionsProps) =>
	useConfirmation().state === "approval-requested" ? (
		<div
			className={cn("flex items-center justify-end gap-2 self-end", className)}
			{...props}
		/>
	) : null;

export type ConfirmationActionProps = ComponentProps<typeof Button>;

export const ConfirmationAction = (props: ConfirmationActionProps) => (
	<Button size="sm" type="button" {...props} />
);
