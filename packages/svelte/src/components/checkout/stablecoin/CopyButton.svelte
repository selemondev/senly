<script lang="ts" module>
	const COPIED_MS = 1600;
</script>

<script lang="ts">
	type Props = {
		value: string;
		label: string;
		copiedLabel: string;
		variant?: "icon" | "block";
		id?: string;
		accessibleName?: string;
	};

	let { value, label, copiedLabel, variant = "icon", id, accessibleName }: Props = $props();
	let copies = $state(0);
	let copied = $state(false);

	$effect(() => {
		if (copies === 0) return;
		copied = true;
		const timer = window.setTimeout(() => (copied = false), COPIED_MS);
		return () => window.clearTimeout(timer);
	});

	function copy() {
		navigator.clipboard?.writeText(value).then(
			() => (copies += 1),
			() => undefined,
		);
	}

	const text = $derived(copied ? copiedLabel : label);
</script>

<button
	{id}
	type="button"
	class={variant === "block"
		? "senly-checkout__stablecoin-secondary senly-checkout__copy"
		: "senly-checkout__copy senly-checkout__copy--icon"}
	data-copied={copied ? "" : undefined}
	aria-label={accessibleName ?? (variant === "icon" ? label : undefined)}
	title={variant === "icon" ? (accessibleName ?? label) : undefined}
	onclick={copy}
	><svg
		class="senly-checkout__copy-icon"
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><g class="senly-checkout__copy-glyph" data-glyph="copy"
			><rect x="5.5" y="5.5" width="8" height="8" rx="1.75" /><path
				d="M10.5 3.5v-.25A1.25 1.25 0 0 0 9.25 2h-5A1.25 1.25 0 0 0 3 3.25v5a1.25 1.25 0 0 0 1.25 1.25h.25"
			/></g
		><g class="senly-checkout__copy-glyph" data-glyph="check"><path d="m3.5 8.5 3 3 6-7" /></g
		></svg
	>{#if variant === "block"}<span>{text}</span>{/if}</button
><span class="senly-checkout__sr-only" role="status" aria-live="polite"
	>{copied ? copiedLabel : ""}</span
>
