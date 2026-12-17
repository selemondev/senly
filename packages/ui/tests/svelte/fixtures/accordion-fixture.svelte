<script lang="ts">
	import Accordion from "../../../src/svelte/components/accordion.svelte";
	import AccordionContent from "../../../src/svelte/components/accordion-content.svelte";
	import AccordionItem from "../../../src/svelte/components/accordion-item.svelte";
	import AccordionTrigger from "../../../src/svelte/components/accordion-trigger.svelte";

	let {
		value = $bindable([]),
		multiple = false,
		onValueChange,
	}: {
		value?: string[];
		multiple?: boolean;
		onValueChange?: (value: string[]) => void;
	} = $props();
</script>

<Accordion bind:value {multiple} {onValueChange}>
	<AccordionItem value="one">
		<AccordionTrigger>Q1</AccordionTrigger>
		<AccordionContent>A1</AccordionContent>
	</AccordionItem>
	<AccordionItem value="two">
		<AccordionTrigger>Q2</AccordionTrigger>
		<AccordionContent>A2</AccordionContent>
	</AccordionItem>
	<AccordionItem value="three" disabled>
		<AccordionTrigger>Q3</AccordionTrigger>
		<AccordionContent>A3</AccordionContent>
	</AccordionItem>
</Accordion>
<output data-testid="open">{value.join(",")}</output>
