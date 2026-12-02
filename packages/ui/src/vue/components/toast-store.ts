import type { ToastUpdateOptions } from "reka-ui";
import { createToastManager } from "reka-ui";
import type { Component } from "vue";

export type ToastType = "success" | "error" | "warning" | "info" | "loading";
export type ToastOutcomeType = Exclude<ToastType, "loading">;
export type ToastKind = ToastType | "neutral";

declare const toastIdBrand: unique symbol;
export type ToastId = string & { readonly [toastIdBrand]: true };

export type ToastNode = string | Component;

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastContent {
	title: ToastNode;
	description?: ToastNode;
	action?: ToastAction;
}

export interface ToastPatch {
	type?: ToastOutcomeType;
	title?: ToastNode;
	description?: ToastNode;
	action?: ToastAction | null;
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

export interface ToastData {
	kind: ToastKind;
	priority: "low" | "high";
	title: ToastNode;
	description?: ToastNode;
}

interface ToastPolicy {
	priority: "low" | "high";
	timeout: number;
}

const TOAST_POLICY: Record<ToastKind, ToastPolicy> = {
	neutral: { priority: "low", timeout: 5000 },
	success: { priority: "low", timeout: 5000 },
	info: { priority: "low", timeout: 5000 },
	warning: { priority: "low", timeout: 8000 },
	error: { priority: "high", timeout: 8000 },
	loading: { priority: "low", timeout: 0 },
};

const ACTION_MIN_TIMEOUT = 8000;

interface ToastRecord {
	kind: ToastKind;
	content: ToastContent;
}

export const manager = createToastManager<ToastData>();

const records = new Map<ToastId, ToastRecord>();
let lastId = 0;

function toOptions(
	id: ToastId,
	record: ToastRecord,
): ToastUpdateOptions<ToastData> {
	const { kind, content } = record;
	const { action } = content;
	const policy = TOAST_POLICY[kind];
	return {
		type: policy.priority === "high" ? "foreground" : "background",
		status: kind === "neutral" ? undefined : kind,
		data: {
			kind,
			priority: policy.priority,
			title: content.title,
			description: content.description,
		},
		duration:
			action === undefined || policy.timeout === 0
				? policy.timeout
				: Math.max(policy.timeout, ACTION_MIN_TIMEOUT),
		actionProps:
			action === undefined
				? undefined
				: {
						label: action.label,
						altText: action.label,
						onClick: action.onClick,
					},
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
	// SAFETY: ids are minted only here, so every string passing this point is a ToastId.
	const id = (slot ?? `senly-toast-${lastId}`) as ToastId;
	const record: ToastRecord = { kind, content };
	records.set(id, record);
	manager.add({ id, ...toOptions(id, record) });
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
	if (next.kind === current.kind) manager.update(id, toOptions(id, next));
	else manager.add({ id, ...toOptions(id, next) });
}

export function dismissToast(id?: ToastId): void {
	for (const [key, record] of records) {
		if (record.kind === "loading" && (id === undefined || id === key))
			records.delete(key);
	}
	manager.close(id);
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
	} catch (error) {
		return fail(id, steps, error);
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
