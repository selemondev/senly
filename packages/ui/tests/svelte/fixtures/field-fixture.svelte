<script lang="ts">
	import Field from "../../../src/svelte/components/field.svelte";
	import FieldControl from "../../../src/svelte/components/field-control.svelte";
	import FieldDescription from "../../../src/svelte/components/field-description.svelte";
	import FieldError from "../../../src/svelte/components/field-error.svelte";
	import FieldLabel from "../../../src/svelte/components/field-label.svelte";

	let {
		required = false,
		invalid = false,
		disabled = false,
		match,
		description = true,
		controlRequired = false,
	}: {
		required?: boolean;
		invalid?: boolean;
		disabled?: boolean;
		match?: boolean;
		description?: boolean;
		controlRequired?: boolean;
	} = $props();
</script>

<Field {required} {invalid} {disabled} name="email">
	<FieldLabel>Email</FieldLabel>
	<FieldControl placeholder="you@example.com" required={controlRequired} />
	{#if description}<FieldDescription>We never share it.</FieldDescription>{/if}
	{#if controlRequired}<FieldError />{:else}<FieldError {match}
			>Enter an email address.</FieldError
		>{/if}
</Field>
