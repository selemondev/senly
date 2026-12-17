import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import type { ToastManagerUpdateOptions } from "@base-ui/react/toast";
import type { ReactNode } from "react";

export type ToastType = "success" | "error" | "warning" | "info" | "loading";
export type ToastOutcomeType = Exclude<ToastType, "loading">;
export type ToastKind = ToastType | "neutral";

declare const toastIdBrand: unique symbol;
export type ToastId = string & { readonly [toastIdBrand]: true };

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastContent {
	title: ReactNode;
	description?: ReactNode;
	action?: ToastAction;
}

export interface ToastPatch {
	type?: ToastOutcomeType;
	title?: ReactNode;
	description?: ReactNode;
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

interface ToastRecord {
	kind: ToastKind;
	content: ToastContent;
}

export const manager = ToastPrimitive.createToastManager();

const records = new Map<ToastId, ToastRecord>();
let lastId = 0;

function toOptions(
	id: ToastId,
	record: ToastRecord,
): ToastManagerUpdateOptions<object> {
	const { kind, content } = record;
	const { action } = content;
	const policy = TOAST_POLICY[kind];
	return {
		type: kind === "neutral" ? undefined : kind,
		title: content.title,
		description: content.description,
		priority: policy.priority,
		timeout:
			action === undefined || policy.timeout === 0
				? policy.timeout
				: Math.max(policy.timeout, ACTION_MIN_TIMEOUT),
		actionProps:
			action === undefined
				? undefined
				: {
						children: action.label,
						onClick: () => {
							action.onClick();
							manager.close(id);
						},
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
	// SAFETY: Brand constructor — ToastId is an opaque string created only by showToast.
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
