<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { fieldStateAttributes, getField } from "./field-state.svelte.js";

	type Props = HTMLAttributes<HTMLParagraphElement> & {
		ref?: HTMLParagraphElement | null;
	};

	const uid = $props.id();

	let {
		class: className,
		id: idProp,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const field = getField();
	const id = $derived(idProp ?? `${uid}-description`);

	$effect(() => field?.describe(id));
</script>

<p
	bind:this={ref}
	{...fieldStateAttributes(field)}
	{id}
	data-slot="field-description"
	class={cn("senly-field__description", className)}
	{...rest}
>
	{@render children?.()}
</p>
