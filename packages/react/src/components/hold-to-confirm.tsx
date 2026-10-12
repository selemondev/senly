"use client";

import {
	createHoldToConfirm,
	HOLD_DEFAULTS,
	type HoldState,
	type HoldToConfirmMachine,
} from "@senly/billing-core";
import { cn } from "@senly/ui";
import type {
	ComponentPropsWithoutRef,
	CSSProperties,
	KeyboardEvent,
	PointerEvent,
	ReactNode,
} from "react";
import { useEffect, useId, useRef, useState } from "react";

export type HoldToConfirmProps = Omit<
	ComponentPropsWithoutRef<"span">,
	"children" | "onClick"
> & {
	label: ReactNode;
	holdLabel?: ReactNode;
	onConfirm: () => void;
	onUndo?: () => void;
	tone?: "destructive" | "default";
	durationMs?: number;
	undoMs?: number;
	undoLabel?: ReactNode;
	/** Read to assistive tech so people know to hold rather than click. */
	hint?: string;
	pendingAnnouncement?: string;
	disabled?: boolean;
};

export function HoldToConfirm({
	label,
	holdLabel,
	onConfirm,
	onUndo,
	tone = "default",
	durationMs = HOLD_DEFAULTS.durationMs,
	undoMs = HOLD_DEFAULTS.undoMs,
	undoLabel = HOLD_DEFAULTS.undoLabel,
	hint = HOLD_DEFAULTS.hint,
	pendingAnnouncement = HOLD_DEFAULTS.pendingAnnouncement,
	disabled = false,
	className,
	style,
	...props
}: HoldToConfirmProps) {
	const hintId = useId();
	const [state, setState] = useState<HoldState>("idle");
	const holdRef = useRef<HTMLButtonElement>(null);
	const undoRef = useRef<HTMLButtonElement>(null);
	const restoreFocus = useRef(false);
	const machineRef = useRef<HoldToConfirmMachine | null>(null);
	machineRef.current ??= createHoldToConfirm({
		durationMs,
		undoMs,
		onConfirm,
		onUndo,
		onChange: (next) => {
			if (next === "pending")
				restoreFocus.current = document.activeElement === holdRef.current;
			setState(next);
		},
	});
	const machine = machineRef.current;
	machine.configure({ durationMs, undoMs, onConfirm, onUndo });

	const start = () => {
		if (!disabled) machine.start();
	};

	const stop = () => machine.stop();

	const undo = () => {
		restoreFocus.current = document.activeElement === undoRef.current;
		machine.undo();
	};

	useEffect(() => {
		if (!restoreFocus.current) return;
		restoreFocus.current = false;
		(state === "pending" ? undoRef : holdRef).current?.focus();
	}, [state]);

	// A confirmed hold still counts if the surface goes away mid-window.
	useEffect(() => () => machine.destroy(), [machine]);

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
	// Both buttons size to the widest label, so holding and the undo swap never move neighbours.
	const sizer = (
		<span className="senly-hold__sizer" aria-hidden="true">
			<span>{label}</span>
			<span>{held}</span>
			<span>{undoLabel}</span>
		</span>
	);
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
					key="undo"
					ref={undoRef}
					type="button"
					className="senly-hold__undo"
					onClick={undo}
				>
					<span className="senly-hold__label">{undoLabel}</span>
					{sizer}
					<span className="senly-hold__timer" aria-hidden="true" />
				</button>
			) : (
				<button
					key="hold"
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
					{sizer}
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
