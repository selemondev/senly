<script lang="ts">
	import Sidebar from "../../../src/svelte/components/sidebar.svelte";
	import SidebarContent from "../../../src/svelte/components/sidebar-content.svelte";
	import SidebarFooter from "../../../src/svelte/components/sidebar-footer.svelte";
	import SidebarGroup from "../../../src/svelte/components/sidebar-group.svelte";
	import SidebarGroupLabel from "../../../src/svelte/components/sidebar-group-label.svelte";
	import SidebarHeader from "../../../src/svelte/components/sidebar-header.svelte";
	import SidebarInset from "../../../src/svelte/components/sidebar-inset.svelte";
	import SidebarMenu from "../../../src/svelte/components/sidebar-menu.svelte";
	import SidebarMenuButton from "../../../src/svelte/components/sidebar-menu-button.svelte";
	import SidebarMenuItem from "../../../src/svelte/components/sidebar-menu-item.svelte";
	import SidebarProvider from "../../../src/svelte/components/sidebar-provider.svelte";
	import SidebarSeparator from "../../../src/svelte/components/sidebar-separator.svelte";
	import SidebarTrigger from "../../../src/svelte/components/sidebar-trigger.svelte";

	let {
		open = $bindable(true),
		collapsible = "offcanvas",
		onOpenChange,
	}: {
		open?: boolean;
		collapsible?: "offcanvas" | "icon";
		onOpenChange?: (open: boolean) => void;
	} = $props();
</script>

<SidebarProvider bind:open {onOpenChange}>
	<Sidebar {collapsible} class="consumer-class">
		<SidebarHeader>Acme</SidebarHeader>
		<SidebarContent density="compact">
			<SidebarGroup pinned>
				<SidebarGroupLabel>Main</SidebarGroupLabel>
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton isActive tooltip="Customers">Customers</SidebarMenuButton>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<SidebarMenuButton>
							{#snippet child({ props })}
								<a href="/invoices" {...props}>Invoices</a>
							{/snippet}
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarGroup>
			<SidebarSeparator />
		</SidebarContent>
		<SidebarFooter>Footer</SidebarFooter>
	</Sidebar>
	<SidebarInset>
		<SidebarTrigger />
	</SidebarInset>
</SidebarProvider>
