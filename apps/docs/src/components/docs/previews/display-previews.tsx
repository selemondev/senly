"use client";
import { AspectRatio } from "@senly/ui/react/aspect-ratio";
import { Avatar, AvatarFallback, AvatarImage } from "@senly/ui/react/avatar";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Calendar } from "@senly/ui/react/calendar";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@senly/ui/react/card";
import {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
} from "@senly/ui/react/carousel";
import {
	type ChartConfig,
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/react/chart";
import { DatePicker } from "@senly/ui/react/date-picker";
import {
	type DateRange,
	DateRangePicker,
} from "@senly/ui/react/date-range-picker";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import { Kbd } from "@senly/ui/react/kbd";
import { Progress } from "@senly/ui/react/progress";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@senly/ui/react/resizable";
import { ScrollArea } from "@senly/ui/react/scroll-area";
import { Separator } from "@senly/ui/react/separator";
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
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Table,
	TableBody,
	TableCaption,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import { CreditCard, FileText, Users } from "lucide-react";
import { useState } from "react";
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	Cell,
	Line,
	LineChart,
	XAxis,
} from "recharts";

import type { PreviewComponent } from "../component-preview";
import { CurrencyCode, useExampleCurrency } from "../example-currency";

function AspectRatioDefault() {
	return (
		<div className="w-full max-w-sm">
			<AspectRatio ratio={16 / 9}>
				<div className="flex size-full items-center justify-center rounded-lg border border-fd-border bg-fd-muted/40 text-xs font-medium text-fd-muted-foreground">
					16 : 9 preview container
				</div>
			</AspectRatio>
		</div>
	);
}

function AvatarDefault() {
	return (
		<div className="flex items-center gap-3">
			<Avatar>
				<AvatarImage
					src="https://api.dicebear.com/9.x/initials/svg?seed=EB"
					alt="Elena Brooks"
				/>
				<AvatarFallback>EB</AvatarFallback>
			</Avatar>
			<Avatar>
				<AvatarFallback>KS</AvatarFallback>
			</Avatar>
			<Avatar>
				<AvatarFallback>ML</AvatarFallback>
			</Avatar>
		</div>
	);
}

function CalendarDefault() {
	const [selected, setSelected] = useState<Date | undefined>(new Date());
	return (
		<div className="rounded-xl bg-[var(--senly-color-card)] p-2 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Calendar mode="single" selected={selected} onSelect={setSelected} />
		</div>
	);
}

function CalendarRange() {
	const today = new Date();
	const nextWeek = new Date(today);
	nextWeek.setDate(today.getDate() + 6);
	const [range, setRange] = useState<DateRange | undefined>({
		from: today,
		to: nextWeek,
	});
	return (
		<div className="rounded-xl bg-[var(--senly-color-card)] p-2 shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<Calendar mode="range" selected={range} onSelect={setRange} />
		</div>
	);
}

const STATUS_SUCCESS_STYLE = {
	backgroundColor: "var(--senly-color-success-subtle)",
	color: "var(--senly-color-success-subtle-foreground)",
	borderColor:
		"color-mix(in srgb, var(--senly-color-success) 24%, transparent)",
} as const;

const STATUS_INFO_STYLE = {
	backgroundColor: "var(--senly-color-info-subtle)",
	color: "var(--senly-color-info-subtle-foreground)",
	borderColor: "color-mix(in srgb, var(--senly-color-info) 28%, transparent)",
} as const;

function CardDefault() {
	return (
		<div className="w-full max-w-sm">
			<Card>
				<CardHeader>
					<CardTitle>Growth plan</CardTitle>
					<CardDescription>Billed monthly per workspace.</CardDescription>
					<CardAction>
						<Badge variant="outline" style={STATUS_SUCCESS_STYLE}>
							<span
								className="size-1.5 rounded-full"
								style={{ backgroundColor: "var(--senly-color-success)" }}
								aria-hidden="true"
							/>
							Active
						</Badge>
					</CardAction>
				</CardHeader>
				<CardContent>
					<p className="text-sm text-fd-muted-foreground">
						Includes 25,000 metered API events and priority support.
					</p>
				</CardContent>
				<CardFooter>
					<Button size="sm">Manage subscription</Button>
				</CardFooter>
			</Card>
		</div>
	);
}

