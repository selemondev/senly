"use client";

import { cn } from "@senly/ui";
import type {
	ComponentPropsWithoutRef,
	CSSProperties,
	KeyboardEvent,
	PointerEvent,
	ReactNode,
} from "react";
import { useEffect, useId, useRef, useState } from "react";

type Timer = number | undefined;

type HoldState = "idle" | "holding" | "pending";

export type HoldToConfirmProps = Omit<
	ComponentPropsWithoutRef<"span">,
	"children" | "onClick"
> & {
	label: ReactNode;
	/** Shown while the button is held. Defaults to `label`. */
	holdLabel?: ReactNode;
	/** Runs once the undo window lapses, or straight away when `undoMs` is 0. */
	onConfirm: () => void;
	/** Runs when the person presses Undo during the undo window. */
	onUndo?: () => void;
	tone?: "destructive" | "default";
	/** How long the button must be held. */
	durationMs?: number;
	/** How long Undo stays available after a full hold. 0 skips it. */
	undoMs?: number;
	undoLabel?: ReactNode;
	/** Read to assistive tech so people know to hold rather than click. */
	hint?: string;
	/** Announced when the hold completes. */
	pendingAnnouncement?: string;
	disabled?: boolean;
};

export function HoldToConfirm({
	label,
	holdLabel,
	onConfirm,
	onUndo,
	tone = "default",
	durationMs = 1200,
	undoMs = 4000,
	undoLabel = "Undo",
	hint = "Press and hold to confirm",
	pendingAnnouncement = "Confirmed. Press Undo to take it back.",
	disabled = false,
	className,
	style,
	...props
}: HoldToConfirmProps) {
	const hintId = useId();
	const [state, setState] = useState<HoldState>("idle");
	const holdTimer = useRef<Timer>(undefined);
	const undoTimer = useRef<Timer>(undefined);
	const holdRef = useRef<HTMLButtonElement>(null);
	const undoRef = useRef<HTMLButtonElement>(null);
	const restoreFocus = useRef(false);
	const pending = useRef(false);
	const confirmRef = useRef(onConfirm);
	confirmRef.current = onConfirm;

	const commit = () => {
		pending.current = false;
		confirmRef.current();
	};

	const complete = () => {
		holdTimer.current = undefined;
		restoreFocus.current = document.activeElement === holdRef.current;
		if (undoMs <= 0) {
			setState("idle");
			commit();
			return;
		}
		pending.current = true;
		setState("pending");
		undoTimer.current = window.setTimeout(() => {
			undoTimer.current = undefined;
			setState("idle");
			commit();
		}, undoMs);
	};

	const start = () => {
		if (disabled || state !== "idle" || holdTimer.current) return;
		setState("holding");
		holdTimer.current = window.setTimeout(complete, durationMs);
	};

	const stop = () => {
		if (!holdTimer.current) return;
		clearTimeout(holdTimer.current);
		holdTimer.current = undefined;
		setState("idle");
	};

	const undo = () => {
		clearTimeout(undoTimer.current);
		undoTimer.current = undefined;
		pending.current = false;
		restoreFocus.current = document.activeElement === undoRef.current;
		setState("idle");
		onUndo?.();
	};

	useEffect(() => {
		if (!restoreFocus.current) return;
		restoreFocus.current = false;
		(state === "pending" ? undoRef : holdRef).current?.focus();
	}, [state]);

	// A confirmed hold still counts if the surface goes away mid-window.
	useEffect(
		() => () => {
			clearTimeout(holdTimer.current);
			clearTimeout(undoTimer.current);
			if (pending.current) commit();
		},
		[],
	);

	const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		start();
	};

	const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.key !== " " && event.key !== "Enter") return;
		event.preventDefault();
		if (!event.repeat) start();
	};

	const onKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.key !== " " && event.key !== "Enter") return;
		event.preventDefault();
		stop();
	};

	const held = holdLabel ?? label;
	const holdStyle: CSSProperties & Record<`--${string}`, string> = {
		...style,
		"--senly-hold-ms": `${durationMs}ms`,
		"--senly-hold-undo-ms": `${undoMs}ms`,
	};

	return (
		<span
			{...props}
			className={cn("senly-hold", className)}
			data-state={state}
			data-tone={tone}
			style={holdStyle}
		>
			{state === "pending" ? (
				<button
					ref={undoRef}
					type="button"
					className="senly-hold__undo"
					onClick={undo}
				>
					<span>{undoLabel}</span>
					<span className="senly-hold__timer" aria-hidden="true" />
				</button>
			) : (
				<button
					ref={holdRef}
					type="button"
					className="senly-hold__button"
					disabled={disabled}
					aria-describedby={hintId}
					onPointerDown={onPointerDown}
					onPointerUp={stop}
					onPointerCancel={stop}
					onLostPointerCapture={stop}
					onKeyDown={onKeyDown}
					onKeyUp={onKeyUp}
					onBlur={stop}
					onContextMenu={(event) => event.preventDefault()}
				>
					<span className="senly-hold__label">
						{state === "holding" ? held : label}
					</span>
					<span className="senly-hold__fill" aria-hidden="true">
						<span className="senly-hold__label">{held}</span>
					</span>
				</button>
			)}
			<span id={hintId} className="senly-hold__sr-only">
				{hint}
			</span>
			<span className="senly-hold__sr-only" aria-live="polite">
				{state === "pending" ? pendingAnnouncement : ""}
			</span>
		</span>
	);
}
