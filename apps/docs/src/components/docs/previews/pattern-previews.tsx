"use client";
import { Avatar, AvatarFallback } from "@senly/ui/react/avatar";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@senly/ui/react/card";
import { CopyButton } from "@senly/ui/react/copy-button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import { Kbd } from "@senly/ui/react/kbd";
import { Progress } from "@senly/ui/react/progress";
import { Separator } from "@senly/ui/react/separator";
import { Switch } from "@senly/ui/react/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import { MoreHorizontal, Send } from "lucide-react";
import { useState } from "react";

import type { PreviewComponent } from "../component-preview";
import { CurrencyCode } from "../example-currency";

const BADGE_GREEN_STYLE = {
	backgroundColor: "var(--senly-color-success-subtle)",
	color: "var(--senly-color-success-subtle-foreground)",
	borderColor:
		"color-mix(in srgb, var(--senly-color-success) 24%, transparent)",
} as const;

const BADGE_BLUE_STYLE = {
	backgroundColor: "var(--senly-color-info-subtle)",
	color: "var(--senly-color-info-subtle-foreground)",
	borderColor: "color-mix(in srgb, var(--senly-color-info) 24%, transparent)",
} as const;

function PatternInvoiceHeader() {
	return (
		<div className="w-full max-w-xl">
			<Card>
				<CardHeader>
					<div className="flex items-center gap-3">
						<Avatar>
							<AvatarFallback>EB</AvatarFallback>
						</Avatar>
						<div>
							<CardTitle className="flex items-center gap-2">
								INV-1042
								<Badge variant="outline" style={BADGE_GREEN_STYLE}>
									<span
										className="size-1.5 rounded-full"
										style={{ backgroundColor: "var(--senly-color-success)" }}
										aria-hidden="true"
									/>
									Paid
								</Badge>
							</CardTitle>
							<CardDescription>
								Elena Brooks · Issued May 1, 2026
							</CardDescription>
						</div>
					</div>
					<CardAction>
						<div className="flex items-center gap-1.5">
							<CopyButton
								value="INV-1042"
								subject="invoice number"
								variant="outline"
								size="xs"
							/>
							<DropdownMenu>
								<DropdownMenuTrigger
									render={
										<Button
											variant="outline"
											size="icon"
											aria-label="More invoice actions"
										/>
									}
								>
									<MoreHorizontal className="size-4" aria-hidden="true" />
								</DropdownMenuTrigger>
								<DropdownMenuContent>
									<DropdownMenuItem>Download PDF</DropdownMenuItem>
									<DropdownMenuItem>Resend receipt</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem>Issue refund</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</CardAction>
				</CardHeader>
				<CardContent>
					<div className="flex items-baseline justify-between">
						<span className="text-xs text-fd-muted-foreground">
							Amount settled
						</span>
						<span className="font-mono text-lg font-semibold">
							<CurrencyCode /> 240.00
						</span>
					</div>
				</CardContent>
			</Card>
		</div>
	);
}

function PatternUsageQuota() {
	return (
		<div className="w-full max-w-md">
			<Card>
				<CardHeader>
					<CardTitle>Metered usage</CardTitle>
					<CardDescription>Current billing period (May 2026)</CardDescription>
					<CardAction>
						<Badge variant="outline" style={BADGE_BLUE_STYLE}>
							Growth
						</Badge>
					</CardAction>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="space-y-1.5">
						<div className="flex justify-between text-xs">
							<span>API events</span>
							<span className="font-mono text-fd-muted-foreground">
								18,400 / 25,000
							</span>
						</div>
						<Progress value={74} max={100} aria-label="API events quota" />
					</div>
					<Separator />
					<div className="space-y-1.5">
						<div className="flex justify-between text-xs">
							<span>Webhook deliveries</span>
							<span className="font-mono text-fd-muted-foreground">
								4,200 / 10,000
							</span>
						</div>
						<Progress
							value={42}
							max={100}
							aria-label="Webhook deliveries quota"
						/>
					</div>
				</CardContent>
				<CardFooter className="justify-between">
					<span className="text-xs text-fd-muted-foreground">
						Resets in 11 days
					</span>
					<Button size="sm" variant="outline">
						Upgrade limit
					</Button>
				</CardFooter>
			</Card>
		</div>
	);
}

function PatternBillingSettings() {
	const [autoRetry, setAutoRetry] = useState(true);
	const [email, setEmail] = useState("finance@acme.test");

	return (
		<div className="w-full max-w-md">
			<Card>
				<CardHeader>
					<CardTitle>Billing preferences</CardTitle>
					<CardDescription>
						Control invoice delivery and automatic retries.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<Tabs defaultValue="delivery">
						<TabsList>
							<TabsTrigger value="delivery">Delivery</TabsTrigger>
							<TabsTrigger value="retries">Retries</TabsTrigger>
						</TabsList>
						<TabsContent value="delivery" className="pt-3">
							<Field>
								<FieldLabel htmlFor="pat-billing-email">
									Billing email
								</FieldLabel>
								<Input
									id="pat-billing-email"
									type="email"
									value={email}
									onChange={(e) => setEmail(e.target.value)}
								/>
								<FieldDescription>
									Receipts and PDF invoices go here.
								</FieldDescription>
							</Field>
						</TabsContent>
						<TabsContent value="retries" className="pt-3">
							<div className="flex items-center justify-between gap-4 rounded-lg border border-fd-border p-3">
								<div>
									<p className="text-xs font-medium">Smart retries</p>
									<p className="text-[11px] text-fd-muted-foreground">
										Retry failed renewals over 7 days.
									</p>
								</div>
								<Switch
									checked={autoRetry}
									onCheckedChange={(v) => setAutoRetry(Boolean(v))}
									aria-label="Turn on smart retries"
								/>
							</div>
						</TabsContent>
					</Tabs>
				</CardContent>
				<CardFooter className="justify-between">
					<span className="inline-flex items-center gap-1 text-xs text-fd-muted-foreground">
						Save <Kbd>⌘</Kbd>
						<Kbd>S</Kbd>
					</span>
					<Button size="sm">
						<Send className="size-3.5" aria-hidden="true" />
						Save changes
					</Button>
				</CardFooter>
			</Card>
		</div>
	);
}

export const PATTERN_PREVIEWS = {
	"pattern-invoice-header": PatternInvoiceHeader,
	"pattern-usage-quota": PatternUsageQuota,
	"pattern-billing-settings": PatternBillingSettings,
} satisfies Record<string, PreviewComponent>;