const PLANS = [
	{
		name: "Starter",
		price: "19",
		period: "/ month",
		note: "Up to 5,000 metered events and 2 team seats.",
	},
	{
		name: "Growth",
		price: "49",
		period: "/ month",
		note: "Up to 25,000 metered events, webhooks, and priority support.",
	},
	{
		name: "Scale",
		price: "199",
		period: "/ month",
		note: "Unlimited workspaces, custom SLA, and dedicated onboarding.",
	},
];

function CarouselDefault() {
	return (
		<div className="w-full max-w-md px-12">
			<Carousel opts={{ align: "start", loop: true }}>
				<CarouselContent className="-ml-4">
					{PLANS.map((plan) => (
						<CarouselItem key={plan.name} className="pl-4">
							<Card>
								<CardHeader>
									<CardTitle>{plan.name}</CardTitle>
									<CardDescription>
										<span className="text-base font-semibold text-fd-foreground tabular-nums">
											<CurrencyCode /> {plan.price}
										</span>{" "}
										{plan.period}
									</CardDescription>
								</CardHeader>
								<CardContent>
									<p className="text-xs leading-relaxed text-fd-muted-foreground">
										{plan.note}
									</p>
								</CardContent>
							</Card>
						</CarouselItem>
					))}
				</CarouselContent>
				<CarouselPrevious className="-left-11 shadow-xs" />
				<CarouselNext className="-right-11 shadow-xs" />
			</Carousel>
		</div>
	);
}

const CHART_DATA = [
	{ month: "Jan", primary: 14200, secondary: 8900 },
	{ month: "Feb", primary: 16800, secondary: 9400 },
	{ month: "Mar", primary: 19100, secondary: 11200 },
	{ month: "Apr", primary: 21400, secondary: 12600 },
];

const CASHFLOW_DATA = [
	{ month: "Jan", primary: 14200 },
	{ month: "Feb", primary: 16800 },
	{ month: "Mar", primary: 15100 },
	{ month: "Apr", primary: 21400 },
	{ month: "May", primary: 18900 },
	{ month: "Jun", primary: 24600 },
];

function ChartDefault() {
	const currency = useExampleCurrency();
	const CASHFLOW_CONFIG: ChartConfig = {
		primary: { label: `Settled (${currency})`, color: "#10b981" },
	};
	const [activeIdx, setActiveIdx] = useState<number>(5);

	return (
		<div className="w-full max-w-lg">
			<Card>
				<CardHeader>
					<div className="flex items-start justify-between gap-3">
						<div>
							<CardDescription>
								Cash flow · <CurrencyCode />
							</CardDescription>
							<div className="mt-1 flex items-baseline gap-2.5">
								<CardTitle className="font-mono text-2xl tracking-tight">
									<CurrencyCode /> 111,000.00
								</CardTitle>
								<Badge variant="outline" style={STATUS_SUCCESS_STYLE}>
									+14.8%
								</Badge>
							</div>
						</div>
						<div className="text-right">
							<p className="text-[11px] text-fd-muted-foreground">
								Monthly avg
							</p>
							<p className="mt-0.5 font-mono text-xs font-medium text-fd-foreground">
								<CurrencyCode /> 18,500.00
							</p>
						</div>
					</div>
				</CardHeader>
				<CardContent>
					<ChartContainer config={CASHFLOW_CONFIG} style={{ height: 220 }}>
						<BarChart
							data={CASHFLOW_DATA}
							barCategoryGap="24%"
							onMouseMove={(state) => {
								const idx = state?.activeTooltipIndex;
								if (Number.isInteger(idx)) {
									setActiveIdx(Number(idx));
								}
							}}
							onMouseLeave={() => setActiveIdx(5)}
						>
							<CartesianGrid
								vertical={false}
								strokeDasharray="3 3"
								strokeOpacity={0.22}
							/>
							<XAxis
								dataKey="month"
								tickLine={false}
								axisLine={false}
								tickMargin={8}
							/>
							<ChartTooltip cursor={false} content={<ChartTooltipContent />} />
							<Bar
								dataKey="primary"
								radius={[6, 6, 6, 6]}
								background={{ fill: "var(--senly-color-muted)", radius: 6 }}
							>
								{CASHFLOW_DATA.map((entry, idx) => (
									<Cell
										key={entry.month}
										fill={
											idx === activeIdx
												? "#10b981"
												: "color-mix(in srgb, #10b981 30%, var(--senly-color-muted))"
										}
									/>
								))}
							</Bar>
						</BarChart>
					</ChartContainer>
				</CardContent>
			</Card>
		</div>
	);
}

