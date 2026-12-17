import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@senly/ui/react/alert-dialog";
import {
	Breadcrumb,
	BreadcrumbEllipsis,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@senly/ui/react/breadcrumb";
import { Button } from "@senly/ui/react/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@senly/ui/react/collapsible";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
} from "@senly/ui/react/context-menu";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@senly/ui/react/dialog";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "@senly/ui/react/drawer";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@senly/ui/react/hover-card";
import {
	Menubar,
	MenubarContent,
	MenubarGroup,
	MenubarItem,
	MenubarLabel,
	MenubarMenu,
	MenubarSeparator,
	MenubarShortcut,
	MenubarTrigger,
} from "@senly/ui/react/menubar";
import {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
} from "@senly/ui/react/navigation-menu";
import {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "@senly/ui/react/pagination";
import {
	Popover,
	PopoverClose,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/react/popover";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@senly/ui/react/resizable";
import { ScrollArea } from "@senly/ui/react/scroll-area";
import type { SheetSide } from "@senly/ui/react/sheet";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@senly/ui/react/sheet";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarSeparator,
	SidebarTrigger,
} from "@senly/ui/react/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import { toast } from "@senly/ui/react/toast";
import {
	Toolbar,
	ToolbarButton,
	ToolbarGroup,
	ToolbarLink,
	ToolbarSeparator,
} from "@senly/ui/react/toolbar";
import type { JSX } from "react";

import { Panel, Row, Section, Stack } from "../harness";

const SHEET_SIDES: readonly SheetSide[] = ["top", "right", "bottom", "left"];

const COMPACT_NAV = [
	"Customers",
	"Products",
	"Invoices",
	"Subscriptions",
	"Webhooks",
	"Logs",
	"Jobs",
] as const;

const SCROLL_ITEMS = Array.from(
	{ length: 40 },
	(_, index) => `v1.${String(index).padStart(2, "0")}.0`,
);

const NAV_PRODUCTS = [
	["Analytics", "Dashboards, funnels and retention."],
	["Payments", "Checkout, invoices and payouts."],
	["Messaging", "Email, SMS and in-app inbox."],
] as const;

const NAV_RESOURCES = [
	["Documentation", "Guides and API reference."],
	["Changelog", "What shipped this week."],
	["Status", "Uptime across regions."],
] as const;

function DialogSection() {
	return (
		<Section
			title="Dialog"
			description="Modal dialog on Base UI. Header, description, footer with a destructive confirm; close button in the corner."
		>
			<Panel>
				<Row>
					<Dialog>
						<DialogTrigger render={<Button variant="outline" />}>
							Edit profile
						</DialogTrigger>
						<DialogContent>
							<DialogHeader>
								<DialogTitle>Edit profile</DialogTitle>
								<DialogDescription>
									Update your public display name. Changes are visible to your
									whole workspace.
								</DialogDescription>
							</DialogHeader>
							<p>Display name, handle and avatar fields go here.</p>
							<DialogFooter>
								<DialogClose render={<Button variant="ghost" />}>
									Cancel
								</DialogClose>
								<DialogClose render={<Button />}>Save changes</DialogClose>
							</DialogFooter>
						</DialogContent>
					</Dialog>

					<Dialog>
						<DialogTrigger render={<Button variant="destructive" />}>
							Delete workspace
						</DialogTrigger>
						<DialogContent showClose={false}>
							<DialogHeader>
								<DialogTitle>Delete workspace?</DialogTitle>
								<DialogDescription>
									This removes every project and member. No close button; you
									must pick an action.
								</DialogDescription>
							</DialogHeader>
							<DialogFooter>
								<DialogClose render={<Button variant="outline" />}>
									Keep workspace
								</DialogClose>
								<DialogClose render={<Button variant="destructive" />}>
									Delete
								</DialogClose>
							</DialogFooter>
						</DialogContent>
					</Dialog>
				</Row>
			</Panel>
		</Section>
	);
}

function AlertDialogSection() {
	return (
		<Section
			title="AlertDialog"
			description="Interruptive confirmation. No dismiss-on-outside-click; the user must choose."
		>
			<Panel>
				<Row>
					<AlertDialog>
						<AlertDialogTrigger render={<Button variant="destructive" />}>
							Revoke all sessions
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Revoke all sessions?</AlertDialogTitle>
								<AlertDialogDescription>
									Every device will be signed out immediately, including this
									one. You will need to sign in again.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogClose render={<Button variant="outline" />}>
									Cancel
								</AlertDialogClose>
								<AlertDialogClose render={<Button variant="destructive" />}>
									Revoke
								</AlertDialogClose>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>

					<AlertDialog>
						<AlertDialogTrigger render={<Button variant="outline" />}>
							Publish release
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Publish v2.4.0?</AlertDialogTitle>
								<AlertDialogDescription>
									The release goes live to all customers. You can roll back from
									the releases page.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogClose render={<Button variant="ghost" />}>
									Not yet
								</AlertDialogClose>
								<AlertDialogClose render={<Button />}>Publish</AlertDialogClose>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</Row>
			</Panel>
		</Section>
	);
}

function SheetSection() {
	return (
		<Section
			title="Sheet"
			description="Edge-anchored dialog. One trigger per side."
		>
			<Panel>
				<Row>
					{SHEET_SIDES.map((side) => (
						<Sheet key={side}>
							<SheetTrigger render={<Button variant="outline" />}>
								{side}
							</SheetTrigger>
							<SheetContent side={side}>
								<SheetHeader>
									<SheetTitle>Filters</SheetTitle>
									<SheetDescription>
										Anchored to the {side} edge. Narrow the list by status,
										owner and date.
									</SheetDescription>
								</SheetHeader>
								<p>Filter controls go here.</p>
								<SheetFooter>
									<SheetClose render={<Button variant="ghost" />}>
										Reset
									</SheetClose>
									<SheetClose render={<Button />}>Apply</SheetClose>
								</SheetFooter>
							</SheetContent>
						</Sheet>
					))}
				</Row>
			</Panel>
			<Panel label="Footer lifts a toast">
				<Row>
					<Sheet>
						<SheetTrigger render={<Button variant="outline" />}>
							Edit webhook endpoint
						</SheetTrigger>
						<SheetContent side="right">
							<SheetHeader>
								<SheetTitle>Webhook endpoint</SheetTitle>
								<SheetDescription>
									Saving shows a toast above the footer, clear of the buttons.
								</SheetDescription>
							</SheetHeader>
							<p>https://acme.dev/hooks/senly</p>
							<SheetFooter>
								<SheetClose render={<Button variant="ghost" />}>
									Cancel
								</SheetClose>
								<Button
									onClick={() =>
										toast.success({ title: "Saved webhook endpoint" })
									}
								>
									Save endpoint
								</Button>
							</SheetFooter>
						</SheetContent>
					</Sheet>
				</Row>
			</Panel>
		</Section>
	);
}

function DrawerSection() {
	return (
		<Section title="Drawer" description="Bottom drawer for mobile-style flows.">
			<Panel>
				<Row>
					<Drawer>
						<DrawerTrigger render={<Button variant="outline" />}>
							Open drawer
						</DrawerTrigger>
						<DrawerContent>
							<DrawerHeader>
								<DrawerTitle>Move to trash</DrawerTitle>
								<DrawerDescription>
									Items in the trash are deleted after 30 days.
								</DrawerDescription>
							</DrawerHeader>
							<DrawerFooter>
								<DrawerClose render={<Button variant="destructive" />}>
									Move 3 items
								</DrawerClose>
								<DrawerClose render={<Button variant="ghost" />}>
									Cancel
								</DrawerClose>
							</DrawerFooter>
						</DrawerContent>
					</Drawer>
				</Row>
			</Panel>
		</Section>
	);
}

function PopoverSection() {
	return (
		<Section
			title="Popover"
			description="Anchored non-modal surface with title, description and close. Each side."
		>
			<Panel>
				<Row>
					{(["top", "right", "bottom", "left"] as const).map((side) => (
						<Popover key={side}>
							<PopoverTrigger render={<Button variant="outline" />}>
								{side}
							</PopoverTrigger>
							<PopoverContent side={side}>
								<PopoverTitle>Share link</PopoverTitle>
								<PopoverDescription>
									Anyone with the link can view. Opens on the {side}.
								</PopoverDescription>
								<Row>
									<PopoverClose render={<Button size="sm" variant="ghost" />}>
										Done
									</PopoverClose>
									<Button size="sm">Copy link</Button>
								</Row>
							</PopoverContent>
						</Popover>
					))}
				</Row>
			</Panel>
		</Section>
	);
}

function HoverCardSection() {
	return (
		<Section
			title="HoverCard"
			description="Preview card on hover or focus of a link."
		>
			<Panel>
				<p>
					Shipped by{" "}
					<HoverCard>
						<HoverCardTrigger href="#hover-card">@senly</HoverCardTrigger>
						<HoverCardContent>
							<strong>Senly</strong>
							<p>Design system and UI kit. 49 components, one brand.</p>
							<p>Joined March 2024</p>
						</HoverCardContent>
					</HoverCard>{" "}
					earlier today.
				</p>
			</Panel>
		</Section>
	);
}

function DropdownMenuSection() {
	return (
		<Section
			title="DropdownMenu"
			description="Click-triggered menu with label, groups, shortcuts, a disabled item and a destructive item."
		>
			<Panel>
				<Row>
					<DropdownMenu>
						<DropdownMenuTrigger render={<Button variant="outline" />}>
							Account
						</DropdownMenuTrigger>
						<DropdownMenuContent>
							<DropdownMenuLabel>alex@senly.dev</DropdownMenuLabel>
							<DropdownMenuGroup>
								<DropdownMenuItem>
									Profile
									<DropdownMenuShortcut>⇧⌘P</DropdownMenuShortcut>
								</DropdownMenuItem>
								<DropdownMenuItem>
									Billing
									<DropdownMenuShortcut>⌘B</DropdownMenuShortcut>
								</DropdownMenuItem>
								<DropdownMenuItem>
									Settings
									<DropdownMenuShortcut>⌘,</DropdownMenuShortcut>
								</DropdownMenuItem>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<DropdownMenuItem>Invite teammates</DropdownMenuItem>
								<DropdownMenuItem disabled>
									API keys (coming soon)
								</DropdownMenuItem>
							</DropdownMenuGroup>
							<DropdownMenuSeparator />
							<DropdownMenuItem variant="destructive">
								Sign out
								<DropdownMenuShortcut>⇧⌘Q</DropdownMenuShortcut>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>

					<DropdownMenu>
						<DropdownMenuTrigger render={<Button variant="ghost" />}>
							Align end
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem>Duplicate</DropdownMenuItem>
							<DropdownMenuItem>Rename</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</Row>
			</Panel>
		</Section>
	);
}

function ContextMenuSection() {
	return (
		<Section
			title="ContextMenu"
			description="Right-click (or long-press) the area to open."
		>
			<Panel>
				<ContextMenu>
					<ContextMenuTrigger
						style={{
							display: "grid",
							placeItems: "center",
							height: "8rem",
							maxWidth: "28rem",
						}}
					>
						Right-click here
					</ContextMenuTrigger>
					<ContextMenuContent>
						<ContextMenuLabel>Canvas</ContextMenuLabel>
						<ContextMenuGroup>
							<ContextMenuItem>
								Back
								<ContextMenuShortcut>⌘[</ContextMenuShortcut>
							</ContextMenuItem>
							<ContextMenuItem disabled>
								Forward
								<ContextMenuShortcut>⌘]</ContextMenuShortcut>
							</ContextMenuItem>
							<ContextMenuItem>
								Reload
								<ContextMenuShortcut>⌘R</ContextMenuShortcut>
							</ContextMenuItem>
						</ContextMenuGroup>
						<ContextMenuSeparator />
						<ContextMenuGroup>
							<ContextMenuItem>Copy</ContextMenuItem>
							<ContextMenuItem>Paste</ContextMenuItem>
						</ContextMenuGroup>
						<ContextMenuSeparator />
						<ContextMenuItem variant="destructive">
							Clear canvas
							<ContextMenuShortcut>⌘⌫</ContextMenuShortcut>
						</ContextMenuItem>
					</ContextMenuContent>
				</ContextMenu>
			</Panel>
		</Section>
	);
}

function MenubarSection() {
	return (
		<Section
			title="Menubar"
			description="Desktop-style menubar. Hover between menus once one is open."
		>
			<Panel>
				<Menubar>
					<MenubarMenu>
						<MenubarTrigger>File</MenubarTrigger>
						<MenubarContent>
							<MenubarGroup>
								<MenubarItem>
									New file
									<MenubarShortcut>⌘N</MenubarShortcut>
								</MenubarItem>
								<MenubarItem>
									Open…
									<MenubarShortcut>⌘O</MenubarShortcut>
								</MenubarItem>
							</MenubarGroup>
							<MenubarSeparator />
							<MenubarItem>
								Save
								<MenubarShortcut>⌘S</MenubarShortcut>
							</MenubarItem>
							<MenubarItem disabled>Save as template</MenubarItem>
							<MenubarSeparator />
							<MenubarItem variant="destructive">Close window</MenubarItem>
						</MenubarContent>
					</MenubarMenu>
					<MenubarMenu>
						<MenubarTrigger>Edit</MenubarTrigger>
						<MenubarContent>
							<MenubarLabel>Clipboard</MenubarLabel>
							<MenubarItem>
								Undo
								<MenubarShortcut>⌘Z</MenubarShortcut>
							</MenubarItem>
							<MenubarItem>
								Redo
								<MenubarShortcut>⇧⌘Z</MenubarShortcut>
							</MenubarItem>
							<MenubarSeparator />
							<MenubarItem>Cut</MenubarItem>
							<MenubarItem>Copy</MenubarItem>
							<MenubarItem>Paste</MenubarItem>
						</MenubarContent>
					</MenubarMenu>
					<MenubarMenu>
						<MenubarTrigger>View</MenubarTrigger>
						<MenubarContent>
							<MenubarItem>Zoom in</MenubarItem>
							<MenubarItem>Zoom out</MenubarItem>
							<MenubarSeparator />
							<MenubarItem>Toggle sidebar</MenubarItem>
						</MenubarContent>
					</MenubarMenu>
					<MenubarMenu>
						<MenubarTrigger disabled>Help</MenubarTrigger>
						<MenubarContent>
							<MenubarItem>Documentation</MenubarItem>
						</MenubarContent>
					</MenubarMenu>
				</Menubar>
			</Panel>
		</Section>
	);
}

function NavigationMenuSection() {
	return (
		<Section
			title="NavigationMenu"
			description="Site navigation with rich flyouts. Hover or focus a trigger."
		>
			<Panel>
				<NavigationMenu>
					<NavigationMenuList>
						<NavigationMenuItem>
							<NavigationMenuTrigger>Products</NavigationMenuTrigger>
							<NavigationMenuContent>
								<Stack maxWidth="20rem">
									{NAV_PRODUCTS.map(([title, blurb]) => (
										<NavigationMenuLink key={title} href="#products">
											<strong>{title}</strong>
											<span>{blurb}</span>
										</NavigationMenuLink>
									))}
								</Stack>
							</NavigationMenuContent>
						</NavigationMenuItem>
						<NavigationMenuItem>
							<NavigationMenuTrigger>Resources</NavigationMenuTrigger>
							<NavigationMenuContent>
								<Stack maxWidth="20rem">
									{NAV_RESOURCES.map(([title, blurb]) => (
										<NavigationMenuLink key={title} href="#resources">
											<strong>{title}</strong>
											<span>{blurb}</span>
										</NavigationMenuLink>
									))}
								</Stack>
							</NavigationMenuContent>
						</NavigationMenuItem>
						<NavigationMenuItem>
							<NavigationMenuLink href="#pricing">Pricing</NavigationMenuLink>
						</NavigationMenuItem>
					</NavigationMenuList>
				</NavigationMenu>
			</Panel>
		</Section>
	);
}

function TabsSection() {
	return (
		<Section
			title="Tabs"
			description="Three tabs, one disabled variant alongside."
		>
			<Panel label="Default">
				<Tabs defaultValue="overview" style={{ maxWidth: "28rem" }}>
					<TabsList>
						<TabsTrigger value="overview">Overview</TabsTrigger>
						<TabsTrigger value="activity">Activity</TabsTrigger>
						<TabsTrigger value="settings">Settings</TabsTrigger>
					</TabsList>
					<TabsContent value="overview">
						Key metrics for the current billing period.
					</TabsContent>
					<TabsContent value="activity">
						Recent deploys, comments and merges.
					</TabsContent>
					<TabsContent value="settings">
						Project name, visibility and integrations.
					</TabsContent>
				</Tabs>
			</Panel>
			<Panel label="With disabled tab">
				<Tabs defaultValue="code" style={{ maxWidth: "28rem" }}>
					<TabsList>
						<TabsTrigger value="code">Code</TabsTrigger>
						<TabsTrigger value="preview">Preview</TabsTrigger>
						<TabsTrigger value="deploy" disabled>
							Deploy
						</TabsTrigger>
					</TabsList>
					<TabsContent value="code">Source view.</TabsContent>
					<TabsContent value="preview">Rendered output.</TabsContent>
					<TabsContent value="deploy">Unavailable.</TabsContent>
				</Tabs>
			</Panel>
		</Section>
	);
}

function AccordionSection() {
	return (
		<Section
			title="Accordion"
			description="Single-open by default; first item expanded initially."
		>
			<Panel>
				<Accordion defaultValue={["shipping"]} style={{ maxWidth: "32rem" }}>
					<AccordionItem value="shipping">
						<AccordionTrigger>Shipping</AccordionTrigger>
						<AccordionContent>
							Orders ship within two business days. Tracking is emailed as soon
							as the label prints.
						</AccordionContent>
					</AccordionItem>
					<AccordionItem value="returns">
						<AccordionTrigger>Returns</AccordionTrigger>
						<AccordionContent>
							Thirty days, no questions. Print a prepaid label from your order
							page.
						</AccordionContent>
					</AccordionItem>
					<AccordionItem value="warranty">
						<AccordionTrigger>Warranty</AccordionTrigger>
						<AccordionContent>
							Two years on manufacturing defects. Normal wear is not covered.
						</AccordionContent>
					</AccordionItem>
				</Accordion>
			</Panel>
		</Section>
	);
}

function CollapsibleSection() {
	return (
		<Section title="Collapsible" description="Trigger toggles a single panel.">
			<Panel>
				<Collapsible style={{ maxWidth: "28rem" }}>
					<CollapsibleTrigger render={<Button variant="outline" size="sm" />}>
						Show advanced options
					</CollapsibleTrigger>
					<CollapsibleContent>
						<p>Retry policy, timeouts and region pinning live here.</p>
					</CollapsibleContent>
				</Collapsible>
			</Panel>
			<Panel label="Default open">
				<Collapsible defaultOpen style={{ maxWidth: "28rem" }}>
					<CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
						Toggle details
					</CollapsibleTrigger>
					<CollapsibleContent>
						<p>Opened via defaultOpen.</p>
					</CollapsibleContent>
				</Collapsible>
			</Panel>
		</Section>
	);
}

function BreadcrumbSection() {
	return (
		<Section
			title="Breadcrumb"
			description="Three levels with a collapsed middle segment."
		>
			<Panel>
				<Breadcrumb>
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink href="#home">Home</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbEllipsis />
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbLink href="#components">Components</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbPage>Breadcrumb</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
			</Panel>
			<Panel label="Custom separator">
				<Breadcrumb>
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink href="#org">senly</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbLink href="#repo">ui</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator>/</BreadcrumbSeparator>
						<BreadcrumbItem>
							<BreadcrumbPage>packages</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
			</Panel>
		</Section>
	);
}

function PaginationSection() {
	return (
		<Section
			title="Pagination"
			description="Previous, numbered pages with an active page, ellipsis, next."
		>
			<Panel>
				<Pagination>
					<PaginationContent>
						<PaginationItem>
							<PaginationPrevious href="#page-1" />
						</PaginationItem>
						<PaginationItem>
							<PaginationLink href="#page-1">1</PaginationLink>
						</PaginationItem>
						<PaginationItem>
							<PaginationLink href="#page-2" isActive>
								2
							</PaginationLink>
						</PaginationItem>
						<PaginationItem>
							<PaginationLink href="#page-3">3</PaginationLink>
						</PaginationItem>
						<PaginationItem>
							<PaginationEllipsis />
						</PaginationItem>
						<PaginationItem>
							<PaginationNext href="#page-3" />
						</PaginationItem>
					</PaginationContent>
				</Pagination>
			</Panel>
		</Section>
	);
}

function ScrollAreaSection() {
	return (
		<Section
			title="ScrollArea"
			description="Custom overlay scrollbars; hover to reveal. Fixed 12rem viewport."
		>
			<Panel>
				<ScrollArea style={{ height: "12rem", maxWidth: "18rem" }}>
					<ul style={{ margin: 0, paddingLeft: "1.25rem" }}>
						{SCROLL_ITEMS.map((tag) => (
							<li key={tag}>{tag}</li>
						))}
					</ul>
				</ScrollArea>
			</Panel>
		</Section>
	);
}

function ToolbarSection() {
	return (
		<Section
			title="Toolbar"
			description="Roving-focus toolbar with grouped buttons, separators and a link."
		>
			<Panel>
				<Toolbar>
					<ToolbarGroup>
						<ToolbarButton>Bold</ToolbarButton>
						<ToolbarButton>Italic</ToolbarButton>
						<ToolbarButton>Underline</ToolbarButton>
					</ToolbarGroup>
					<ToolbarSeparator />
					<ToolbarGroup>
						<ToolbarButton>Left</ToolbarButton>
						<ToolbarButton>Center</ToolbarButton>
						<ToolbarButton disabled>Right</ToolbarButton>
					</ToolbarGroup>
					<ToolbarSeparator />
					<ToolbarLink href="#formatting-help">Formatting help</ToolbarLink>
				</Toolbar>
			</Panel>
		</Section>
	);
}

function ResizableSection() {
	return (
		<Section
			title="Resizable"
			description="Two horizontal panels with a grip handle; drag or use arrow keys on the handle."
		>
			<Panel>
				<div style={{ height: "10rem", maxWidth: "36rem" }}>
					<ResizablePanelGroup orientation="horizontal">
						<ResizablePanel defaultSize={40} minSize={20}>
							<div
								style={{
									display: "grid",
									placeItems: "center",
									height: "100%",
								}}
							>
								Sidebar
							</div>
						</ResizablePanel>
						<ResizableHandle withHandle />
						<ResizablePanel defaultSize={60} minSize={30}>
							<div
								style={{
									display: "grid",
									placeItems: "center",
									height: "100%",
								}}
							>
								Content
							</div>
						</ResizablePanel>
					</ResizablePanelGroup>
				</div>
			</Panel>
			<Panel label="Vertical, plain handle">
				<div style={{ height: "10rem", maxWidth: "36rem" }}>
					<ResizablePanelGroup orientation="vertical">
						<ResizablePanel defaultSize={50}>
							<div
								style={{
									display: "grid",
									placeItems: "center",
									height: "100%",
								}}
							>
								Editor
							</div>
						</ResizablePanel>
						<ResizableHandle />
						<ResizablePanel defaultSize={50}>
							<div
								style={{
									display: "grid",
									placeItems: "center",
									height: "100%",
								}}
							>
								Terminal
							</div>
						</ResizablePanel>
					</ResizablePanelGroup>
				</div>
			</Panel>
		</Section>
	);
}

function SidebarSection() {
	return (
		<Section
			title="Sidebar"
			description="Collapsible app sidebar with groups, active item, footer and inset. Toggle with the trigger."
		>
			<Panel>
				<div style={{ height: "18rem", display: "flex" }}>
					<SidebarProvider>
						<Sidebar>
							<SidebarHeader>
								<strong>Acme Inc.</strong>
							</SidebarHeader>
							<SidebarContent>
								<SidebarGroup>
									<SidebarGroupLabel>Workspace</SidebarGroupLabel>
									<SidebarMenu>
										<SidebarMenuItem>
											<SidebarMenuButton isActive>Overview</SidebarMenuButton>
										</SidebarMenuItem>
										<SidebarMenuItem>
											<SidebarMenuButton>Projects</SidebarMenuButton>
										</SidebarMenuItem>
										<SidebarMenuItem>
											<SidebarMenuButton>Members</SidebarMenuButton>
										</SidebarMenuItem>
									</SidebarMenu>
								</SidebarGroup>
								<SidebarSeparator />
								<SidebarGroup>
									<SidebarGroupLabel>Account</SidebarGroupLabel>
									<SidebarMenu>
										<SidebarMenuItem>
											<SidebarMenuButton>Billing</SidebarMenuButton>
										</SidebarMenuItem>
										<SidebarMenuItem>
											<SidebarMenuButton disabled>Audit log</SidebarMenuButton>
										</SidebarMenuItem>
									</SidebarMenu>
								</SidebarGroup>
							</SidebarContent>
							<SidebarFooter>alex@senly.dev</SidebarFooter>
						</Sidebar>
						<SidebarInset>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: "0.5rem",
									padding: "0.75rem",
								}}
							>
								<SidebarTrigger />
								<span>Overview</span>
							</div>
							<div style={{ padding: "0 0.75rem" }}>
								<p>
									The inset fills the remaining width. Collapse the sidebar with
									the trigger to see it expand.
								</p>
							</div>
						</SidebarInset>
					</SidebarProvider>
				</div>
			</Panel>
			<Panel label="Right side, collapsed by default">
				<div style={{ height: "12rem", display: "flex" }}>
					<SidebarProvider defaultOpen={false}>
						<SidebarInset>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: "0.5rem",
									padding: "0.75rem",
								}}
							>
								<SidebarTrigger />
								<span>Inspector hidden</span>
							</div>
						</SidebarInset>
						<Sidebar side="right">
							<SidebarHeader>
								<strong>Inspector</strong>
							</SidebarHeader>
							<SidebarContent>
								<SidebarGroup>
									<SidebarMenu>
										<SidebarMenuItem>
											<SidebarMenuButton isActive>Properties</SidebarMenuButton>
										</SidebarMenuItem>
										<SidebarMenuItem>
											<SidebarMenuButton>Layers</SidebarMenuButton>
										</SidebarMenuItem>
									</SidebarMenu>
								</SidebarGroup>
							</SidebarContent>
						</Sidebar>
					</SidebarProvider>
				</div>
			</Panel>
			<Panel label="Compact density with a pinned group">
				<div style={{ height: "14rem", display: "flex" }}>
					<SidebarProvider>
						<Sidebar>
							<SidebarContent density="compact">
								<SidebarGroup>
									<SidebarGroupLabel>Billing</SidebarGroupLabel>
									<SidebarMenu>
										{COMPACT_NAV.map((item, index) => (
											<SidebarMenuItem key={item}>
												<SidebarMenuButton isActive={index === 0}>
													{item}
												</SidebarMenuButton>
											</SidebarMenuItem>
										))}
									</SidebarMenu>
								</SidebarGroup>
								<SidebarGroup pinned>
									<SidebarMenu>
										<SidebarMenuItem>
											<SidebarMenuButton>API Reference</SidebarMenuButton>
										</SidebarMenuItem>
									</SidebarMenu>
								</SidebarGroup>
							</SidebarContent>
						</Sidebar>
						<SidebarInset>
							<div style={{ padding: "0.75rem" }}>
								<p>
									The list scrolls. API Reference stays at the bottom of the
									sidebar.
								</p>
							</div>
						</SidebarInset>
					</SidebarProvider>
				</div>
			</Panel>
		</Section>
	);
}

export function OverlaysNavSections(): JSX.Element {
	return (
		<>
			<DialogSection />
			<AlertDialogSection />
			<SheetSection />
			<DrawerSection />
			<PopoverSection />
			<HoverCardSection />
			<DropdownMenuSection />
			<ContextMenuSection />
			<MenubarSection />
			<NavigationMenuSection />
			<TabsSection />
			<AccordionSection />
			<CollapsibleSection />
			<BreadcrumbSection />
			<PaginationSection />
			<ScrollAreaSection />
			<ToolbarSection />
			<ResizableSection />
			<SidebarSection />
		</>
	);
}
