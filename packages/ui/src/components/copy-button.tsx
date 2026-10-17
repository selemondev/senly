"use client";

import type { MouseEvent, ReactElement, ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { writeClipboard } from "../lib/clipboard";
import { showToast } from "../lib/toast-store";
import type { ButtonProps } from "./button";
import { Button } from "./button";
import { CheckIcon, CopyIcon } from "./icons";

export interface CopyRequest {
	text: string;
	subject: string;
}

export type Copy = (request: CopyRequest) => void;

const COPIED_MS = 1600;

const CLIPBOARD_FIX = "Allow clipboard access for this site, then try again.";

function showCopyFailed(subject: string, slot: string): void {
	showToast(
		"error",
		{ title: `Couldn't copy ${subject}`, description: CLIPBOARD_FIX },
		slot,
	);
}

function useToastSlot(): string {
	return `senly-copy-${useId()}`;
}

export function useCopy(): Copy {
	const slot = useToastSlot();
	return useCallback<Copy>(
		({ text, subject }) => {
			void writeClipboard(text).then((ok) => {
				if (ok) showToast("success", { title: `Copied ${subject}` }, slot);
				else showCopyFailed(subject, slot);
			});
		},
		[slot],
	);
}

function useInlineCopy() {
	const slot = useToastSlot();
	const [copied, setCopied] = useState(false);
	const timer = useRef<number>(undefined);
	const alive = useRef(true);

	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
			window.clearTimeout(timer.current);
		};
	}, []);

	const copy = useCallback<Copy>(
		({ text, subject }) => {
			void writeClipboard(text).then((ok) => {
				if (!ok) showCopyFailed(subject, slot);
				if (!alive.current) return;
				window.clearTimeout(timer.current);
				setCopied(ok);
				if (ok)
					timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
			});
		},
		[slot],
	);

	return { copied, copy };
}

type CopyButtonVariant = Extract<
	ButtonProps["variant"],
	"ghost" | "secondary" | "outline"
>;

export interface CopyButtonProps {
	value: string | (() => string);
	subject: string;
	children?: ReactNode;
	variant?: CopyButtonVariant;
	size?: "xs" | "sm";
	iconPlacement?: "start" | "end";
	className?: string;
	title?: string;
	"aria-label"?: string;
	onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}

export function CopyButton({
	value,
	subject,
	children,
	variant = "ghost",
	size = "xs",
	iconPlacement = "start",
	className,
	title,
	"aria-label": ariaLabel,
	onClick,
}: CopyButtonProps): ReactElement {
	const { copied, copy } = useInlineCopy();
	const labelled =
		children != null &&
		children !== false &&
		children !== true &&
		children !== "";
	const icon = (
		<span
			className="senly-copy-swap"
			data-icon={`inline-${iconPlacement}`}
			aria-hidden="true"
		>
			<CopyIcon className="senly-copy-swap__copy" />
			<CheckIcon className="senly-copy-swap__check" />
		</span>
	);

	return (
		<>
			<Button
				variant={variant}
				size={labelled ? size : `icon-${size}`}
				aria-label={ariaLabel ?? (labelled ? undefined : `Copy ${subject}`)}
				data-copied={copied || undefined}
				className={className}
				title={title}
				onClick={(event) => {
					onClick?.(event);
					if (event.defaultPrevented) return;
					copy({
						text: typeof value === "function" ? value() : value,
						subject,
					});
				}}
			>
				{iconPlacement === "start" ? icon : null}
				{children}
				{iconPlacement === "end" ? icon : null}
			</Button>
			<span role="status" className="senly-copy-button__status">
				{copied ? `Copied ${subject}` : ""}
			</span>
		</>
	);
}
