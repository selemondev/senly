import type { Snippet } from "svelte";

export type ToastType = "success" | "error" | "warning" | "info" | "loading";
export type ToastOutcomeType = Exclude<ToastType, "loading">;
export type ToastKind = ToastType | "neutral";
export type ToastSwipeDirection = "down" | "right";

declare const toastIdBrand: unique symbol;
export type ToastId = string & { readonly [toastIdBrand]: true };

export type ToastText = string | Snippet;

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastContent {
	title: ToastText;
	description?: ToastText;
	action?: ToastAction;
}

export interface ToastPatch {
	type?: ToastOutcomeType;
	title?: ToastText;
	description?: ToastText;
	action?: ToastAction | null;
}

interface ToastPolicy {
	priority: "low" | "high";
	timeout: number;
}

export const TOAST_POLICY: Record<ToastKind, ToastPolicy> = {
	neutral: { priority: "low", timeout: 5000 },
	success: { priority: "low", timeout: 5000 },
	info: { priority: "low", timeout: 5000 },
	warning: { priority: "low", timeout: 8000 },
	error: { priority: "high", timeout: 8000 },
	loading: { priority: "low", timeout: 0 },
};

const ACTION_MIN_TIMEOUT = 8000;

export interface ToastItem {
	id: ToastId;
	type: ToastType | undefined;
	content: ToastContent;
	priority: "low" | "high";
	transition: "starting" | "ending" | undefined;
	limited: boolean;
	height: number;
	swipeDirection: ToastSwipeDirection | undefined;
	onRemove: () => void;
}

interface Timer {
	handle: ReturnType<typeof setTimeout> | undefined;
	start: number;
	delay: number;
	remaining: number;
}

interface ToastRecord {
	kind: ToastKind;
	content: ToastContent;
}

export function isFocusVisible(element: Element | null): boolean {
	if (element === null) return false;
	try {
		return element.matches(":focus-visible");
	} catch {
		return true;
	}
}

class ToastDeckState {
	toasts = $state<ToastItem[]>([]);
	hovering = $state(false);
	focused = $state(false);
	windowFocused = $state(true);
	viewport = $state<HTMLElement | null>(null);
	limit = $state(3);
	expanded = $derived(this.hovering || this.focused);
	prevFocus: HTMLElement | null = null;
	leavePending = false;
	readonly #timers = new Map<ToastId, Timer>();
	readonly #elements = new Map<ToastId, HTMLElement>();
	#paused = false;

