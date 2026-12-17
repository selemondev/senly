<script lang="ts">
	import Pagination from "../../../src/svelte/components/pagination.svelte";
	import PaginationContent from "../../../src/svelte/components/pagination-content.svelte";
	import PaginationEllipsis from "../../../src/svelte/components/pagination-ellipsis.svelte";
	import PaginationItem from "../../../src/svelte/components/pagination-item.svelte";
	import PaginationLink from "../../../src/svelte/components/pagination-link.svelte";
	import PaginationNext from "../../../src/svelte/components/pagination-next.svelte";
	import PaginationPrevious from "../../../src/svelte/components/pagination-previous.svelte";

	let { page = 2 }: { page?: number } = $props();
</script>

<Pagination>
	<PaginationContent>
		<PaginationItem><PaginationPrevious href="#1" /></PaginationItem>
		{#each [1, 2, 3] as number (number)}
			<PaginationItem>
				<PaginationLink href="#{number}" isActive={number === page}>{number}</PaginationLink>
			</PaginationItem>
		{/each}
		<PaginationItem><PaginationEllipsis /></PaginationItem>
		<PaginationItem><PaginationNext href="#3" /></PaginationItem>
	</PaginationContent>
</Pagination>