const AREA_COMPARE_DATA = [
	{ day: "Mon", current: 5400, prior: 4200 },
	{ day: "Tue", current: 6800, prior: 5100 },
	{ day: "Wed", current: 6100, prior: 5800 },
	{ day: "Thu", current: 8400, prior: 6200 },
	{ day: "Fri", current: 9600, prior: 7400 },
	{ day: "Sat", current: 7900, prior: 6500 },
	{ day: "Sun", current: 10800, prior: 7800 },
];

function ChartArea() {
	const currency = useExampleCurrency();
	const AREA_COMPARE_CONFIG: ChartConfig = {
		current: { label: `This week (${currency})`, color: "#2563eb" },
		prior: { label: `Last week (${currency})`, color: "#94a3b8" },
	};
	return (
		<div className="w-full max-w-lg">
			<Card>
				<CardHeader>
					<div className="flex flex-wrap items-start justify-between gap-3">
						<div>
							<CardDescription>Weekly settled volume</CardDescription>
							<div className="mt-1 flex items-baseline gap-2.5">
								<CardTitle className="font-mono text-2xl tracking-tight">
									<CurrencyCode /> 55,000.00
								</CardTitle>
								<Badge variant="outline" style={STATUS_SUCCESS_STYLE}>
									+27.9%
								</Badge>
							</div>
						</div>
						<div className="flex items-center gap-3 text-[11px] text-fd-muted-foreground">
							<span className="inline-flex items-center gap-1.5">
								<span
									className="size-2 rounded-full bg-[#2563eb]"
									aria-hidden="true"
								/>
								This week
							</span>
							<span className="inline-flex items-center gap-1.5">
								<span
									className="size-2 rounded-full bg-[#94a3b8]"
									aria-hidden="true"
								/>
								Last week
							</span>
						</div>
					</div>
				</CardHeader>
				<CardContent>
					<ChartContainer config={AREA_COMPARE_CONFIG} style={{ height: 220 }}>
						<AreaChart data={AREA_COMPARE_DATA}>
							<defs>
								<linearGradient
									id="senlyAreaCurrent"
									x1="0"
									y1="0"
									x2="0"
									y2="1"
								>
									<stop offset="0%" stopColor="#2563eb" stopOpacity={0.28} />
									<stop offset="100%" stopColor="#2563eb" stopOpacity={0.0} />
								</linearGradient>
							</defs>
							<CartesianGrid
								vertical={false}
								strokeDasharray="3 3"
								strokeOpacity={0.22}
							/>
							<XAxis
								dataKey="day"
								tickLine={false}
								axisLine={false}
								tickMargin={8}
							/>
							<ChartTooltip content={<ChartTooltipContent />} />
							<Area
								type="monotone"
								dataKey="prior"
								stroke="#94a3b8"
								strokeDasharray="4 4"
								strokeWidth={1.75}
								fill="#94a3b8"
								fillOpacity={0.04}
							/>
							<Area
								type="monotone"
								dataKey="current"
								stroke="#2563eb"
								strokeWidth={2.25}
								fill="url(#senlyAreaCurrent)"
							/>
						</AreaChart>
					</ChartContainer>
				</CardContent>
			</Card>
		</div>
	);
}

function ChartLine() {
	const currency = useExampleCurrency();
	const CHART_CONFIG: ChartConfig = {
		primary: {
			label: `${currency} volume`,
			color: "var(--senly-color-primary, #ff5800)",
		},
		secondary: {
			label: `${currency === "USD" ? "EUR" : "USD"} volume`,
			color: "var(--senly-color-muted-foreground, #71717a)",
		},
	};
	return (
		<div className="w-full max-w-lg">
			<Card>
				<CardHeader>
					<CardTitle>Currency comparison</CardTitle>
					<CardDescription>
						<CurrencyCode /> and <CurrencyCode secondary /> volume tracked
						separately
					</CardDescription>
				</CardHeader>
				<CardContent>
					<ChartContainer config={CHART_CONFIG} style={{ height: 210 }}>
						<LineChart data={CHART_DATA}>
							<CartesianGrid
								vertical={false}
								strokeDasharray="3 3"
								strokeOpacity={0.25}
							/>
							<XAxis dataKey="month" tickLine={false} axisLine={false} />
							<ChartTooltip content={<ChartTooltipContent />} />
							<ChartLegend content={<ChartLegendContent />} />
							<Line
								type="monotone"
								dataKey="primary"
								stroke="var(--color-primary)"
								strokeWidth={2}
								dot={{ r: 3 }}
							/>
							<Line
								type="monotone"
								dataKey="secondary"
								stroke="var(--color-secondary)"
								strokeWidth={2}
								dot={{ r: 3 }}
							/>
						</LineChart>
					</ChartContainer>
				</CardContent>
			</Card>
		</div>
	);
}

