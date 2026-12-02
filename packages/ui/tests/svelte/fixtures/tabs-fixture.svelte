<script lang="ts">
	import Tabs from "../../../src/svelte/components/tabs.svelte";
	import TabsContent from "../../../src/svelte/components/tabs-content.svelte";
	import TabsList from "../../../src/svelte/components/tabs-list.svelte";
	import TabsTrigger from "../../../src/svelte/components/tabs-trigger.svelte";

	let {
		value = $bindable("a"),
		activateOnFocus = false,
		onValueChange,
	}: {
		value?: string;
		activateOnFocus?: boolean;
		onValueChange?: (value: string) => void;
	} = $props();
</script>

<Tabs bind:value {onValueChange}>
	<TabsList {activateOnFocus}>
		<TabsTrigger value="a">A</TabsTrigger>
		<TabsTrigger value="b">B</TabsTrigger>
		<TabsTrigger value="c" disabled>C</TabsTrigger>
	</TabsList>
	<TabsContent value="a">pa</TabsContent>
	<TabsContent value="b">pb</TabsContent>
</Tabs>
<output data-testid="value">{value}</output>
