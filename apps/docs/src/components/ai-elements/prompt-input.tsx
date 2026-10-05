"use client";

import { cn } from "@senly/ui";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupTextarea,
} from "@senly/ui/input-group";
import {
	CornerDownLeftIcon,
	Loader2Icon,
	SquareIcon,
	XIcon,
} from "lucide-react";
import {
	type ComponentProps,
	type FormEvent,
	type KeyboardEvent,
	useState,
} from "react";

// Text-only subset of the registry's prompt-input: attachments, speech, command menus and the
// action menu are left out, so it needs no file, dropdown or command primitives.

export type ChatStatus = "ready" | "submitted" | "streaming" | "error";

export type PromptInputProps = Omit<ComponentProps<"form">, "onSubmit"> & {
	onSubmit: (
		message: { text: string },
		event: FormEvent<HTMLFormElement>,
	) => void;
};

export const PromptInput = ({
	className,
	onSubmit,
	children,
	...props
}: PromptInputProps) => (
	<form
		className={cn("w-full", className)}
		onSubmit={(event) => {
			event.preventDefault();
			const text =
				new FormData(event.currentTarget).get("message")?.toString() ?? "";
			onSubmit({ text }, event);
		}}
		{...props}
	>
		<InputGroup className="overflow-visible">{children}</InputGroup>
	</form>
);

export type PromptInputBodyProps = ComponentProps<"div">;

export const PromptInputBody = ({
	className,
	...props
}: PromptInputBodyProps) => (
	<div className={cn("contents", className)} {...props} />
);

export type PromptInputTextareaProps = ComponentProps<
	typeof InputGroupTextarea
>;

export const PromptInputTextarea = ({
	className,
	placeholder = "What would you like to know?",
	...props
}: PromptInputTextareaProps) => {
	const [isComposing, setIsComposing] = useState(false);

	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== "Enter" || event.shiftKey) return;
		if (isComposing || event.nativeEvent.isComposing) return;
		event.preventDefault();
		const form = event.currentTarget.form;
		const submit = form?.querySelector<HTMLButtonElement>(
			'button[type="submit"]',
		);
		if (submit?.disabled) return;
		form?.requestSubmit();
	};

	return (
		<InputGroupTextarea
			className={cn("field-sizing-content max-h-48 min-h-10", className)}
			name="message"
			onCompositionEnd={() => setIsComposing(false)}
			onCompositionStart={() => setIsComposing(true)}
			onKeyDown={handleKeyDown}
			placeholder={placeholder}
			{...props}
		/>
	);
};

export type PromptInputFooterProps = Omit<
	ComponentProps<typeof InputGroupAddon>,
	"align"
>;

export const PromptInputFooter = ({
	className,
	...props
}: PromptInputFooterProps) => (
	<InputGroupAddon
		align="block-end"
		className={cn("justify-between gap-1", className)}
		{...props}
	/>
);

export type PromptInputToolsProps = ComponentProps<"div">;

export const PromptInputTools = ({
	className,
	...props
}: PromptInputToolsProps) => (
	<div
		className={cn("flex min-w-0 items-center gap-1", className)}
		{...props}
	/>
);

export type PromptInputSubmitProps = ComponentProps<typeof InputGroupButton> & {
	status?: ChatStatus;
};

const STATUS_ICONS: Record<ChatStatus, typeof CornerDownLeftIcon> = {
	ready: CornerDownLeftIcon,
	submitted: Loader2Icon,
	streaming: SquareIcon,
	error: XIcon,
};

export const PromptInputSubmit = ({
	className,
	variant = "default",
	size = "icon-sm",
	status = "ready",
	children,
	...props
}: PromptInputSubmitProps) => {
	const Icon = STATUS_ICONS[status];
	return (
		<InputGroupButton
			aria-label="Submit"
			className={className}
			size={size}
			type="submit"
			variant={variant}
			{...props}
		>
			{children ?? (
				<Icon
					className={cn("size-4", status === "submitted" && "animate-spin")}
				/>
			)}
		</InputGroupButton>
	);
};
