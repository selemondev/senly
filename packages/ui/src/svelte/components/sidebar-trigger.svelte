<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { useSidebar } from "./sidebar-context.js";

	type Props = Omit<HTMLButtonAttributes, "children"> & {
		ref?: HTMLButtonElement | null;
	};

	let {
		class: className,
		ref = $bindable(null),
		onclick,
		...rest
	}: Props = $props();

	const sidebar = useSidebar();

	function toggle(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		onclick?.(event);
		sidebar.toggle();
	}
</script>

<button
	bind:this={ref}
	type="button"
	data-slot="sidebar-trigger"
	class={cn("senly-sidebar__trigger", className)}
	onclick={toggle}
	aria-label="Toggle sidebar"
	{...rest}
>
	<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
		<path
			d="M2 4h12M2 8h12M2 12h12"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
		/>
	</svg>
</button>
