<script lang="ts" module>
	import type { RadioGroup } from "bits-ui";

	export type RadioGroupProps = Omit<
		RadioGroup.RootProps,
		"child" | "readonly" | "orientation"
	> & {
		readOnly?: boolean;
	};
</script>

<script lang="ts">
	import { RadioGroup as RadioGroupPrimitive } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		value = $bindable(""),
		disabled = false,
		readOnly = false,
		required = false,
		ref = $bindable(null),
		children,
		...rest
	}: RadioGroupProps = $props();
</script>

<RadioGroupPrimitive.Root
	bind:value
	bind:ref
	{disabled}
	{required}
	readonly={readOnly}
	{...rest}
>
	{#snippet child({ props })}
		{const {
			"aria-required": _required,
			"aria-disabled": _disabled,
			"aria-readonly": _readonly,
			"data-orientation": _orientation,
			...root
		} = $derived(props)}
		<div
			{...root}
			aria-required={required ? "true" : undefined}
			aria-disabled={disabled ? "true" : undefined}
			aria-readonly={readOnly ? "true" : undefined}
			data-slot="radio-group"
			class={cn("senly-radio-group", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</RadioGroupPrimitive.Root>
