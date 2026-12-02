<script lang="ts">
	import Breadcrumb from "../../../src/svelte/components/breadcrumb.svelte";
	import BreadcrumbEllipsis from "../../../src/svelte/components/breadcrumb-ellipsis.svelte";
	import BreadcrumbItem from "../../../src/svelte/components/breadcrumb-item.svelte";
	import BreadcrumbLink from "../../../src/svelte/components/breadcrumb-link.svelte";
	import BreadcrumbList from "../../../src/svelte/components/breadcrumb-list.svelte";
	import BreadcrumbPage from "../../../src/svelte/components/breadcrumb-page.svelte";
	import BreadcrumbSeparator from "../../../src/svelte/components/breadcrumb-separator.svelte";
</script>

<Breadcrumb class="consumer-class">
	<BreadcrumbList>
		<BreadcrumbItem><BreadcrumbLink href="/">Home</BreadcrumbLink></BreadcrumbItem>
		<BreadcrumbSeparator />
		<BreadcrumbItem><BreadcrumbEllipsis /></BreadcrumbItem>
		<BreadcrumbSeparator>/</BreadcrumbSeparator>
		<BreadcrumbItem><BreadcrumbPage>Settings</BreadcrumbPage></BreadcrumbItem>
	</BreadcrumbList>
</Breadcrumb>
