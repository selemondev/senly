<script lang="ts">
	import Card from "../../../src/svelte/components/card.svelte";
	import CardAction from "../../../src/svelte/components/card-action.svelte";
	import CardContent from "../../../src/svelte/components/card-content.svelte";
	import CardDescription from "../../../src/svelte/components/card-description.svelte";
	import CardFooter from "../../../src/svelte/components/card-footer.svelte";
	import CardHeader from "../../../src/svelte/components/card-header.svelte";
	import CardTitle from "../../../src/svelte/components/card-title.svelte";
</script>

<Card class="consumer-class">
	<CardHeader>
		<CardTitle>Invoice</CardTitle>
		<CardDescription>Due in 7 days</CardDescription>
		<CardAction>Edit</CardAction>
	</CardHeader>
	<CardContent>Body</CardContent>
	<CardFooter>Footer</CardFooter>
</Card>
