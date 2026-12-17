<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type FieldProps = HTMLAttributes<HTMLDivElement> & {
		required?: boolean;
		invalid?: boolean;
		disabled?: boolean;
		name?: string;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { FieldState, fieldStateAttributes, setField } from "./field-state.svelte.js";

	const uid = $props.id();

	let {
		class: className,
		required = false,
		invalid = false,
		disabled = false,
		name,
		ref = $bindable(null),
		children,
		...rest
	}: FieldProps = $props();

	const field = setField(
		new FieldState(uid, () => ({ required, invalid, disabled, name })),
	);
</script>

<div
	bind:this={ref}
	{...fieldStateAttributes(field)}
	data-slot="field"
	data-required={required || undefined}
	class={cn("senly-field", className)}
	{...rest}
>
	{@render children?.()}
</div>
