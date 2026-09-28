"use client";

import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import type { ComponentPropsWithoutRef } from "react";

import { Button } from "./button";

const toastManager = ToastPrimitive.createToastManager();

type ToastOptions = Parameters<typeof toastManager.add>[0];

function toast(options: ToastOptions) {
	return toastManager.add(options);
}

function XIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M12 4 4 12M4 4l8 8"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function ToastList() {
	const manager = ToastPrimitive.useToastManager();
	return manager.toasts.map((item) => (
		<ToastPrimitive.Root
			key={item.id}
			toast={item}
			data-slot="toast"
			className="senly-toast"
		>
			<div className="senly-toast__body">
				<ToastPrimitive.Title className="senly-toast__title" />
				<ToastPrimitive.Description className="senly-toast__description" />
				<ToastPrimitive.Action
					className="senly-toast__action"
					render={<Button variant="outline" size="xs" />}
				/>
			</div>
			<ToastPrimitive.Close className="senly-toast__close" aria-label="Close">
				<XIcon />
			</ToastPrimitive.Close>
		</ToastPrimitive.Root>
	));
}

type ToasterProps = ComponentPropsWithoutRef<typeof ToastPrimitive.Provider>;

function Toaster({ children, ...props }: ToasterProps) {
	return (
		<ToastPrimitive.Provider toastManager={toastManager} {...props}>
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

export type { ToasterProps, ToastOptions };
export { Toaster, toast, toastManager };
