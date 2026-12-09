"use client";

import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import type { ReactElement, ReactNode, SVGProps } from "react";
import { useEffect, useRef } from "react";

import { TOAST_AVOID_ATTRIBUTE, toastLift } from "../lib/toast-lift";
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
	// STRUCTURAL: JavaScript promises can reject with any thrown value.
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
	const outcome = step instanceof Function ? step(input) : step;
	patchToast(id, {
		type: outcome.type ?? fallback,
		title: outcome.title,
		description: outcome.description,
		action: outcome.action ?? null,
	});
}

// STRUCTURAL: Forwards arbitrary promise rejection values to the caller's error handler and Settled result.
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
		// STRUCTURAL: Promise.prototype.then rejection handler receives any thrown value.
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

const LIFT_TRIGGERS = ["resize", "scroll", "transitionend", "animationend"];

function ToastDeck() {
	const showing = ToastPrimitive.useToastManager().toasts.length > 0;
	const viewport = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const deck = viewport.current;
		if (!showing || deck === null) return;
		let frame = 0;
		let layout = "";
		let lift = 0;
		const measure = () => {
			frame = 0;
			const gap = Number.parseFloat(
				getComputedStyle(document.documentElement).fontSize,
			);
			const shift =
				Number.parseFloat(
					getComputedStyle(deck).translate.split(" ")[1] ?? "",
				) || 0;
			const { left, right, bottom: shown } = deck.getBoundingClientRect();
			const bottom = shown - shift;
			const obstacles = Array.from(
				document.querySelectorAll(`[${TOAST_AVOID_ATTRIBUTE}]`),
			)
				.filter(
					(node) => node.closest('[aria-hidden="true"], [inert]') === null,
				)
				.map((node) => node.getBoundingClientRect());
			const boxes = obstacles
				.map((box) => `${box.left},${box.top},${box.right},${box.bottom}`)
				.join(";");
			if (boxes !== layout) {
				layout = boxes;
				schedule();
			}
			const next = toastLift(
				{ left, right, bottom, top: bottom - deck.offsetHeight },
				obstacles,
				gap,
			);
			deck.toggleAttribute("data-rising", next > lift);
			lift = next;
			deck.style.setProperty("--senly-toast-lift", `${lift}px`);
		};
		const schedule = () => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};
		const mutations = new MutationObserver(schedule);
		mutations.observe(document.body, {
			subtree: true,
			childList: true,
			characterData: true,
			attributeFilter: [TOAST_AVOID_ATTRIBUTE],
		});
		const resizes = new ResizeObserver(schedule);
		resizes.observe(deck);
		for (const type of LIFT_TRIGGERS) {
			window.addEventListener(type, schedule, { capture: true, passive: true });
		}
		measure();
		return () => {
			cancelAnimationFrame(frame);
			mutations.disconnect();
			resizes.disconnect();
			for (const type of LIFT_TRIGGERS) {
				window.removeEventListener(type, schedule, { capture: true });
			}
			deck.style.removeProperty("--senly-toast-lift");
			deck.removeAttribute("data-rising");
		};
	}, [showing]);

	return (
		<ToastPrimitive.Viewport
			ref={viewport}
			data-slot="toaster"
			className="senly-toast__viewport"
		>
			<ToastList />
		</ToastPrimitive.Viewport>
	);
}

interface ToasterProps {
	children?: ReactNode;
	limit?: number;
}

function Toaster({ children, limit = 3 }: ToasterProps) {
	return (
		<ToastPrimitive.Provider toastManager={manager} limit={limit}>
			<ToastPrimitive.Portal>
				<ToastDeck />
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
export { TOAST_AVOID_ATTRIBUTE, Toaster, toast };
