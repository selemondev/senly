<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	import type { ButtonSize, ButtonVariant } from "./variants.js";
	import Icon from "./icon.svelte";
	import { buttonVariants } from "./variants.js";

	type Props = HTMLButtonAttributes & {
		variant?: ButtonVariant;
		size?: ButtonSize;
		/** Keeps a disabled button in the tab order, marked with aria-disabled, as Base UI's prop does. */
		focusableWhenDisabled?: boolean;
		ref?: HTMLButtonElement | null;
	};

	let {
		class: className,
		variant = "default",
		size = "default",
		type = "button",
		tabindex = 0,
		disabled = false,
		focusableWhenDisabled = false,
		ref = $bindable(null),
		onclick,
		onkeydown,
		onpointerdown,
		children,
		...rest
	}: Props = $props();

	const softDisabled = $derived(Boolean(disabled) && focusableWhenDisabled);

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
	disabled={disabled && !focusableWhenDisabled ? true : undefined}
	aria-disabled={focusableWhenDisabled ? (disabled ? "true" : "false") : undefined}
	data-disabled={disabled ? "" : undefined}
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
