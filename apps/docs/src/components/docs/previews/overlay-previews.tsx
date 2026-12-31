"use client";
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
import { Avatar, AvatarFallback } from "@senly/ui/react/avatar";
import { Button } from "@senly/ui/react/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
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
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { Field, FieldLabel } from "@senly/ui/react/field";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@senly/ui/react/hover-card";
import { Input } from "@senly/ui/react/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@senly/ui/react/popover";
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
import { Toaster, toast } from "@senly/ui/react/toast";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";

import type { PreviewComponent } from "../component-preview";
import { CurrencyCode, useExampleCurrency } from "../example-currency";

function DialogDefault() {
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="outline" />}>
				Edit billing email
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Update billing email</DialogTitle>
					<DialogDescription>
						Future invoices and payment receipts will be sent to this address.
					</DialogDescription>
				</DialogHeader>
				<Field>
					<FieldLabel htmlFor="preview-dialog-email">Email</FieldLabel>
					<Input
						id="preview-dialog-email"
						type="email"
						defaultValue="finance@acme.test"
					/>
				</Field>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>
						Cancel
					</DialogClose>
					<DialogClose render={<Button />}>Save changes</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function AlertDialogDefault() {
	return (
		<AlertDialog>
			<AlertDialogTrigger render={<Button variant="destructive" />}>
				Void invoice
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Void INV-1042?</AlertDialogTitle>
					<AlertDialogDescription>
						This marks the invoice as void permanently. Customers will no longer
						be able to pay it.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" />}>
						Cancel
					</AlertDialogClose>
					<AlertDialogClose render={<Button variant="destructive" />}>
						Void invoice
					</AlertDialogClose>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function DrawerDefault() {
	return (
		<Drawer>
			<DrawerTrigger render={<Button variant="outline" />}>
				Inspect receipt
			</DrawerTrigger>
			<DrawerContent>
				<DrawerHeader>
					<DrawerTitle>Payment receipt</DrawerTitle>
					<DrawerDescription>
						INV-1042 settled for <CurrencyCode /> 240.00 directly to your
						settlement account.
					</DrawerDescription>
				</DrawerHeader>
				<DrawerFooter>
					<DrawerClose render={<Button />}>Done</DrawerClose>
				</DrawerFooter>
			</DrawerContent>
		</Drawer>
	);
}

function SheetDefault() {
	return (
		<Sheet>
			<SheetTrigger render={<Button variant="outline" />}>
				Open settings sheet
			</SheetTrigger>
			<SheetContent side="right">
				<SheetHeader>
					<SheetTitle>Tax settings</SheetTitle>
					<SheetDescription>
						Configure automatic tax registration for your workspace.
					</SheetDescription>
				</SheetHeader>
				<div className="py-4">
					<Field>
						<FieldLabel htmlFor="preview-sheet-vat">VAT number</FieldLabel>
						<Input id="preview-sheet-vat" placeholder="DE123456789" />
					</Field>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" />}>Close</SheetClose>
					<SheetClose render={<Button />}>Save</SheetClose>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
}

function SheetSides() {
	return (
		<div className="flex flex-wrap items-center gap-2.5">
			{(["left", "right", "top", "bottom"] as const).map((side) => (
				<Sheet key={side}>
					<SheetTrigger render={<Button variant="outline" size="sm" />}>
						{side}
					</SheetTrigger>
					<SheetContent side={side}>
						<SheetHeader>
							<SheetTitle>Sheet ({side})</SheetTitle>
							<SheetDescription>
								Slides in from the {side} edge of the viewport.
							</SheetDescription>
						</SheetHeader>
					</SheetContent>
				</Sheet>
			))}
		</div>
	);
}

function PopoverDefault() {
	return (
		<Popover>
			<PopoverTrigger render={<Button variant="outline" />}>
				Filter by amount
			</PopoverTrigger>
			<PopoverContent>
				<div className="grid gap-3">
					<Field>
						<FieldLabel htmlFor="preview-pop-min">
							Minimum (<CurrencyCode />)
						</FieldLabel>
						<Input id="preview-pop-min" type="number" defaultValue="100" />
					</Field>
					<Field>
						<FieldLabel htmlFor="preview-pop-max">
							Maximum (<CurrencyCode />)
						</FieldLabel>
						<Input id="preview-pop-max" type="number" defaultValue="1000" />
					</Field>
				</div>
			</PopoverContent>
		</Popover>
	);
}

function HoverCardDefault() {
	return (
		<HoverCard>
			<HoverCardTrigger render={<Button variant="link" />}>
				@elena-brooks
			</HoverCardTrigger>
			<HoverCardContent>
				<div className="flex items-start gap-3">
					<Avatar>
						<AvatarFallback>EB</AvatarFallback>
					</Avatar>
					<div className="space-y-1 text-sm">
						<p className="font-medium">Elena Brooks</p>
						<p className="text-xs text-fd-muted-foreground">
							Growth plan customer since Jan 2025. 14 paid invoices.
						</p>
					</div>
				</div>
			</HoverCardContent>
		</HoverCard>
	);
}

function TooltipDefault() {
	return (
		<TooltipProvider>
			<Tooltip>
				<TooltipTrigger render={<Button variant="outline" />}>
					Hover for details
				</TooltipTrigger>
				<TooltipContent>Export all finalized invoices as CSV</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}

function DropdownMenuDefault() {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" />}>
				Invoice actions
			</DropdownMenuTrigger>
			<DropdownMenuContent>
				<DropdownMenuLabel>INV-1042</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuItem>Download PDF</DropdownMenuItem>
				<DropdownMenuItem>Send reminder</DropdownMenuItem>
				<DropdownMenuItem>Copy payment link</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem>Void invoice</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ContextMenuDefault() {
	return (
		<ContextMenu>
			<ContextMenuTrigger>
				<div className="flex h-28 w-full max-w-64 items-center justify-center rounded-lg border border-dashed border-fd-border px-4 text-xs text-fd-muted-foreground select-none">
					Right-click here for actions
				</div>
			</ContextMenuTrigger>
			<ContextMenuContent>
				<ContextMenuItem>Open invoice</ContextMenuItem>
				<ContextMenuItem>Copy invoice ID</ContextMenuItem>
				<ContextMenuSeparator />
				<ContextMenuItem>Issue refund</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}

function ToastDefault() {
	const currency = useExampleCurrency();
	return (
		<Toaster>
			<div className="flex flex-wrap items-center gap-2.5">
				<Button
					variant="outline"
					onClick={() =>
						toast({
							title: "Invoice finalized",
							description: "INV-1042 has been sent to finance@acme.test.",
						})
					}
				>
					Default toast
				</Button>
				<Button
					variant="secondary"
					onClick={() =>
						toast.success({
							title: "Payout settled",
							description: `${currency} 1,420.00 arrived in your bank account.`,
						})
					}
				>
					Success toast
				</Button>
				<Button
					variant="destructive"
					onClick={() =>
						toast.error({
							title: "Charge declined",
							description: "The payment provider declined the authorization.",
						})
					}
				>
					Error toast
				</Button>
			</div>
		</Toaster>
	);
}

function AlertDialogCancelSub() {
	return (
		<AlertDialog>
			<AlertDialogTrigger render={<Button variant="outline" />}>
				Cancel subscription
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Cancel Growth plan?</AlertDialogTitle>
					<AlertDialogDescription>
						Access remains active until the end of the current billing cycle on
						June 1, 2026.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" />}>
						Keep plan
					</AlertDialogClose>
					<AlertDialogClose render={<Button variant="destructive" />}>
						Confirm cancellation
					</AlertDialogClose>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function DialogScrollable() {
	const currency = useExampleCurrency();
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="secondary" />}>
				View webhook payload
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>invoice.paid payload</DialogTitle>
					<DialogDescription>
						Delivered to https://api.acme.test/webhooks/senly (200 OK).
					</DialogDescription>
				</DialogHeader>
				<pre className="max-h-40 overflow-auto rounded-lg bg-fd-muted/50 p-3 font-mono text-xs">
					{JSON.stringify(
						{
							id: "evt_1042",
							type: "invoice.paid",
							amount: 24000,
							currency,
						},
						null,
						2,
					)}
				</pre>
				<DialogFooter>
					<DialogClose render={<Button />}>Close</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function DrawerForm() {
	return (
		<Drawer>
			<DrawerTrigger render={<Button variant="secondary" />}>
				Add credit note
			</DrawerTrigger>
			<DrawerContent>
				<DrawerHeader>
					<DrawerTitle>Issue credit note</DrawerTitle>
					<DrawerDescription>
						Apply a one-time credit in the invoice currency.
					</DrawerDescription>
				</DrawerHeader>
				<div className="px-4 py-2">
					<Field>
						<FieldLabel htmlFor="drawer-credit-amt">
							Amount (<CurrencyCode />)
						</FieldLabel>
						<Input id="drawer-credit-amt" type="number" defaultValue="25.00" />
					</Field>
				</div>
				<DrawerFooter>
					<DrawerClose render={<Button />}>Apply credit</DrawerClose>
				</DrawerFooter>
			</DrawerContent>
		</Drawer>
	);
}

function PopoverQuickNote() {
	return (
		<Popover>
			<PopoverTrigger render={<Button variant="secondary" />}>
				Add internal note
			</PopoverTrigger>
			<PopoverContent>
				<div className="grid gap-2.5">
					<Field>
						<FieldLabel htmlFor="pop-note">Note</FieldLabel>
						<Input id="pop-note" placeholder="PO #44821 approved by CFO" />
					</Field>
					<Button size="sm">Save note</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}

function HoverCardInvoice() {
	return (
		<HoverCard>
			<HoverCardTrigger render={<Button variant="outline" size="sm" />}>
				INV-1042
			</HoverCardTrigger>
			<HoverCardContent>
				<div className="space-y-1 text-xs">
					<p className="font-mono font-semibold">
						<CurrencyCode /> 240.00
					</p>
					<p className="text-fd-muted-foreground">
						Settled May 1, 2026 directly to your settlement account.
					</p>
				</div>
			</HoverCardContent>
		</HoverCard>
	);
}

function TooltipPositions() {
	return (
		<TooltipProvider>
			<div className="flex flex-wrap items-center gap-2">
				{(["top", "right", "bottom", "left"] as const).map((side) => (
					<Tooltip key={side}>
						<TooltipTrigger render={<Button variant="outline" size="sm" />}>
							{side}
						</TooltipTrigger>
						<TooltipContent side={side}>Tooltip on {side}</TooltipContent>
					</Tooltip>
				))}
			</div>
		</TooltipProvider>
	);
}

function DropdownMenuCompact() {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="secondary" size="sm" />}>
				Export
			</DropdownMenuTrigger>
			<DropdownMenuContent>
				<DropdownMenuItem>CSV (current view)</DropdownMenuItem>
				<DropdownMenuItem>PDF bundle</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem>Schedule monthly export</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ContextMenuRow() {
	return (
		<ContextMenu>
			<ContextMenuTrigger>
				<div className="flex w-full max-w-xs items-center justify-between rounded-lg border border-fd-border bg-[var(--senly-color-card)] px-3.5 py-2.5 text-xs select-none">
					<span className="font-mono font-medium">INV-1043</span>
					<span className="text-fd-muted-foreground">Right-click row</span>
				</div>
			</ContextMenuTrigger>
			<ContextMenuContent>
				<ContextMenuItem>Mark as paid</ContextMenuItem>
				<ContextMenuItem>Download PDF</ContextMenuItem>
				<ContextMenuSeparator />
				<ContextMenuItem>Void invoice</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}

function ToastWarningInfo() {
	return (
		<Toaster>
			<div className="flex flex-wrap items-center gap-2.5">
				<Button
					variant="outline"
					onClick={() =>
						toast.info({
							title: "Webhook queued",
							description: "Retrying delivery in 30 seconds.",
						})
					}
				>
					Info toast
				</Button>
				<Button
					variant="secondary"
					onClick={() =>
						toast.warning({
							title: "Approaching quota",
							description: "90% of monthly metered events consumed.",
						})
					}
				>
					Warning toast
				</Button>
			</div>
		</Toaster>
	);
}

export const OVERLAY_PREVIEWS = {
	dialog: DialogDefault,
	"dialog-scrollable": DialogScrollable,
	"alert-dialog": AlertDialogDefault,
	"alert-dialog-cancel-sub": AlertDialogCancelSub,
	drawer: DrawerDefault,
	"drawer-form": DrawerForm,
	sheet: SheetDefault,
	"sheet-sides": SheetSides,
	popover: PopoverDefault,
	"popover-quick-note": PopoverQuickNote,
	"hover-card": HoverCardDefault,
	"hover-card-invoice": HoverCardInvoice,
	tooltip: TooltipDefault,
	"tooltip-positions": TooltipPositions,
	"dropdown-menu": DropdownMenuDefault,
	"dropdown-menu-compact": DropdownMenuCompact,
	"context-menu": ContextMenuDefault,
	"context-menu-row": ContextMenuRow,
	toast: ToastDefault,
	"toast-info-warning": ToastWarningInfo,
} satisfies Record<string, PreviewComponent>;
