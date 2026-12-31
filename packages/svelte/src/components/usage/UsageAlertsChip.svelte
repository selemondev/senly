<script lang="ts">
	import type { UsageTone } from "@senly/billing-core";
	import { Toggle } from "@senly/ui/svelte/toggle";
	import type { Snippet } from "svelte";

	type Props = {
		pressed: boolean;
		title?: string;
		onToggle: () => void;
		tone?: UsageTone;
		reached?: boolean;
		reachedLabel?: string;
		children: Snippet;
	};

	let { pressed, title, onToggle, tone, reached = false, reachedLabel, children }: Props = $props();
</script>

<Toggle
	size="sm"
	{title}
	bind:pressed={() => pressed, onToggle}
	class="senly-usage-alerts__chip"
	data-tone={reached ? tone : undefined}
	><svg aria-hidden="true" viewBox="0 0 16 16" class="senly-usage-alerts__check"
		><path
			d="M3.5 8.5 6.5 11.5 12.5 4.5"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			stroke-linecap="round"
			stroke-linejoin="round"
		/></svg
	><span>{@render children()}</span
	>{#if reached}<span aria-hidden="true" class="senly-usage-alerts__dot"></span><span
			class="senly-usage-alerts__sr-only">, {reachedLabel}</span
		>{/if}</Toggle
>
