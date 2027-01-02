<script lang="ts" module>
	import type { Switch } from "bits-ui";

	export type SwitchProps = Omit<
		Switch.RootProps,
		"child" | "children" | "readonly" | "type"
	> & {
		readOnly?: boolean;
	};
</script>

<script lang="ts">
	import { Switch as SwitchPrimitive } from "bits-ui";

	import {
		checkedAttributes,
		LabelClickGuard,
		labelIds,
	} from "./checkbox-state.js";
	import { cn } from "./cn.js";

	let {
		class: className,
		checked = $bindable(false),
		disabled = false,
		readOnly = false,
		required = false,
		name,
		value = "on",
		onCheckedChange,
		id,
		ref = $bindable(null),
		...rest
	}: SwitchProps = $props();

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

	const stateAttributes = $derived({
		...checkedAttributes(checked),
		"data-disabled": disabled ? "" : undefined,
		"data-readonly": readOnly ? "" : undefined,
		"data-required": required ? "" : undefined,
	});

	function syncFromInput(event: Event & { currentTarget: HTMLInputElement }) {
		if (readOnly || guard.pressing) {
			event.currentTarget.checked = checked;
			return;
		}
		checked = event.currentTarget.checked;
		onCheckedChange?.(checked);
	}
</script>

<SwitchPrimitive.Root
	bind:checked
	bind:ref
	disabled={disabled || readOnly}
	{required}
	{onCheckedChange}
	{...rest}
>
	{#snippet child({ props })}
		{const {
			disabled: _disabled,
			type: _type,
			"aria-required": _required,
			onclick: toggle,
			...root
		} = $derived(props)}
		<span
			{...root}
			aria-labelledby={labelledBy ?? rest["aria-labelledby"]}
			onclickcapture={() => guard.press()}
			onclick={(event) => {
				if (typeof toggle === "function") toggle(event);
				event.preventDefault();
			}}
			{...stateAttributes}
			role="switch"
			tabindex={disabled ? -1 : 0}
			aria-disabled={disabled ? "true" : undefined}
			aria-readonly={readOnly ? "true" : undefined}
			aria-required={required ? "true" : undefined}
			data-slot="switch"
			class={cn("senly-switch", className)}
		>
			<SwitchPrimitive.Thumb>
				{#snippet child({ props: thumbProps })}
					<span
						{...thumbProps}
						{...stateAttributes}
						data-slot="switch-thumb"
						class="senly-switch__thumb"
					></span>
				{/snippet}
			</SwitchPrimitive.Thumb>
		</span>
	{/snippet}
</SwitchPrimitive.Root>
<input
	bind:this={input}
	{id}
	type="checkbox"
	tabindex={-1}
	aria-hidden="true"
	{name}
	{value}
	{checked}
	disabled={disabled || undefined}
	required={required || undefined}
	style="clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;"
	onchange={syncFromInput}
/>
