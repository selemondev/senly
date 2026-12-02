<script lang="ts" module>
	export type ModalSide = "top" | "right" | "bottom" | "left";
</script>

<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { AlertDialog, Dialog } from "bits-ui";

	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";
	import { openState } from "./popup-state.js";

	type Props = WithoutChild<Dialog.ContentProps> & {
		part: string;
		block: "dialog" | "sheet" | "drawer";
		alert?: boolean;
		showClose?: boolean;
		side?: ModalSide;
	};

	let {
		part,
		block,
		alert = false,
		showClose = false,
		side,
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

{#snippet popup({ props, open }: { props: Record<string, unknown>; open: boolean })}
	<div
		{...props}
		{...openState(open)}
		tabindex="-1"
		data-slot={`${part}-content`}
		data-side={side}
		class={cn(`senly-${block}`, side && `senly-${block}--${side}`, className)}
	>
		{#if block === "drawer"}
			<div class="senly-drawer__handle" aria-hidden="true"></div>
		{/if}
		{@render children?.()}
		{#if showClose}
			<Dialog.Close>
				{#snippet child({ props: closeProps })}
					<button
						{...closeProps}
						type="button"
						data-slot={`${part}-close`}
						aria-label="Close"
						class={`senly-${block}__close`}
					>
						<Icon name="x" />
					</button>
				{/snippet}
			</Dialog.Close>
		{/if}
	</div>
{/snippet}

<Dialog.Portal>
	<Dialog.Overlay>
		{#snippet child({ props, open })}
			<div
				{...props}
				{...openState(open)}
				role="presentation"
				aria-hidden="true"
				data-slot={`${part}-backdrop`}
				class={`senly-${block}__backdrop`}
			></div>
		{/snippet}
	</Dialog.Overlay>
	{#if alert}
		<AlertDialog.Content bind:ref {...rest} child={popup} />
	{:else}
		<Dialog.Content bind:ref {...rest} child={popup} />
	{/if}
</Dialog.Portal>
