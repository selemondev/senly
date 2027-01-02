"use client";

import { portalConfirmationFallback } from "@senly/billing-core";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/react/alert-dialog";
import { Button } from "@senly/ui/react/button";
import { useEffect, useRef, useState } from "react";

export function PortalConfirmation({
	label,
	target,
	description,
	dismiss,
	disabled,
	busy,
	onConfirm,
}: {
	label: string;
	target: string;
	description: string;
	dismiss: string;
	disabled?: boolean;
	busy?: boolean;
	onConfirm: () => void;
}) {
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const keep = useRef<HTMLButtonElement>(null);
	const restore = useRef<(() => void) | undefined>(undefined);
	useEffect(() => () => restore.current?.(), []);
	return (
		<>
			<Button
				ref={trigger}
				size="sm"
				variant="destructive-outline"
				aria-haspopup="dialog"
				focusableWhenDisabled
				disabled={disabled}
				aria-busy={busy || undefined}
				onClick={() => setOpen(true)}
			>
				{label}
			</Button>
			<AlertDialog open={open} onOpenChange={setOpen}>
				<AlertDialogContent initialFocus={keep} finalFocus={trigger}>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{label} · {target}
						</AlertDialogTitle>
						<AlertDialogDescription>{description}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<Button
							ref={keep}
							size="sm"
							variant="outline"
							onClick={() => setOpen(false)}
						>
							{dismiss}
						</Button>
						<Button
							size="sm"
							variant="destructive"
							disabled={disabled}
							onClick={() => {
								if (!open || disabled) return;
								restore.current = portalConfirmationFallback(trigger.current);
								setOpen(false);
								onConfirm();
							}}
						>
							{label}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