const STACKED_DATA = [
	{ month: "Jan", base: 9200, usage: 5000 },
	{ month: "Feb", base: 10400, usage: 6400 },
	{ month: "Mar", base: 11800, usage: 7300 },
	{ month: "Apr", base: 13200, usage: 8200 },
];

function ChartStacked() {
	const currency = useExampleCurrency();
	const STACKED_CONFIG: ChartConfig = {
		base: {
			label: `Base plans (${currency})`,
			color: "var(--senly-color-primary, #ff5800)",
		},
		usage: {
			label: `Metered usage (${currency})`,
			color: "var(--senly-color-info, #2563eb)",
		},
	};
	return (
		<div className="w-full max-w-lg">
			<Card>
				<CardHeader>
					<CardTitle>
						<CurrencyCode /> revenue breakdown
					</CardTitle>
					<CardDescription>
						Base subscriptions plus metered overages
					</CardDescription>
				</CardHeader>
				<CardContent>
					<ChartContainer config={STACKED_CONFIG} style={{ height: 210 }}>
						<BarChart data={STACKED_DATA}>
							<CartesianGrid
								vertical={false}
								strokeDasharray="3 3"
								strokeOpacity={0.25}
							/>
							<XAxis dataKey="month" tickLine={false} axisLine={false} />
							<ChartTooltip content={<ChartTooltipContent />} />
							<ChartLegend content={<ChartLegendContent />} />
							<Bar
								dataKey="base"
								stackId="primary"
								fill="var(--color-base)"
								radius={[0, 0, 4, 4]}
							/>
							<Bar
								dataKey="usage"
								stackId="primary"
								fill="var(--color-usage)"
								radius={[4, 4, 0, 0]}
							/>
						</BarChart>
					</ChartContainer>
				</CardContent>
			</Card>
		</div>
	);
}

function DatePickerDefault() {
	const [date, setDate] = useState<Date | undefined>(new Date());
	return (
		<div className="w-full max-w-xs">
			<DatePicker
				value={date}
				onChange={setDate}
				placeholder="Pick a due date"
			/>
		</div>
	);
}

function DateRangePickerDefault() {
	const [range, setRange] = useState<DateRange>({
		from: undefined,
		to: undefined,
	});
	return (
		<DateRangePicker
			title="Reporting window"
			startLabel="From"
			endLabel="To"
			value={range}
			onChange={setRange}
		/>
	);
}

function DateTimePickerDefault() {
	const [value, setValue] = useState("2026-06-01T09:00");
	return (
		<div className="w-full max-w-sm">
			<DateTimePicker value={value} onValueChange={setValue} clearable />
		</div>
	);
}

function DateTimePickerDateOnly() {
	const [value, setValue] = useState("2026-06-01");
	return (
		<div className="w-full max-w-xs">
			<DateTimePicker
				mode="date"
				value={value}
				onValueChange={setValue}
				clearable
			/>
		</div>
	);
}

function KbdDefault() {
	return (
		<div className="flex flex-wrap items-center gap-4 text-sm text-fd-muted-foreground">
			<span className="inline-flex items-center gap-1">
				Search <Kbd>⌘</Kbd>
				<Kbd>K</Kbd>
			</span>
			<span className="inline-flex items-center gap-1">
				Save <Kbd>⌘</Kbd>
				<Kbd>S</Kbd>
			</span>
			<span className="inline-flex items-center gap-1">
				Close <Kbd>Esc</Kbd>
			</span>
		</div>
	);
}

