<script lang="ts" module>
	import type { Checkbox } from "bits-ui";

	export type CheckboxProps = Omit<
		Checkbox.RootProps,
		"child" | "children" | "readonly" | "type"
	> & {
		readOnly?: boolean;
	};
</script>

<script lang="ts">
	import { Checkbox as CheckboxPrimitive } from "bits-ui";

	import {
		checkedAttributes,
		LabelClickGuard,
		labelIds,
	} from "./checkbox-state.js";
	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";

	let {
		class: className,
		checked = $bindable(false),
		indeterminate = $bindable(false),
		disabled = false,
		readOnly = false,
		required = false,
		name,
		value = "on",
		onCheckedChange,
		onIndeterminateChange,
		id,
		ref = $bindable(null),
		...rest
	}: CheckboxProps = $props();

	const uid = $props.id();
	const guard = new LabelClickGuard();
	let labelledBy = $state<string | undefined>();
	let input: HTMLInputElement | null = $state(null);

	$effect(() => {
		labelledBy =
			rest["aria-label"] || rest["aria-labelledby"]
				? undefined
				: labelIds(input, `${uid}-label`);
	});

	function syncFromInput(event: Event & { currentTarget: HTMLInputElement }) {
		if (readOnly || guard.pressing) {
			event.currentTarget.checked = checked;
			return;
		}
		if (indeterminate) {
			indeterminate = false;
			onIndeterminateChange?.(false);
		}
		checked = event.currentTarget.checked;
		onCheckedChange?.(checked);
	}
</script>

<CheckboxPrimitive.Root
	bind:checked
	bind:indeterminate
	bind:ref
	{disabled}
	{required}
	readonly={readOnly}
	{onCheckedChange}
	{onIndeterminateChange}
	{...rest}
>
	{#snippet child({ props })}
		{const {
			disabled: _disabled,
			type: _type,
			form: _form,
			"aria-required": _required,
			"aria-readonly": _readonly,
			...root
		} = $derived(props)}
		{const state = $derived(checkedAttributes(checked, indeterminate))}
		<span
			{...root}
			aria-labelledby={labelledBy ?? rest["aria-labelledby"]}
			onclickcapture={() => guard.press()}
			{...state}
			role="checkbox"
			tabindex={disabled ? -1 : 0}
			aria-disabled={disabled ? "true" : undefined}
			aria-readonly={readOnly ? "true" : undefined}
			aria-required={required ? "true" : undefined}
			data-required={required ? "" : undefined}
			data-slot="checkbox"
			class={cn("senly-checkbox", className)}
		>
			{#if checked || indeterminate}
				<span
					{...state}
					data-disabled={disabled ? "" : undefined}
					data-slot="checkbox-indicator"
					class="senly-checkbox__indicator"><Icon name="check" /></span
				>
			{/if}
		</span>
	{/snippet}
</CheckboxPrimitive.Root>
<input
	bind:this={input}
	{id}
	type="checkbox"
	tabindex={-1}
	aria-hidden="true"
	{name}
	{value}
	{checked}
	{indeterminate}
	disabled={disabled || undefined}
	required={required || undefined}
	style="clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;"
	onchange={syncFromInput}
/>