	get #holding(): boolean {
		return this.hovering || this.focused || !this.windowFocused;
	}

	add(
		id: ToastId,
		options: Omit<
			ToastItem,
			"id" | "transition" | "limited" | "height" | "swipeDirection"
		>,
		timeout: number,
	): void {
		const existing = this.toasts.find((item) => item.id === id);
		if (existing?.transition === "ending") {
			this.remove(id, true);
		} else if (existing !== undefined) {
			this.update(id, options, timeout, true);
			return;
		}
		this.toasts = this.#applyLimit([
			{
				...options,
				id,
				transition: "starting",
				limited: false,
				height: 0,
				swipeDirection: undefined,
			},
			...this.toasts,
		]);
		if (options.type !== "loading" && timeout > 0) this.#schedule(id, timeout);
		if (this.#holding) this.pause();
	}

	update(
		id: ToastId,
		options: Partial<Omit<ToastItem, "id">>,
		timeout: number,
		resetTimer = false,
	): void {
		const previous = this.toasts.find((item) => item.id === id);
		if (previous === undefined || previous.transition === "ending") return;
		const next: ToastItem = { ...previous, ...options };
		this.toasts = this.toasts.map((item) => (item.id === id ? next : item));
		const shouldTime = next.type !== "loading" && timeout > 0;
		const timer = this.#timers.get(id);
		if (!shouldTime) {
			if (timer !== undefined) this.#clear(id);
			return;
		}
		if (
			timer === undefined ||
			timer.delay !== timeout ||
			previous.type === "loading" ||
			resetTimer
		) {
			this.#clear(id);
			this.#schedule(id, timeout);
			if (this.#holding) this.pause();
		}
	}

	measure(id: ToastId, height: number): void {
		const item = this.toasts.find((toast) => toast.id === id);
		if (item === undefined || item.transition === "ending") return;
		if (item.height === height) return;
		this.toasts = this.toasts.map((toast) =>
			toast.id === id ? { ...toast, height } : toast,
		);
	}

	settle(id: ToastId): void {
		this.toasts = this.toasts.map((toast) =>
			toast.id === id && toast.transition === "starting"
				? { ...toast, transition: undefined }
				: toast,
		);
	}

	register(id: ToastId, element: HTMLElement | null): void {
		if (element === null) this.#elements.delete(id);
		else this.#elements.set(id, element);
	}

	close(id?: ToastId, swipeDirection?: ToastSwipeDirection): void {
		if (id === undefined) {
			for (const timer of this.#timers.values()) clearTimeout(timer.handle);
			this.#timers.clear();
			this.#paused = false;
		} else {
			if (!this.toasts.some((item) => item.id === id)) return;
			this.#clear(id);
		}
		const toasts = this.#applyLimit(
			this.toasts.map((item) =>
				id === undefined || item.id === id
					? {
							...item,
							transition: "ending" as const,
							height: 0,
							swipeDirection: item.id === id ? swipeDirection : undefined,
						}
					: item,
			),
		);
		this.toasts = toasts;
		if (toasts.every((item) => item.transition === "ending")) {
			this.hovering = false;
			this.focused = false;
		}
		this.#moveFocus(id);
	}

	remove(id: ToastId, skipOnRemove = false): void {
		const item = this.toasts.find((toast) => toast.id === id);
		if (item === undefined) return;
		if (!skipOnRemove) item.onRemove();
		this.toasts = this.toasts.filter((toast) => toast.id !== id);
		if (this.toasts.length === 0) {
			this.hovering = false;
			this.focused = false;
		}
		this.flushLeave();
	}

	setLimit(limit: number): void {
		if (this.limit === limit) return;
		this.limit = limit;
		this.toasts = this.#applyLimit(this.toasts);
	}

	enter(): void {
		this.pause();
		this.hovering = true;
		this.leavePending = false;
	}

	leave(): void {
		this.leavePending = true;
		this.flushLeave();
	}

	flushLeave(): void {
		if (!this.leavePending) return;
		if (this.toasts.some((item) => item.transition === "ending")) return;
		this.hovering = false;
		if (!this.#holding) this.resume();
		this.leavePending = false;
	}

	focusIn(): void {
		if (this.focused) return;
		if (isFocusVisible(this.viewport?.ownerDocument.activeElement ?? null)) {
			this.focused = true;
			this.pause();
		}
	}

	focusOut(next: EventTarget | null): void {
		if (!this.focused) return;
		if (next instanceof Node && this.viewport?.contains(next)) return;
		this.focused = false;
		if (!this.#holding) this.resume();
	}

	windowBlur(): void {
		this.windowFocused = false;
		this.pause();
	}

	windowFocus(target: EventTarget | null): void {
		const active = this.viewport?.ownerDocument.activeElement ?? null;
		if (
			!(target instanceof Node) ||
			!this.viewport?.contains(target) ||
			!isFocusVisible(active)
		) {
			this.resume();
		}
		setTimeout(() => {
			this.windowFocused = true;
		}, 0);
	}

	focusViewport(): void {
		const active = this.viewport?.ownerDocument.activeElement;
		this.prevFocus = active instanceof HTMLElement ? active : null;
		this.viewport?.focus({ preventScroll: true });
		this.pause();
		this.focused = true;
	}

	restoreFocus(): void {
		this.prevFocus?.focus({ preventScroll: true });
	}

	pause(): void {
		if (this.#paused) return;
		this.#paused = true;
		const now = Date.now();
		for (const timer of this.#timers.values()) {
			if (timer.handle === undefined) continue;
			clearTimeout(timer.handle);
			timer.handle = undefined;
			timer.remaining = Math.max(timer.remaining - (now - timer.start), 0);
		}
	}

	resume(): void {
		if (!this.#paused) return;
		this.#paused = false;
		for (const [id, timer] of this.#timers) {
			timer.remaining = timer.remaining > 0 ? timer.remaining : timer.delay;
			timer.start = Date.now();
			timer.handle = setTimeout(() => this.#fire(id), timer.remaining);
		}
	}

	#schedule(id: ToastId, delay: number): void {
		const running = !this.#holding;
		this.#timers.set(id, {
			handle: running ? setTimeout(() => this.#fire(id), delay) : undefined,
			start: Date.now(),
			delay,
			remaining: delay,
		});
	}

	#fire(id: ToastId): void {
		this.#timers.delete(id);
		if (this.#timers.size === 0) this.#paused = false;
		this.close(id);
	}

	#clear(id: ToastId): void {
		clearTimeout(this.#timers.get(id)?.handle);
		this.#timers.delete(id);
		if (this.#timers.size === 0) this.#paused = false;
	}

	#applyLimit(toasts: ToastItem[]): ToastItem[] {
		let active = 0;
		return toasts.map((item) => {
			if (item.transition === "ending") return item;
			const limited = active >= this.limit;
			active += 1;
			return item.limited === limited ? item : { ...item, limited };
		});
	}

	#moveFocus(id: ToastId | undefined): void {
		const viewport = this.viewport;
		const active = viewport?.ownerDocument.activeElement ?? null;
		if (
			!viewport ||
			!active ||
			!viewport.contains(active) ||
			!isFocusVisible(active)
		) {
			return;
		}
		if (id === undefined) {
			this.restoreFocus();
			return;
		}
		const index = this.toasts.findIndex((item) => item.id === id);
		const open = (item: ToastItem | undefined) =>
			item !== undefined && item.transition !== "ending";
		const next =
			this.toasts.slice(index + 1).find(open) ??
			this.toasts.slice(0, Math.max(index, 0)).reverse().find(open);
		const element =
			next === undefined ? undefined : this.#elements.get(next.id);
		if (element === undefined) this.restoreFocus();
		else element.focus();
	}
}

export const deck = new ToastDeckState();

const records = new Map<ToastId, ToastRecord>();
let lastId = 0;

function timeoutFor(record: ToastRecord): number {
	const policy = TOAST_POLICY[record.kind];
	return record.content.action === undefined || policy.timeout === 0
		? policy.timeout
		: Math.max(policy.timeout, ACTION_MIN_TIMEOUT);
}

function toOptions(id: ToastId, record: ToastRecord) {
	const { kind } = record;
	return {
		type: kind === "neutral" ? undefined : kind,
		content: record.content,
		priority: TOAST_POLICY[kind].priority,
		onRemove: () => {
			if (kind !== "loading" && records.get(id) === record) records.delete(id);
		},
	};
}

export function showToast(
	kind: ToastKind,
	content: ToastContent,
	slot?: string,
): ToastId {
	lastId += 1;
	// SAFETY: a slot name or a counter-derived id is the only source of toast ids, so the brand holds.
	const id = (slot ?? `senly-toast-${lastId}`) as ToastId;
	const record: ToastRecord = { kind, content };
	records.set(id, record);
	deck.add(id, toOptions(id, record), timeoutFor(record));
	return id;
}

export function patchToast(id: ToastId, patch: ToastPatch): void {
	const current = records.get(id);
	if (current === undefined) return;
	const { type, action, ...text } = patch;
	const next: ToastRecord = {
		kind: type ?? current.kind,
		content: {
			...current.content,
			...text,
			action: action === null ? undefined : (action ?? current.content.action),
		},
	};
	records.set(id, next);
	if (next.kind === current.kind) {
		deck.update(id, toOptions(id, next), timeoutFor(next), true);
	} else {
		deck.add(id, toOptions(id, next), timeoutFor(next));
	}
}

export function dismissToast(id?: ToastId): void {
	for (const [key, record] of records) {
		if (record.kind === "loading" && (id === undefined || id === key))
			records.delete(key);
	}
	deck.close(id);
}

export interface ToastOutcome extends ToastContent {
	type?: ToastOutcomeType;
}

export interface ToastPromiseSteps<Value> {
	loading: ToastContent;
	success: ToastOutcome | ((value: Value) => ToastOutcome);
	error: ToastOutcome | ((cause: unknown) => ToastOutcome);
}

export type Settled<Value> =
	| { ok: true; value: Value }
	| { ok: false; error: unknown };

export interface Toast {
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

function fail<Value>(
	id: ToastId,
	steps: ToastPromiseSteps<Value>,
	cause: unknown,
): Settled<Value> {
	try {
		showOutcome(id, steps.error, cause, "error");
	} catch {
		dismissToast(id);
	}
	return { ok: false, error: cause };
}

async function settle<Value>(
	work: Promise<Value>,
	steps: ToastPromiseSteps<Value>,
): Promise<Settled<Value>> {
	const id = showToast("loading", steps.loading);
	const settled = await work.then(
		(value): Settled<Value> => ({ ok: true, value }),
		(cause: unknown): Settled<Value> => ({ ok: false, error: cause }),
	);
	if (!settled.ok) return fail(id, steps, settled.error);
	try {
		showOutcome(id, steps.success, settled.value, "success");
		return settled;
	} catch (cause) {
		return fail(id, steps, cause);
	}
}

export const toast: Toast = Object.assign(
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
