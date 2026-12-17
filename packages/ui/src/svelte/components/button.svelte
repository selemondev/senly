<script lang="ts" module>
	import type { HTMLButtonAttributes } from "svelte/elements";

	import type { ButtonSize, ButtonVariant } from "./variants.js";

	export type ButtonProps = HTMLButtonAttributes & {
		variant?: ButtonVariant;
		size?: ButtonSize;
		/** Shows the spinner, marks the button busy and blocks presses while keeping focus. */
		pending?: boolean;
		/** Keeps a disabled button in the tab order, marked with `aria-disabled`. */
		focusableWhenDisabled?: boolean;
		ref?: HTMLButtonElement | null;
	};
</script>

<script lang="ts">
	import Icon from "./icon.svelte";
	import { buttonVariants } from "./variants.js";

	let {
		class: className,
		variant = "default",
		size = "default",
		type = "button",
		tabindex = 0,
		disabled = false,
		pending = false,
		focusableWhenDisabled = false,
		ref = $bindable(null),
		onclick,
		onkeydown,
		onpointerdown,
		"aria-busy": ariaBusy,
		children,
		...rest
	}: ButtonProps = $props();

	const blocked = $derived(Boolean(disabled) || pending);
	const focusable = $derived(pending || focusableWhenDisabled);
	const softDisabled = $derived(blocked && focusable);

	function blockClick(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (softDisabled) {
			event.preventDefault();
			return;
		}
		onclick?.(event);
	}

	function blockPointerDown(
		event: PointerEvent & { currentTarget: HTMLButtonElement },
	) {
		if (softDisabled) {
			event.preventDefault();
			return;
		}
		onpointerdown?.(event);
	}

	function blockKeyDown(
		event: KeyboardEvent & { currentTarget: HTMLButtonElement },
	) {
		if (softDisabled && event.key !== "Tab") {
			event.preventDefault();
			return;
		}
		onkeydown?.(event);
	}
</script>

<button
	bind:this={ref}
	{type}
	{tabindex}
	disabled={blocked && !focusable ? true : undefined}
	aria-disabled={focusable ? (blocked ? "true" : "false") : undefined}
	aria-busy={pending || ariaBusy || undefined}
	data-disabled={blocked ? "" : undefined}
	data-pending={pending ? "true" : undefined}
	data-slot="button"
	data-variant={variant}
	data-size={size}
	class={buttonVariants({ variant, size, class: className })}
	onclick={blockClick}
	onpointerdown={blockPointerDown}
	onkeydown={blockKeyDown}
	{...rest}
>
	{@render children?.()}<span data-slot="button-spinner" aria-hidden="true"
		><Icon name="spinner" /></span
	>
</button>
