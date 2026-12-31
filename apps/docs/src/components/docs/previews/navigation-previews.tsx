"use client";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import {
	Breadcrumb,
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
	Menubar,
	MenubarContent,
	MenubarItem,
	MenubarMenu,
	MenubarSeparator,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import {
	Toolbar,
	ToolbarButton,
	ToolbarGroup,
	ToolbarSeparator,
} from "@senly/ui/react/toolbar";
import {
	AlertCircle,
	Bold,
	CheckCircle2,
	ChevronDown,
	Info,
	Italic,
	Underline,
} from "lucide-react";
import { useState } from "react";

import type { PreviewComponent } from "../component-preview";
import { CurrencyCode } from "../example-currency";

function AlertDefault() {
	return (
		<div className="w-full max-w-lg">
			<Alert>
				<Info className="size-4" aria-hidden="true" />
				<AlertTitle>Test mode enabled</AlertTitle>
				<AlertDescription>
					Charges created in this workspace use sandbox payment rails and do not
					move real money.
				</AlertDescription>
			</Alert>
		</div>
	);
}

function AlertVariants() {
	return (
		<div className="grid w-full max-w-lg gap-3">
			<Alert variant="default">
				<Info className="size-4" aria-hidden="true" />
				<AlertTitle>Webhook signing</AlertTitle>
				<AlertDescription>
					Rotate your endpoint secret every 90 days.
				</AlertDescription>
			</Alert>
			<Alert variant="destructive">
				<AlertCircle className="size-4" aria-hidden="true" />
				<AlertTitle>Payment failed</AlertTitle>
				<AlertDescription>
					The payment authorization failed. Retry or update your payment method
					to avoid service interruption.
				</AlertDescription>
			</Alert>
			<Alert variant="warning">
				<CheckCircle2 className="size-4" aria-hidden="true" />
				<AlertTitle>Approaching quota</AlertTitle>
				<AlertDescription>
					You have used 90% of your monthly metered events.
				</AlertDescription>
			</Alert>
		</div>
	);
}

function AccordionDefault() {
	return (
		<div className="w-full max-w-md rounded-xl bg-[var(--senly-color-card)] px-4 py-1 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Accordion defaultValue={["billing"]}>
				<AccordionItem value="billing">
					<AccordionTrigger>How are currencies handled?</AccordionTrigger>
					<AccordionContent>
						Senly records every invoice and payment in the currency it actually
						moved in, with no silent exchange-rate conversion.
					</AccordionContent>
				</AccordionItem>
				<AccordionItem value="refunds">
					<AccordionTrigger>Can I issue partial refunds?</AccordionTrigger>
					<AccordionContent>
						Yes. You can refund any integer minor-unit amount up to the original
						captured total in that same currency.
					</AccordionContent>
				</AccordionItem>
				<AccordionItem value="webhooks">
					<AccordionTrigger>How are webhooks verified?</AccordionTrigger>
					<AccordionContent>
						Each delivery includes an HMAC-SHA256 signature header verified
						against your endpoint signing secret.
					</AccordionContent>
				</AccordionItem>
			</Accordion>
		</div>
	);
}

function AccordionMultiple() {
	return (
		<div className="w-full max-w-md rounded-xl bg-[var(--senly-color-card)] px-4 py-1 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Accordion multiple defaultValue={["item-1", "item-2"]}>
				<AccordionItem value="item-1">
					<AccordionTrigger>USDC &amp; USDT settlement</AccordionTrigger>
					<AccordionContent>
						On-chain stablecoin payouts settle directly in USDC or USDT.
					</AccordionContent>
				</AccordionItem>
				<AccordionItem value="item-2">
					<AccordionTrigger>
						<CurrencyCode secondary /> settlement account
					</AccordionTrigger>
					<AccordionContent>
						Local payment rails settle directly in <CurrencyCode secondary />.
					</AccordionContent>
				</AccordionItem>
				<AccordionItem value="item-3">
					<AccordionTrigger>
						<CurrencyCode /> settlement account
					</AccordionTrigger>
					<AccordionContent>
						The payout uses the currency of the settlement account.
					</AccordionContent>
				</AccordionItem>
			</Accordion>
		</div>
	);
}

function CollapsibleDefault() {
	const [open, setOpen] = useState(false);
	return (
		<div className="w-full max-w-sm rounded-xl bg-[var(--senly-color-card)] p-4 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Collapsible open={open} onOpenChange={setOpen}>
				<div className="flex items-center justify-between gap-4">
					<span className="text-sm font-medium">3 invoice line items</span>
					<CollapsibleTrigger render={<Button variant="outline" size="sm" />}>
						{open ? "Hide" : "Show"}
						<ChevronDown
							className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
							aria-hidden="true"
						/>
					</CollapsibleTrigger>
				</div>
				<CollapsibleContent>
					<div className="mt-3 space-y-2 rounded-lg border border-fd-border bg-fd-muted/25 p-3 text-xs text-fd-muted-foreground">
						<div className="flex justify-between">
							<span>Growth plan (monthly)</span>
							<span className="font-mono">
								<CurrencyCode /> 49.00
							</span>
						</div>
						<div className="flex justify-between">
							<span>
								Extra seats (4 × <CurrencyCode /> 10)
							</span>
							<span className="font-mono">
								<CurrencyCode /> 40.00
							</span>
						</div>
						<div className="flex justify-between">
							<span>Metered events (12,000)</span>
							<span className="font-mono">
								<CurrencyCode /> 12.00
							</span>
						</div>
					</div>
				</CollapsibleContent>
			</Collapsible>
		</div>
	);
}

function TabsDefault() {
	return (
		<div className="w-full max-w-md rounded-xl bg-[var(--senly-color-card)] p-4 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Tabs defaultValue="overview">
				<TabsList>
					<TabsTrigger value="overview">Overview</TabsTrigger>
					<TabsTrigger value="invoices">Invoices</TabsTrigger>
					<TabsTrigger value="events">Events</TabsTrigger>
				</TabsList>
				<TabsContent value="overview">
					<p className="pt-2 text-sm text-fd-muted-foreground">
						Active Growth subscription renewing on June 1, 2026.
					</p>
				</TabsContent>
				<TabsContent value="invoices">
					<p className="pt-2 text-sm text-fd-muted-foreground">
						14 paid invoices totaling <CurrencyCode /> 3,360.00.
					</p>
				</TabsContent>
				<TabsContent value="events">
					<p className="pt-2 text-sm text-fd-muted-foreground">
						Latest webhook delivered 2 minutes ago (200 OK).
					</p>
				</TabsContent>
			</Tabs>
		</div>
	);
}

function BreadcrumbDefault() {
	return (
		<Breadcrumb>
			<BreadcrumbList>
				<BreadcrumbItem>
					<BreadcrumbLink href="#billing">Billing</BreadcrumbLink>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<BreadcrumbLink href="#invoices">Invoices</BreadcrumbLink>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<BreadcrumbPage>INV-1042</BreadcrumbPage>
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	);
}

function MenubarDefault() {
	return (
		<Menubar>
			<MenubarMenu>
				<MenubarTrigger>Invoices</MenubarTrigger>
				<MenubarContent>
					<MenubarItem>New invoice</MenubarItem>
					<MenubarItem>Export CSV</MenubarItem>
					<MenubarSeparator />
					<MenubarItem>Archive paid</MenubarItem>
				</MenubarContent>
			</MenubarMenu>
			<MenubarMenu>
				<MenubarTrigger>Customers</MenubarTrigger>
				<MenubarContent>
					<MenubarItem>Add customer</MenubarItem>
					<MenubarItem>Import list</MenubarItem>
				</MenubarContent>
			</MenubarMenu>
			<MenubarMenu>
				<MenubarTrigger>View</MenubarTrigger>
				<MenubarContent>
					<MenubarItem>Compact density</MenubarItem>
					<MenubarItem>Show voided</MenubarItem>
				</MenubarContent>
			</MenubarMenu>
		</Menubar>
	);
}

function NavigationMenuDefault() {
	return (
		<NavigationMenu>
			<NavigationMenuList>
				<NavigationMenuItem>
					<NavigationMenuTrigger>Billing</NavigationMenuTrigger>
					<NavigationMenuContent>
						<div className="grid w-64 max-w-full gap-1 p-2">
							<NavigationMenuLink href="#subscriptions">
								Subscriptions
							</NavigationMenuLink>
							<NavigationMenuLink href="#usage">
								Usage metering
							</NavigationMenuLink>
							<NavigationMenuLink href="#invoices">Invoices</NavigationMenuLink>
						</div>
					</NavigationMenuContent>
				</NavigationMenuItem>
				<NavigationMenuItem>
					<NavigationMenuLink href="#webhooks">Webhooks</NavigationMenuLink>
				</NavigationMenuItem>
			</NavigationMenuList>
		</NavigationMenu>
	);
}

function PaginationDefault() {
	const [page, setPage] = useState(2);
	return (
		<Pagination>
			<PaginationContent>
				<PaginationItem>
					<PaginationPrevious
						href="#prev"
						onClick={(e) => {
							e.preventDefault();
							setPage((p) => Math.max(1, p - 1));
						}}
					/>
				</PaginationItem>
				{[1, 2, 3].map((n) => (
					<PaginationItem key={n}>
						<PaginationLink
							href={`#page-${n}`}
							isActive={page === n}
							onClick={(e) => {
								e.preventDefault();
								setPage(n);
							}}
						>
							{n}
						</PaginationLink>
					</PaginationItem>
				))}
				<PaginationItem>
					<PaginationEllipsis />
				</PaginationItem>
				<PaginationItem>
					<PaginationNext
						href="#next"
						onClick={(e) => {
							e.preventDefault();
							setPage((p) => Math.min(3, p + 1));
						}}
					/>
				</PaginationItem>
			</PaginationContent>
		</Pagination>
	);
}

function ToolbarDefault() {
	return (
		<Toolbar aria-label="Invoice note formatting">
			<ToolbarGroup aria-label="Text style">
				<ToolbarButton aria-label="Bold">
					<Bold className="size-4" aria-hidden="true" />
				</ToolbarButton>
				<ToolbarButton aria-label="Italic">
					<Italic className="size-4" aria-hidden="true" />
				</ToolbarButton>
				<ToolbarButton aria-label="Underline">
					<Underline className="size-4" aria-hidden="true" />
				</ToolbarButton>
			</ToolbarGroup>
			<ToolbarSeparator />
			<ToolbarButton>Insert invoice total</ToolbarButton>
		</Toolbar>
	);
}

function BreadcrumbCollapsed() {
	return (
		<Breadcrumb>
			<BreadcrumbList>
				<BreadcrumbItem>
					<BreadcrumbLink href="#home">Workspace</BreadcrumbLink>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<BreadcrumbLink href="#billing">…</BreadcrumbLink>
				</BreadcrumbItem>
				<BreadcrumbSeparator />
				<BreadcrumbItem>
					<BreadcrumbPage>INV-1042</BreadcrumbPage>
				</BreadcrumbItem>
			</BreadcrumbList>
		</Breadcrumb>
	);
}

function CollapsibleDefaultOpen() {
	const [open, setOpen] = useState(true);
	return (
		<div className="w-full max-w-sm rounded-xl bg-[var(--senly-color-card)] p-4 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Collapsible open={open} onOpenChange={setOpen}>
				<div className="flex items-center justify-between gap-4">
					<span className="text-sm font-medium">Tax breakdown</span>
					<CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
						{open ? "Collapse" : "Expand"}
					</CollapsibleTrigger>
				</div>
				<CollapsibleContent>
					<div className="mt-2 rounded-lg border border-fd-border bg-fd-muted/25 p-3 text-xs text-fd-muted-foreground">
						VAT (0% reverse charge): <CurrencyCode /> 0.00
					</div>
				</CollapsibleContent>
			</Collapsible>
		</div>
	);
}

function MenubarWorkspace() {
	return (
		<Menubar>
			<MenubarMenu>
				<MenubarTrigger>Currency</MenubarTrigger>
				<MenubarContent>
					<MenubarItem>USD</MenubarItem>
					<MenubarItem>USDC</MenubarItem>
					<MenubarItem>USDT</MenubarItem>
					<MenubarItem>EUR</MenubarItem>
					<MenubarItem>KES</MenubarItem>
				</MenubarContent>
			</MenubarMenu>
			<MenubarMenu>
				<MenubarTrigger>Status</MenubarTrigger>
				<MenubarContent>
					<MenubarItem>Paid</MenubarItem>
					<MenubarItem>Open</MenubarItem>
					<MenubarItem>Void</MenubarItem>
				</MenubarContent>
			</MenubarMenu>
		</Menubar>
	);
}

function NavigationMenuFlat() {
	return (
		<NavigationMenu>
			<NavigationMenuList>
				<NavigationMenuItem>
					<NavigationMenuLink href="#overview">Overview</NavigationMenuLink>
				</NavigationMenuItem>
				<NavigationMenuItem>
					<NavigationMenuLink href="#invoices">Invoices</NavigationMenuLink>
				</NavigationMenuItem>
				<NavigationMenuItem>
					<NavigationMenuLink href="#payouts">Payouts</NavigationMenuLink>
				</NavigationMenuItem>
			</NavigationMenuList>
		</NavigationMenu>
	);
}

function PaginationCompact() {
	const [page, setPage] = useState(1);
	return (
		<Pagination>
			<PaginationContent>
				<PaginationItem>
					<PaginationPrevious
						href="#prev"
						onClick={(e) => {
							e.preventDefault();
							setPage((p) => Math.max(1, p - 1));
						}}
					/>
				</PaginationItem>
				<PaginationItem>
					<PaginationLink
						href="#cur"
						isActive
						onClick={(e) => e.preventDefault()}
					>
						{page} / 5
					</PaginationLink>
				</PaginationItem>
				<PaginationItem>
					<PaginationNext
						href="#next"
						onClick={(e) => {
							e.preventDefault();
							setPage((p) => Math.min(5, p + 1));
						}}
					/>
				</PaginationItem>
			</PaginationContent>
		</Pagination>
	);
}

function TabsCompact() {
	return (
		<div className="w-full max-w-sm rounded-xl bg-[var(--senly-color-card)] p-4 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Tabs defaultValue="primary">
				<TabsList>
					<TabsTrigger value="primary">
						<CurrencyCode />
					</TabsTrigger>
					<TabsTrigger value="usdc">USDC</TabsTrigger>
					<TabsTrigger value="secondary">
						<CurrencyCode secondary />
					</TabsTrigger>
					<TabsTrigger value="jpy">JPY</TabsTrigger>
				</TabsList>
				<TabsContent value="primary">
					<p className="pt-2 font-mono text-sm">
						<CurrencyCode /> 24,890.00 settled
					</p>
				</TabsContent>
				<TabsContent value="usdc">
					<p className="pt-2 font-mono text-sm">18,450.00 USDC settled</p>
				</TabsContent>
				<TabsContent value="secondary">
					<p className="pt-2 font-mono text-sm">
						<CurrencyCode secondary /> 11,240.00 settled
					</p>
				</TabsContent>
				<TabsContent value="jpy">
					<p className="pt-2 font-mono text-sm">JPY 412,000 settled</p>
				</TabsContent>
			</Tabs>
		</div>
	);
}

function ToolbarActions() {
	return (
		<Toolbar aria-label="Invoice actions">
			<ToolbarButton>Send</ToolbarButton>
			<ToolbarButton>Download PDF</ToolbarButton>
			<ToolbarSeparator />
			<ToolbarButton>Archive</ToolbarButton>
		</Toolbar>
	);
}

export const NAVIGATION_PREVIEWS = {
	alert: AlertDefault,
	"alert-variants": AlertVariants,
	accordion: AccordionDefault,
	"accordion-multiple": AccordionMultiple,
	collapsible: CollapsibleDefault,
	"collapsible-open": CollapsibleDefaultOpen,
	tabs: TabsDefault,
	"tabs-currencies": TabsCompact,
	breadcrumb: BreadcrumbDefault,
	"breadcrumb-collapsed": BreadcrumbCollapsed,
	menubar: MenubarDefault,
	"menubar-workspace": MenubarWorkspace,
	"navigation-menu": NavigationMenuDefault,
	"navigation-menu-flat": NavigationMenuFlat,
	pagination: PaginationDefault,
	"pagination-compact": PaginationCompact,
	toolbar: ToolbarDefault,
	"toolbar-actions": ToolbarActions,
} satisfies Record<string, PreviewComponent>;