function ProgressDefault() {
	return (
		<div className="w-full max-w-sm space-y-2">
			<div className="flex justify-between text-xs text-fd-muted-foreground">
				<span>Monthly API quota</span>
				<span className="font-mono">68%</span>
			</div>
			<Progress value={68} max={100} aria-label="Monthly API quota" />
		</div>
	);
}

function ProgressStates() {
	return (
		<div className="grid w-full max-w-sm gap-4">
			<Progress value={25} max={100} aria-label="25 percent complete" />
			<Progress value={75} max={100} aria-label="75 percent complete" />
			<Progress value={null} aria-label="Loading" />
		</div>
	);
}

function ResizableDefault() {
	return (
		<div className="h-44 w-full">
			<ResizablePanelGroup orientation="horizontal">
				<ResizablePanel defaultSize="40%" minSize="25%">
					<div className="flex size-full items-center justify-center bg-fd-muted/25 p-4 text-xs font-medium text-fd-muted-foreground">
						Invoice list
					</div>
				</ResizablePanel>
				<ResizableHandle withHandle />
				<ResizablePanel defaultSize="60%">
					<div className="flex size-full items-center justify-center p-4 text-xs font-medium text-fd-muted-foreground">
						Invoice detail pane
					</div>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}

const EVENTS = [
	"invoice.paid",
	"invoice.finalized",
	"subscription.created",
	"subscription.renewed",
	"refund.succeeded",
	"payout.settled",
	"customer.updated",
];

function ScrollAreaDefault() {
	return (
		<div className="w-full max-w-xs rounded-xl bg-[var(--senly-color-card)] shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<ScrollArea style={{ height: 180 }}>
				<div className="p-3">
					{EVENTS.map((event, idx) => (
						<div key={event}>
							<div className="py-2 font-mono text-xs">{event}</div>
							{idx < EVENTS.length - 1 ? <Separator /> : null}
						</div>
					))}
				</div>
			</ScrollArea>
		</div>
	);
}

function SeparatorDefault() {
	return (
		<div className="w-full max-w-sm space-y-3 text-sm">
			<div className="flex justify-between">
				<span className="text-fd-muted-foreground">Subtotal</span>
				<span className="font-mono">
					<CurrencyCode /> 48.00
				</span>
			</div>
			<Separator />
			<div className="flex justify-between font-medium">
				<span>Total due</span>
				<span className="font-mono">
					<CurrencyCode /> 48.00
				</span>
			</div>
		</div>
	);
}

function SeparatorVertical() {
	return (
		<div className="flex h-5 items-center gap-3 text-xs text-fd-muted-foreground">
			<span>Invoices</span>
			<Separator orientation="vertical" />
			<span>Subscriptions</span>
			<Separator orientation="vertical" />
			<span>Payouts</span>
		</div>
	);
}

function SidebarDefault() {
	const [active, setActive] = useState("invoices");
	return (
		<div className="h-72 w-full min-w-0 overflow-hidden bg-fd-background">
			<SidebarProvider defaultOpen className="h-full min-w-0">
				<Sidebar
					collapsible="icon"
					className="group/sb max-w-[13.5rem] data-[state=collapsed]:max-w-[3rem]"
				>
					<SidebarHeader className="flex items-center gap-2 overflow-hidden whitespace-nowrap group-data-[state=collapsed]/sb:justify-center group-data-[state=collapsed]/sb:px-2">
						<span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand-deep text-[11px] font-semibold text-white">
							A
						</span>
						<span className="truncate text-xs font-semibold group-data-[state=collapsed]/sb:hidden">
							Acme Billing
						</span>
					</SidebarHeader>
					<SidebarContent className="overflow-x-hidden">
						<SidebarGroup>
							<SidebarGroupLabel className="truncate">
								Billing
							</SidebarGroupLabel>
							<SidebarMenu>
								<SidebarMenuItem>
									<SidebarMenuButton
										isActive={active === "invoices"}
										tooltip="Invoices"
										className="overflow-hidden whitespace-nowrap"
										onClick={() => setActive("invoices")}
									>
										<FileText className="size-4 shrink-0" aria-hidden="true" />
										<span className="truncate">Invoices</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
								<SidebarMenuItem>
									<SidebarMenuButton
										isActive={active === "customers"}
										tooltip="Customers"
										className="overflow-hidden whitespace-nowrap"
										onClick={() => setActive("customers")}
									>
										<Users className="size-4 shrink-0" aria-hidden="true" />
										<span className="truncate">Customers</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
								<SidebarMenuItem>
									<SidebarMenuButton
										isActive={active === "payouts"}
										tooltip="Payouts"
										className="overflow-hidden whitespace-nowrap"
										onClick={() => setActive("payouts")}
									>
										<CreditCard
											className="size-4 shrink-0"
											aria-hidden="true"
										/>
										<span className="truncate">Payouts</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							</SidebarMenu>
						</SidebarGroup>
					</SidebarContent>
					<SidebarSeparator />
					<SidebarFooter className="overflow-hidden whitespace-nowrap group-data-[state=collapsed]/sb:flex group-data-[state=collapsed]/sb:justify-center">
						<span className="truncate text-xs text-fd-muted-foreground">
							v1.0
						</span>
					</SidebarFooter>
				</Sidebar>
				<SidebarInset className="min-w-0 flex-1 bg-fd-card/40">
					<div className="flex min-w-0 items-center gap-2 border-b border-fd-border px-3 py-2">
						<SidebarTrigger />
						<span className="truncate text-xs font-medium capitalize">
							{active}
						</span>
					</div>
					<div className="min-w-0 p-4 text-xs text-fd-muted-foreground">
						<p className="truncate">Viewing {active} workspace data.</p>
					</div>
				</SidebarInset>
			</SidebarProvider>
		</div>
	);
}

function SkeletonDefault() {
	return (
		<div className="flex w-full max-w-sm items-center gap-3">
			<Skeleton style={{ height: 40, width: 40, borderRadius: "9999px" }} />
			<div className="flex-1 space-y-2">
				<Skeleton style={{ height: 14, width: "60%" }} />
				<Skeleton style={{ height: 12, width: "85%" }} />
			</div>
		</div>
	);
}

const INVOICES = [
	{
		id: "INV-1042",
		customer: "Elena Brooks",
		status: "Paid",
		amount: "240.00",
	},
	{
		id: "INV-1043",
		customer: "Kenji Sato",
		status: "Open",
		amount: "120.00",
	},
	{
		id: "INV-1044",
		customer: "Marta Silva",
		status: "Paid",
		amount: "480.00",
	},
];

function TableDefault() {
	return (
		<div className="w-full">
			<Table>
				<TableCaption>
					Recent <CurrencyCode /> invoices
				</TableCaption>
				<TableHeader>
					<TableRow>
						<TableHead>Invoice</TableHead>
						<TableHead>Customer</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Amount</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{INVOICES.map((inv) => (
						<TableRow key={inv.id}>
							<TableCell className="font-mono">{inv.id}</TableCell>
							<TableCell>{inv.customer}</TableCell>
							<TableCell>
								<Badge
									variant="outline"
									style={
										inv.status === "Paid"
											? STATUS_SUCCESS_STYLE
											: STATUS_INFO_STYLE
									}
								>
									<span
										className="size-1.5 rounded-full"
										style={{
											backgroundColor:
												inv.status === "Paid"
													? "var(--senly-color-success)"
													: "var(--senly-color-info)",
										}}
										aria-hidden="true"
									/>
									{inv.status}
								</Badge>
							</TableCell>
							<TableCell className="font-mono">
								<CurrencyCode /> {inv.amount}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
				<TableFooter>
					<TableRow>
						<TableCell colSpan={3}>
							Total (<CurrencyCode />)
						</TableCell>
						<TableCell className="font-mono">
							<CurrencyCode /> 840.00
						</TableCell>
					</TableRow>
				</TableFooter>
			</Table>
		</div>
	);
}

function TableCompact() {
	return (
		<div className="w-full">
			<Table density="compact" stickyFirstColumn>
				<TableHeader>
					<TableRow>
						<TableHead>Invoice</TableHead>
						<TableHead>Customer</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Amount</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{INVOICES.map((inv) => (
						<TableRow key={inv.id}>
							<TableCell className="font-mono">{inv.id}</TableCell>
							<TableCell>{inv.customer}</TableCell>
							<TableCell>{inv.status}</TableCell>
							<TableCell className="font-mono">
								<CurrencyCode /> {inv.amount}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function AspectRatioSquare() {
	return (
		<div className="w-36">
			<AspectRatio ratio={1}>
				<div className="flex size-full items-center justify-center rounded-lg border border-fd-border bg-[var(--senly-color-card)] text-xs font-medium text-fd-muted-foreground">
					1 : 1
				</div>
			</AspectRatio>
		</div>
	);
}

function AspectRatioClassic() {
	return (
		<div className="w-48">
			<AspectRatio ratio={4 / 3}>
				<div className="flex size-full items-center justify-center rounded-lg border border-fd-border bg-[var(--senly-color-card)] text-xs font-medium text-fd-muted-foreground">
					4 : 3
				</div>
			</AspectRatio>
		</div>
	);
}

function AvatarGroup() {
	return (
		<div className="flex items-center -space-x-2">
			{["EB", "KS", "ML", "+4"].map((label) => (
				<Avatar key={label} className="ring-2 ring-[var(--senly-color-card)]">
					<AvatarFallback>{label}</AvatarFallback>
				</Avatar>
			))}
		</div>
	);
}

function CardMetric() {
	return (
		<div className="w-full max-w-xs">
			<Card>
				<CardHeader>
					<CardDescription>
						Settled this month (<CurrencyCode />)
					</CardDescription>
					<CardTitle className="font-mono text-2xl">
						<CurrencyCode /> 24,890.00
					</CardTitle>
					<CardAction>
						<Badge variant="outline" style={STATUS_SUCCESS_STYLE}>
							+14.2%
						</Badge>
					</CardAction>
				</CardHeader>
			</Card>
		</div>
	);
}

function CarouselMulti() {
	return (
		<div className="w-full max-w-md px-12">
			<Carousel opts={{ align: "start" }}>
				<CarouselContent className="-ml-3">
					{PLANS.map((plan) => (
						<CarouselItem key={plan.name} className="basis-1/2 pl-3">
							<Card>
								<CardHeader>
									<CardTitle className="text-sm">{plan.name}</CardTitle>
									<CardDescription className="tabular-nums">
										<CurrencyCode /> {plan.price}
									</CardDescription>
								</CardHeader>
							</Card>
						</CarouselItem>
					))}
				</CarouselContent>
				<CarouselPrevious className="-left-11 shadow-xs" />
				<CarouselNext className="-right-11 shadow-xs" />
			</Carousel>
		</div>
	);
}

function DatePickerRestricted() {
	const [date, setDate] = useState<Date | undefined>();
	return (
		<div className="w-full max-w-xs">
			<DatePicker
				value={date}
				onChange={setDate}
				minDate={new Date()}
				placeholder="Future dates only"
			/>
		</div>
	);
}

function DateRangePickerPreselected() {
	const end = new Date();
	const start = new Date();
	start.setDate(end.getDate() - 13);
	const [range, setRange] = useState<DateRange>({ from: start, to: end });
	return (
		<DateRangePicker
			title="Last 14 days"
			startLabel="Start"
			endLabel="End"
			value={range}
			onChange={setRange}
		/>
	);
}

function KbdInButton() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Button variant="outline" size="sm">
				Quick search <Kbd>⌘</Kbd>
				<Kbd>K</Kbd>
			</Button>
			<Button variant="secondary" size="sm">
				New invoice <Kbd>N</Kbd>
			</Button>
		</div>
	);
}

function ResizableVertical() {
	return (
		<div className="h-48 w-full">
			<ResizablePanelGroup orientation="vertical">
				<ResizablePanel defaultSize="45%" minSize="25%">
					<div className="flex size-full items-center justify-center bg-[var(--senly-color-card)] p-3 text-xs font-medium text-fd-muted-foreground">
						Summary header
					</div>
				</ResizablePanel>
				<ResizableHandle withHandle />
				<ResizablePanel defaultSize="55%">
					<div className="flex size-full items-center justify-center p-3 text-xs font-medium text-fd-muted-foreground">
						Line items table
					</div>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}

function ScrollAreaHorizontal() {
	return (
		<div className="w-full max-w-sm rounded-xl bg-[var(--senly-color-card)] shadow-[0_1px_3px_rgb(0_0_0/6%),inset_0_0_0_1px_var(--senly-color-border)]">
			<ScrollArea>
				<div className="flex w-max items-center gap-2 p-3">
					{EVENTS.map((event) => (
						<span
							key={event}
							className="shrink-0 rounded-md border border-fd-border bg-fd-muted/40 px-2.5 py-1 font-mono text-xs"
						>
							{event}
						</span>
					))}
				</div>
			</ScrollArea>
		</div>
	);
}

function SidebarCollapsed() {
	const [active, setActive] = useState("invoices");
	return (
		<div className="h-64 w-full min-w-0 overflow-hidden bg-fd-background">
			<SidebarProvider defaultOpen={false} className="h-full min-w-0">
				<Sidebar
					collapsible="icon"
					className="group/sb max-w-[13rem] data-[state=collapsed]:max-w-[3rem]"
				>
					<SidebarHeader className="flex items-center gap-2 overflow-hidden whitespace-nowrap group-data-[state=collapsed]/sb:justify-center group-data-[state=collapsed]/sb:px-2">
						<span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand-deep text-[11px] font-semibold text-white">
							A
						</span>
						<span className="truncate text-xs font-semibold group-data-[state=collapsed]/sb:hidden">
							Acme Billing
						</span>
					</SidebarHeader>
					<SidebarContent className="overflow-x-hidden">
						<SidebarGroup>
							<SidebarMenu>
								<SidebarMenuItem>
									<SidebarMenuButton
										isActive={active === "invoices"}
										tooltip="Invoices"
										onClick={() => setActive("invoices")}
									>
										<FileText className="size-4 shrink-0" aria-hidden="true" />
										<span className="truncate">Invoices</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
								<SidebarMenuItem>
									<SidebarMenuButton
										isActive={active === "customers"}
										tooltip="Customers"
										onClick={() => setActive("customers")}
									>
										<Users className="size-4 shrink-0" aria-hidden="true" />
										<span className="truncate">Customers</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							</SidebarMenu>
						</SidebarGroup>
					</SidebarContent>
				</Sidebar>
				<SidebarInset className="min-w-0 flex-1 bg-fd-card/40">
					<div className="flex min-w-0 items-center gap-2 border-b border-fd-border px-3 py-2">
						<SidebarTrigger />
						<span className="truncate text-xs font-medium capitalize">
							{active}
						</span>
					</div>
					<div className="p-4 text-xs text-fd-muted-foreground">
						Starts collapsed to an icon rail. Click the toggle to expand.
					</div>
				</SidebarInset>
			</SidebarProvider>
		</div>
	);
}

function SkeletonCard() {
	return (
		<div className="w-full max-w-xs">
			<Card>
				<CardHeader>
					<Skeleton style={{ height: 16, width: "50%" }} />
					<Skeleton style={{ height: 12, width: "75%" }} />
				</CardHeader>
				<CardContent className="space-y-2">
					<Skeleton style={{ height: 48, width: "100%" }} />
				</CardContent>
			</Card>
		</div>
	);
}

export const DISPLAY_PREVIEWS = {
	"aspect-ratio": AspectRatioDefault,
	"aspect-ratio-square": AspectRatioSquare,
	"aspect-ratio-classic": AspectRatioClassic,
	avatar: AvatarDefault,
	"avatar-group": AvatarGroup,
	calendar: CalendarDefault,
	"calendar-range": CalendarRange,
	card: CardDefault,
	"card-metric": CardMetric,
	carousel: CarouselDefault,
	"carousel-multi": CarouselMulti,
	chart: ChartDefault,
	"chart-area": ChartArea,
	"chart-line": ChartLine,
	"chart-stacked": ChartStacked,
	"date-picker": DatePickerDefault,
	"date-picker-restricted": DatePickerRestricted,
	"date-range-picker": DateRangePickerDefault,
	"date-range-picker-preselected": DateRangePickerPreselected,
	"date-time-picker": DateTimePickerDefault,
	"date-time-picker-date": DateTimePickerDateOnly,
	kbd: KbdDefault,
	"kbd-in-button": KbdInButton,
	progress: ProgressDefault,
	"progress-states": ProgressStates,
	resizable: ResizableDefault,
	"resizable-vertical": ResizableVertical,
	"scroll-area": ScrollAreaDefault,
	"scroll-area-horizontal": ScrollAreaHorizontal,
	separator: SeparatorDefault,
	"separator-vertical": SeparatorVertical,
	sidebar: SidebarDefault,
	"sidebar-collapsed": SidebarCollapsed,
	skeleton: SkeletonDefault,
	"skeleton-card": SkeletonCard,
	table: TableDefault,
	"table-compact": TableCompact,
} satisfies Record<string, PreviewComponent>;
