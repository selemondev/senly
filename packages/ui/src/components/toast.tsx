"use client";

import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import type { ReactElement, ReactNode, SVGProps } from "react";

import {
	dismissToast,
	manager,
	patchToast,
	showToast,
} from "../lib/toast-store";
import type {
	ToastAction,
	ToastContent,
	ToastId,
	ToastOutcomeType,
	ToastPatch,
	ToastType,
} from "../lib/toast-store";
import { Button } from "./button";
import {
	ErrorIcon,
	InfoIcon,
	SpinnerIcon,
	SuccessIcon,
	WarningIcon,
	XIcon,
} from "./icons";

interface ToastOutcome extends ToastContent {
	type?: ToastOutcomeType;
}

interface ToastPromiseSteps<Value> {
	loading: ToastContent;
	success: ToastOutcome | ((value: Value) => ToastOutcome);
	error: ToastOutcome | ((error: unknown) => ToastOutcome);
}

type Settled<Value> =
	| { ok: true; value: Value }
	| { ok: false; error: unknown };

interface Toast {
	(content: ToastContent): ToastId;
	success(content: ToastContent): ToastId;
	error(content: ToastContent): ToastId;
	warning(content: ToastContent): ToastId;
	info(content: ToastContent): ToastId;
	loading(content: ToastContent): ToastId;
	promise<Value>(
		work: Promise<Value>,
		steps: ToastPromiseSteps<Value>,
	): Promise<Settled<Value>>;
	update(id: ToastId, patch: ToastPatch): void;
	dismiss(id?: ToastId): void;
}

function showOutcome<Input>(
	id: ToastId,
	step: ToastOutcome | ((input: Input) => ToastOutcome),
	input: Input,
	fallback: ToastOutcomeType,
): void {
	const outcome = typeof step === "function" ? step(input) : step;
	patchToast(id, {
		type: outcome.type ?? fallback,
		title: outcome.title,
		description: outcome.description,
		action: outcome.action ?? null,
	});
}

function fail<Value>(
	id: ToastId,
	steps: ToastPromiseSteps<Value>,
	error: unknown,
): Settled<Value> {
	try {
		showOutcome(id, steps.error, error, "error");
	} catch {
		dismissToast(id);
	}
	return { ok: false, error };
}

async function settle<Value>(
	work: Promise<Value>,
	steps: ToastPromiseSteps<Value>,
): Promise<Settled<Value>> {
	const id = showToast("loading", steps.loading);
	const settled = await work.then(
		(value): Settled<Value> => ({ ok: true, value }),
		(error: unknown): Settled<Value> => ({ ok: false, error }),
	);
	if (!settled.ok) return fail(id, steps, settled.error);
	try {
		showOutcome(id, steps.success, settled.value, "success");
		return settled;
	} catch (error: unknown) {
		return fail(id, steps, error);
	}
}

const toast: Toast = Object.assign(
	(content: ToastContent) => showToast("neutral", content),
	{
		success: (content: ToastContent) => showToast("success", content),
		error: (content: ToastContent) => showToast("error", content),
		warning: (content: ToastContent) => showToast("warning", content),
		info: (content: ToastContent) => showToast("info", content),
		loading: (content: ToastContent) => showToast("loading", content),
		promise: settle,
		update: patchToast,
		dismiss: dismissToast,
	},
);

const STATUS_ICONS: Record<
	ToastType,
	(props: SVGProps<SVGSVGElement>) => ReactElement
> = {
	success: SuccessIcon,
	error: ErrorIcon,
	warning: WarningIcon,
	info: InfoIcon,
	loading: SpinnerIcon,
};

function isToastType(value: string | undefined): value is ToastType {
	return value !== undefined && Object.hasOwn(STATUS_ICONS, value);
}

function ToastList() {
	const { toasts } = ToastPrimitive.useToastManager();
	return toasts.map((item) => {
		const Icon = isToastType(item.type) ? STATUS_ICONS[item.type] : null;
		return (
			<ToastPrimitive.Root
				key={item.id}
				toast={item}
				swipeDirection={["down", "right"]}
				data-slot="toast"
				className="senly-toast"
			>
				<ToastPrimitive.Content className="senly-toast__content">
					{Icon === null ? null : (
						<Icon data-slot="toast-icon" className="senly-toast__icon" />
					)}
					<div className="senly-toast__body">
						<ToastPrimitive.Title className="senly-toast__title" />
						<ToastPrimitive.Description className="senly-toast__description" />
						<ToastPrimitive.Action
							className="senly-toast__action"
							render={<Button variant="outline" size="xs" />}
						/>
					</div>
					<ToastPrimitive.Close
						className="senly-toast__close"
						aria-label="Close notification"
						title="Close notification"
					>
						<XIcon />
					</ToastPrimitive.Close>
				</ToastPrimitive.Content>
			</ToastPrimitive.Root>
		);
	});
}

interface ToasterProps {
	children?: ReactNode;
	limit?: number;
}

function Toaster({ children, limit = 3 }: ToasterProps) {
	return (
		<ToastPrimitive.Provider toastManager={manager} limit={limit}>
			<ToastPrimitive.Portal>
				<ToastPrimitive.Viewport
					data-slot="toaster"
					className="senly-toast__viewport"
				>
					<ToastList />
				</ToastPrimitive.Viewport>
			</ToastPrimitive.Portal>
			{children}
		</ToastPrimitive.Provider>
	);
}

export type {
	Settled,
	Toast,
	ToastAction,
	ToastContent,
	ToastId,
	ToastOutcome,
	ToastOutcomeType,
	ToastPatch,
	ToasterProps,
	ToastPromiseSteps,
	ToastType,
};
export { Toaster, toast };
