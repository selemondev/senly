<script lang="ts">
	import Field from "../../../src/svelte/components/field.svelte";
	import Select from "../../../src/svelte/components/select.svelte";
	import SelectContent from "../../../src/svelte/components/select-content.svelte";
	import SelectGroup from "../../../src/svelte/components/select-group.svelte";
	import SelectItem from "../../../src/svelte/components/select-item.svelte";
	import SelectLabel from "../../../src/svelte/components/select-label.svelte";
	import SelectSeparator from "../../../src/svelte/components/select-separator.svelte";
	import SelectTrigger from "../../../src/svelte/components/select-trigger.svelte";
	import SelectValue from "../../../src/svelte/components/select-value.svelte";

	let { value = $bindable("beta") }: { value?: string } = $props();

	const items = [
		{ value: "alpha", label: "Alpha" },
		{ value: "beta", label: "Beta" },
	];
</script>

<Field required>
	<Select bind:value {items}>
		<SelectTrigger aria-label="Plan"><SelectValue /></SelectTrigger>
		<SelectContent>
			<SelectGroup>
				<SelectLabel>Plans</SelectLabel>
				<SelectItem value="alpha" label="Alpha">Alpha</SelectItem>
				<SelectItem value="beta" label="Beta">Beta</SelectItem>
			</SelectGroup>
			<SelectSeparator />
		</SelectContent>
	</Select>
</Field>
<output data-testid="selected">{value}</output>
