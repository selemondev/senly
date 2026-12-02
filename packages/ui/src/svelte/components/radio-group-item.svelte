<script lang="ts" module>
	import type { RadioGroup } from "bits-ui";

	export type RadioGroupItemProps = Omit<
		RadioGroup.ItemProps,
		"child" | "children"
	>;
</script>

<script lang="ts">
	import { RadioGroup as RadioGroupPrimitive } from "bits-ui";

	import {
		checkedAttributes,
		LabelClickGuard,
		labelIds,
	} from "./checkbox-state.js";
	import { cn } from "./cn.js";

	let {
		class: className,
		id,
		ref = $bindable(null),
		...rest
	}: RadioGroupItemProps = $props();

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
</script>

<RadioGroupPrimitive.Item bind:ref {...rest}>
	{#snippet child({ props, checked })}
		{@const {
			disabled,
			type: _type,
			"data-orientation": _orientation,
			onclick: choose,
			...item
		} = props}
		{@const state = checkedAttributes(checked)}
		<span
			{...item}
			aria-labelledby={labelledBy ?? rest["aria-labelledby"]}
			onclickcapture={() => guard.press()}
			{...state}
			onclick={(event) => {
				if (typeof choose === "function") choose(event);
				event.preventDefault();
			}}
			role="radio"
			tabindex={disabled || typeof item.tabindex !== "number" ? -1 : item.tabindex}
			aria-disabled={disabled ? "true" : undefined}
			data-slot="radio-group-item"
			class={cn("senly-radio", className)}
		>
			{#if checked}
				<span
					{...state}
					data-disabled={disabled ? "" : undefined}
					class="senly-radio__indicator"
				></span>
			{/if}
		</span>
		<input
			bind:this={input}
			{id}
			type="radio"
			tabindex={-1}
			aria-hidden="true"
			value={rest.value}
			{checked}
			disabled={Boolean(disabled) || undefined}
			style="clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;"
			onchange={(event) => {
				event.currentTarget.checked = false;
				if (!guard.pressing && typeof choose === "function") choose(event);
			}}
		/>
	{/snippet}
</RadioGroupPrimitive.Item>
