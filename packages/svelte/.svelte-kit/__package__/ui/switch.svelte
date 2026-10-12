<script lang="ts">
	import type { WithoutChildrenOrChild } from "bits-ui";
	import { Switch } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChildrenOrChild<Switch.RootProps>;

	let {
		class: className,
		checked = $bindable(false),
		ref = $bindable(null),
		...rest
	}: Props = $props();
</script>

<Switch.Root bind:checked bind:ref {...rest}>
	{#snippet child({ props })}
		<!-- Base UI marks state with data-checked/data-unchecked; bits-ui only sets data-state. -->
		<button
			{...props}
			data-checked={checked ? "" : undefined}
			data-unchecked={checked ? undefined : ""}
			data-slot="switch"
			class={cn("senly-switch", className)}
		>
			<Switch.Thumb>
				{#snippet child({ props: thumbProps })}
					<span
						{...thumbProps}
						data-checked={checked ? "" : undefined}
						data-unchecked={checked ? undefined : ""}
						data-slot="switch-thumb"
						class="senly-switch__thumb"
					></span>
				{/snippet}
			</Switch.Thumb>
		</button>
	{/snippet}
</Switch.Root>
