<script lang="ts">
	import Table from "../../../src/svelte/components/table.svelte";
	import TableBody from "../../../src/svelte/components/table-body.svelte";
	import TableCaption from "../../../src/svelte/components/table-caption.svelte";
	import TableCell from "../../../src/svelte/components/table-cell.svelte";
	import TableFooter from "../../../src/svelte/components/table-footer.svelte";
	import TableHead from "../../../src/svelte/components/table-head.svelte";
	import TableHeader from "../../../src/svelte/components/table-header.svelte";
	import TableRow from "../../../src/svelte/components/table-row.svelte";

	let {
		density = "default",
		stickyFirstColumn = false,
		stickyLastColumn = false,
	}: {
		density?: "default" | "compact";
		stickyFirstColumn?: boolean;
		stickyLastColumn?: boolean;
	} = $props();
</script>

<Table {density} {stickyFirstColumn} {stickyLastColumn} class="consumer-class">
	<TableCaption>Invoices</TableCaption>
	<TableHeader>
		<TableRow>
			<TableHead>Invoice</TableHead>
			<TableHead>Amount</TableHead>
		</TableRow>
	</TableHeader>
	<TableBody>
		<TableRow>
			<TableCell>INV-1</TableCell>
			<TableCell>KES 500</TableCell>
		</TableRow>
	</TableBody>
	<TableFooter>
		<TableRow>
			<TableCell>Total</TableCell>
			<TableCell>KES 500</TableCell>
		</TableRow>
	</TableFooter>
</Table>
