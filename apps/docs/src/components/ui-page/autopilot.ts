import type { ScreenId } from "./copy";

/** One cursor move on a live screen: click a control, type into a field, or just point at it. */
export interface AutopilotStep {
	/** Accessible name, or the start of it, of a button, link or field inside the panel. */
	target: string;
	action: "click" | "type" | "point";
	text?: string;
	/** Skips the step while a control with this name is already visible. */
	unless?: string;
	/** The target is an option of an open dropdown, which renders outside the panel. */
	option?: boolean;
	/** Pause after the action, so the result can be read. */
	after: number;
}

export const SCRIPTS: Record<ScreenId, readonly AutopilotStep[]> = {
	checkout: [
		{ target: "Remove discount LAUNCH20", action: "click", after: 700 },
		{
			target: "Add discount code",
			action: "click",
			unless: "Discount code",
			after: 400,
		},
		{ target: "Discount code", action: "type", text: "LAUNCH20", after: 300 },
		{ target: "Apply", action: "click", after: 1200 },
		{ target: "Airtel Money", action: "click", after: 500 },
		{ target: "M-Pesa", action: "click", option: true, after: 800 },
		{
			target: "07XX XXX XXX",
			action: "type",
			text: "0712 345 678",
			after: 400,
		},
		{ target: "Subscribe", action: "click", after: 2200 },
	],
	pricing: [
		{ target: "Monthly", action: "click", after: 1200 },
		{ target: "Yearly", action: "click", after: 1200 },
		{ target: "Get started", action: "point", after: 1500 },
	],
	portal: [
		{ target: "Overview", action: "click", after: 1100 },
		{ target: "Invoices", action: "click", after: 1300 },
		{ target: "Payment methods", action: "click", after: 900 },
		{ target: "Make default", action: "click", after: 1500 },
	],
	invoices: [
		{ target: "View invoice ACME-0042", action: "click", after: 1300 },
		{ target: "View invoice ACME-0040", action: "click", after: 1300 },
		{ target: "View invoice ACME-0041", action: "click", after: 900 },
		{ target: "Pay invoice", action: "point", after: 1500 },
	],
	usage: [
		{ target: "7 days", action: "click", after: 1600 },
		{ target: "30 days", action: "click", after: 1600 },
		{ target: "Upgrade plan", action: "point", after: 1200 },
	],
};

const MOVE_MS = 650;
const PRESS_MS = 140;
const KEY_MS = 55;
const SCROLL_MS = 450;
/** Keeps a target this far from the panel's top and bottom edges. */
const EDGE = 32;

function sleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();
		const timer = window.setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				window.clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
	});
}

function accessibleName(element: HTMLElement) {
	return (
		element.getAttribute("aria-label") ??
		element.getAttribute("placeholder") ??
		element.textContent ??
		""
	).trim();
}

function findTarget(panel: HTMLElement, name: string, option = false) {
	const controls = option
		? document.querySelectorAll<HTMLElement>("[role=option]")
		: panel.querySelectorAll<HTMLElement>("button, a, input, [role=button]");
	for (const control of controls) {
		if (!control.offsetParent) continue;
		if (accessibleName(control).startsWith(name)) return control;
	}
	return null;
}

/** React tracks input values itself, so typing goes through the native setter plus an input event. */
function setValue(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function bringIntoView(
	panel: HTMLElement,
	target: HTMLElement,
	signal: AbortSignal,
) {
	const box = panel.getBoundingClientRect();
	const rect = target.getBoundingClientRect();
	if (rect.top >= box.top + EDGE && rect.bottom <= box.bottom - EDGE) return;
	panel.scrollBy({
		top: rect.top - box.top - box.height / 2 + rect.height / 2,
		behavior: "smooth",
	});
	await sleep(SCROLL_MS, signal);
}

export interface AutopilotParts {
	stage: HTMLElement;
	panel: HTMLElement;
	cursor: HTMLElement;
	onStep: (completed: number) => void;
}

/** Plays a script against the live screen; resolves early and quietly once the signal aborts. */
export async function runAutopilot(
	steps: readonly AutopilotStep[],
	{ stage, panel, cursor, onStep }: AutopilotParts,
	signal: AbortSignal,
) {
	for (const [index, step] of steps.entries()) {
		if (signal.aborted) return;
		const target =
			step.unless && findTarget(panel, step.unless)
				? null
				: findTarget(panel, step.target, step.option);
		if (!target) {
			onStep(index + 1);
			continue;
		}
		if (!step.option) await bringIntoView(panel, target, signal);
		if (signal.aborted) return;
		const area = stage.getBoundingClientRect();
		const rect = target.getBoundingClientRect();
		const x = rect.left - area.left + Math.min(rect.width / 2, 48);
		const y = rect.top - area.top + rect.height / 2;
		cursor.style.transform = `translate(${x}px, ${y}px)`;
		await sleep(MOVE_MS, signal);
		if (signal.aborted) return;
		if (step.action === "click") {
			cursor.dataset.press = "";
			await sleep(PRESS_MS, signal);
			delete cursor.dataset.press;
			if (signal.aborted) return;
			// A mouse press on the panel first: checkout listens for pointerdown to forget that focus sat in
			// the discount row, so applying or removing a code doesn't pull focus into the new row. Pressed
			// on the panel, not the control, so menus that open on press don't toggle shut on the click
			// that follows.
			panel.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			target.click();
		} else if (step.action === "type" && target instanceof HTMLInputElement) {
			// A mouse press first, as a visitor's click would bring, so checkout's pointerdown listener
			// sees whether the press landed inside the discount row.
			target.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			target.focus({ preventScroll: true });
			setValue(target, "");
			for (const character of step.text ?? "") {
				await sleep(KEY_MS, signal);
				if (signal.aborted) return;
				setValue(target, target.value + character);
			}
		}
		onStep(index + 1);
		await sleep(step.after, signal);
	}
}
