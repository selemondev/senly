<script lang="ts" module>
	import type { Snippet } from "svelte";

	export interface CopyButtonProps {
		value: string | (() => string);
		subject: string;
		children?: Snippet;
		variant?: "ghost" | "secondary" | "outline";
		size?: "xs" | "sm";
		iconPlacement?: "start" | "end";
		class?: string;
		title?: string;
		"aria-label"?: string;
		onclick?: (event: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
	}
</script>

<script lang="ts">
	import Button from "./button.svelte";
	import { COPIED_MS, showCopyFailed, toastSlot } from "./copy.js";
	import Icon from "./icon.svelte";
	import { writeClipboard } from "../../lib/clipboard.js";

	let {
		value,
		subject,
		children,
		variant = "ghost",
		size = "xs",
		iconPlacement = "start",
		class: className,
		title,
		"aria-label": ariaLabel,
		onclick,
	}: CopyButtonProps = $props();

	const slot = toastSlot();
	let copied = $state(false);
	let alive = true;
	let timer: number | undefined;

	$effect(() => () => {
		alive = false;
		window.clearTimeout(timer);
	});

	function copy(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		onclick?.(event);
		if (event.defaultPrevented) return;
		const text = value instanceof Function ? value() : value;
		void writeClipboard(text).then((ok) => {
			if (!ok) showCopyFailed(subject, slot);
			if (!alive) return;
			window.clearTimeout(timer);
			copied = ok;
			if (ok) timer = window.setTimeout(() => (copied = false), COPIED_MS);
		});
	}
</script>

{#snippet icon()}
	<span
		class="senly-copy-swap"
		data-icon={`inline-${iconPlacement}`}
		aria-hidden="true"
		><Icon name="copy" class="senly-copy-swap__copy" /><Icon
			name="check"
			class="senly-copy-swap__check"
		/></span
	>
{/snippet}

<Button
	{variant}
	size={children ? size : `icon-${size}`}
	aria-label={ariaLabel ?? (children ? undefined : `Copy ${subject}`)}
	data-copied={copied || undefined}
	class={className}
	{title}
	onclick={copy}
>
	{#if iconPlacement === "start"}{@render icon()}{/if}{@render children?.()}{#if iconPlacement === "end"}{@render icon()}{/if}
</Button>
<span role="status" class="senly-copy-button__status"
	>{copied ? `Copied ${subject}` : ""}</span
>
