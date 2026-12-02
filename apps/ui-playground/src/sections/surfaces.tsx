import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { AspectRatio } from "@senly/ui/react/aspect-ratio";
import { Avatar, AvatarFallback, AvatarImage } from "@senly/ui/react/avatar";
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
import {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
} from "@senly/ui/react/carousel";
import type { ChartConfig } from "@senly/ui/react/chart";
import {
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "@senly/ui/react/chart";
import { Kbd } from "@senly/ui/react/kbd";
import { Progress } from "@senly/ui/react/progress";
import { Separator } from "@senly/ui/react/separator";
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
import { toast } from "@senly/ui/react/toast";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";

import { Panel, Row, Section, Stack } from "../harness";

const AVATAR_SRC =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#ff5800"/><circle cx="32" cy="24" r="11" fill="#fff"/><path d="M12 56c2-12 10-18 20-18s18 6 20 18z" fill="#fff"/></svg>',
	);

const INVOICES = [
	{ id: "INV-001", status: "Paid", method: "Card", amount: "$250.00" },
	{
		id: "INV-002",
		status: "Pending",
		method: "Bank transfer",
		amount: "$150.00",
	},
	{ id: "INV-003", status: "Unpaid", method: "Card", amount: "$350.00" },
	{ id: "INV-004", status: "Paid", method: "PayPal", amount: "$450.00" },
];

const CHART_DATA = [
	{ month: "Jan", desktop: 186, mobile: 80 },
	{ month: "Feb", desktop: 305, mobile: 200 },
	{ month: "Mar", desktop: 237, mobile: 120 },
	{ month: "Apr", desktop: 73, mobile: 190 },
	{ month: "May", desktop: 209, mobile: 130 },
	{ month: "Jun", desktop: 214, mobile: 140 },
];

const CHART_CONFIG: ChartConfig = {
	desktop: { label: "Desktop", color: "var(--senly-color-primary)" },
	mobile: { label: "Mobile", color: "var(--senly-color-muted-foreground)" },
};

const SLIDES = ["One", "Two", "Three", "Four", "Five"];

export function SurfacesSections() {
	return (
		<>
			<Section
				title="Badge"
				description="Compact status label in brand, secondary, outline, and destructive tones."
			>
				<Panel>
					<Row>
						<Badge>Brand</Badge>
						<Badge variant="secondary">Secondary</Badge>
						<Badge variant="outline">Outline</Badge>
						<Badge variant="destructive">Overdue</Badge>
					</Row>
				</Panel>
			</Section>

			<Section
				title="Card"
				description="Composable surface with soft layered elevation and header, content, and footer slots."
			>
				<Panel>
					<Card style={{ maxWidth: "22rem" }}>
						<CardHeader>
							<CardTitle>Upgrade to Pro</CardTitle>
							<CardDescription>
								Unlock higher limits and priority support.
							</CardDescription>
							<CardAction>
								<Badge variant="secondary">Popular</Badge>
							</CardAction>
						</CardHeader>
						<CardContent>
							Billed monthly. Cancel anytime from your dashboard.
						</CardContent>
						<CardFooter>
							<Button size="sm">Upgrade</Button>
							<Button size="sm" variant="ghost">
								Maybe later
							</Button>
						</CardFooter>
					</Card>
				</Panel>
			</Section>

			<Section
				title="Alert"
				description="Inline callout with title and description in default and destructive tones."
			>
				<Panel>
					<Stack maxWidth="28rem">
						<Alert>
							<AlertTitle>Heads up</AlertTitle>
							<AlertDescription>
								You can add components to your app using the CLI.
							</AlertDescription>
						</Alert>
						<Alert variant="destructive">
							<AlertTitle>Payment failed</AlertTitle>
							<AlertDescription>
								Your card was declined. Update your billing details to continue.
							</AlertDescription>
						</Alert>
					</Stack>
				</Panel>
			</Section>

			<Section
				title="Avatar"
				description="Image with a fallback that renders when the source is missing or broken."
			>
				<Panel>
					<Row>
						<Avatar>
							<AvatarImage src={AVATAR_SRC} alt="Senly" />
							<AvatarFallback>SN</AvatarFallback>
						</Avatar>
						<Avatar>
							<AvatarImage src="/does-not-exist.png" alt="Broken" />
							<AvatarFallback>BR</AvatarFallback>
						</Avatar>
						<Avatar>
							<AvatarFallback>AB</AvatarFallback>
						</Avatar>
					</Row>
				</Panel>
			</Section>

			<Section
				title="Skeleton"
				description="Shimmering placeholder blocks for loading states."
			>
				<Panel>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: "0.75rem",
							maxWidth: "22rem",
						}}
					>
						<Skeleton
							style={{
								width: "2.5rem",
								height: "2.5rem",
								borderRadius: "999px",
							}}
						/>
						<div style={{ display: "grid", gap: "0.5rem", flex: 1 }}>
							<Skeleton style={{ height: "0.875rem", width: "70%" }} />
							<Skeleton style={{ height: "0.875rem", width: "45%" }} />
						</div>
					</div>
				</Panel>
				<Panel label="Block">
					<Skeleton style={{ height: "7rem", maxWidth: "22rem" }} />
				</Panel>
			</Section>

			<Section
				title="Separator"
				description="Hairline divider for grouping content, horizontal or vertical."
			>
				<Panel>
					<div style={{ maxWidth: "22rem" }}>
						<div style={{ fontWeight: 500 }}>Account</div>
						<Separator style={{ marginBlock: "0.75rem" }} />
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: "0.75rem",
							}}
						>
							<span>Profile</span>
							<Separator orientation="vertical" style={{ height: "1rem" }} />
							<span>Billing</span>
							<Separator orientation="vertical" style={{ height: "1rem" }} />
							<span>Team</span>
						</div>
					</div>
				</Panel>
			</Section>

			<Section
				title="Progress"
				description="Determinate progress bar at several completion values."
			>
				<Panel>
					<Stack maxWidth="22rem">
						<Progress value={25} aria-label="25 percent" />
						<Progress value={60} aria-label="60 percent" />
						<Progress value={100} aria-label="100 percent" />
					</Stack>
				</Panel>
			</Section>

			<Section
				title="Kbd"
				description="Keyboard key caps for documenting shortcuts."
			>
				<Panel>
					<Row>
						<Kbd>⌘</Kbd>
						<Kbd>K</Kbd>
						<Kbd>Shift</Kbd>
						<Kbd>Enter</Kbd>
						<span>
							<Kbd>Ctrl</Kbd> + <Kbd>C</Kbd>
						</span>
					</Row>
				</Panel>
			</Section>

			<Section
				title="AspectRatio"
				description="Constrains content to a fixed width-to-height ratio."
			>
				<Panel>
					<div style={{ maxWidth: "22rem" }}>
						<AspectRatio ratio={16 / 9}>
							<div
								style={{
									width: "100%",
									height: "100%",
									background: "var(--senly-color-muted)",
									borderRadius: "0.5rem",
									display: "grid",
									placeItems: "center",
								}}
							>
								16 : 9
							</div>
						</AspectRatio>
					</div>
				</Panel>
			</Section>

			<Section
				title="Table"
				description="Data table with header, body, footer, and caption slots."
			>
				<Panel>
					<Table>
						<TableCaption>A list of your recent invoices.</TableCaption>
						<TableHeader>
							<TableRow>
								<TableHead>Invoice</TableHead>
								<TableHead>Status</TableHead>
								<TableHead>Method</TableHead>
								<TableHead style={{ textAlign: "right" }}>Amount</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{INVOICES.map((invoice) => (
								<TableRow key={invoice.id}>
									<TableCell>{invoice.id}</TableCell>
									<TableCell>{invoice.status}</TableCell>
									<TableCell>{invoice.method}</TableCell>
									<TableCell style={{ textAlign: "right" }}>
										{invoice.amount}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
						<TableFooter>
							<TableRow>
								<TableCell colSpan={3}>Total</TableCell>
								<TableCell style={{ textAlign: "right" }}>$1,200.00</TableCell>
							</TableRow>
						</TableFooter>
					</Table>
				</Panel>
			</Section>

			<Section
				title="Tooltip"
				description="Hover or focus a trigger to reveal a short hint on any side."
			>
				<Panel>
					<TooltipProvider>
						<Row>
							<Tooltip>
								<TooltipTrigger render={<Button variant="outline" />}>
									Top
								</TooltipTrigger>
								<TooltipContent side="top">Add to library</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger render={<Button variant="outline" />}>
									Right
								</TooltipTrigger>
								<TooltipContent side="right">Opens on the right</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger render={<Button variant="outline" />}>
									Bottom
								</TooltipTrigger>
								<TooltipContent side="bottom">Opens below</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger render={<Button variant="outline" />}>
									Left
								</TooltipTrigger>
								<TooltipContent side="left">Opens on the left</TooltipContent>
							</Tooltip>
						</Row>
					</TooltipProvider>
				</Panel>
			</Section>

			<Section
				title="Toast"
				description="Typed notifications stacked in a deck; hover or focus the deck to expand it."
			>
				<Panel>
					<Row>
						<Button
							variant="outline"
							onClick={() =>
								toast({
									title: "Draft restored",
									description: "Invoice INV-0042",
								})
							}
						>
							Show neutral
						</Button>
						<Button
							variant="outline"
							onClick={() =>
								toast.success({
									title: "Customer created",
									description: "Ada Lovelace",
								})
							}
						>
							Show success
						</Button>
						<Button
							variant="outline"
							onClick={() =>
								toast.error({
									title: "Upload failed",
									description:
										"The file exceeds the 10 MB limit. Choose a smaller file, then try again.",
								})
							}
						>
							Show error
						</Button>
						<Button
							variant="outline"
							onClick={() =>
								toast.warning({
									title: "2 of 5 jobs retried",
									description: "3 jobs failed. First: lock timeout",
								})
							}
						>
							Show warning
						</Button>
						<Button
							variant="outline"
							onClick={() => toast.info({ title: "Test clock advancing" })}
						>
							Show info
						</Button>
						<Button
							variant="outline"
							onClick={() => {
								const id = toast.loading({ title: "Retrying 3 jobs" });
								setTimeout(
									() => toast.update(id, { description: "2 of 3" }),
									1500,
								);
								setTimeout(
									() =>
										toast.update(id, {
											type: "success",
											title: "3 jobs retried",
											description: null,
										}),
									3000,
								);
							}}
						>
							Show loading
						</Button>
						<Button
							variant="outline"
							onClick={() =>
								void toast.promise(
									new Promise<string>((_, reject) => {
										setTimeout(
											() => reject(new Error("Connector timed out")),
											3000,
										);
									}),
									{
										loading: { title: "Advancing test clock" },
										success: (frozenTime) => ({
											title: "Test clock advanced",
											description: frozenTime,
										}),
										error: (error) => ({
											title: "Couldn't advance the test clock",
											description: `${error instanceof Error ? error.message : "Unknown error"}. Check the connector output, then try again.`,
										}),
									},
								)
							}
						>
							Run failing promise
						</Button>
						<Button
							variant="outline"
							onClick={() =>
								toast.success({
									title: "Job enqueued",
									description: "job_01JA7Z3K9QWERTYUIOPASDFGHJ",
									action: {
										label: "Open job",
										onClick: () => toast.info({ title: "Opened job" }),
									},
								})
							}
						>
							Show action
						</Button>
					</Row>
				</Panel>
			</Section>

			<Section
				title="Chart"
				description="Recharts wrapped in a themed container with tooltip and legend content."
			>
				<Panel>
					<div style={{ height: "200px", maxWidth: "36rem" }}>
						<ChartContainer config={CHART_CONFIG}>
							<BarChart data={CHART_DATA}>
								<CartesianGrid vertical={false} />
								<XAxis
									dataKey="month"
									tickLine={false}
									axisLine={false}
									tickMargin={8}
								/>
								<ChartTooltip content={<ChartTooltipContent />} />
								<ChartLegend content={<ChartLegendContent />} />
								<Bar dataKey="desktop" fill="var(--color-desktop)" radius={4} />
								<Bar dataKey="mobile" fill="var(--color-mobile)" radius={4} />
							</BarChart>
						</ChartContainer>
					</div>
				</Panel>
			</Section>

			<Section
				title="Carousel"
				description="Embla-powered slider with previous and next controls; buttons disable at the edges."
			>
				<Panel>
					<div style={{ maxWidth: "22rem", paddingInline: "1.5rem" }}>
						<Carousel>
							<CarouselContent>
								{SLIDES.map((slide) => (
									<CarouselItem key={slide}>
										<Card>
											<CardContent
												style={{
													display: "grid",
													placeItems: "center",
													height: "8rem",
													fontSize: "1.5rem",
													fontWeight: 600,
												}}
											>
												{slide}
											</CardContent>
										</Card>
									</CarouselItem>
								))}
							</CarouselContent>
							<CarouselPrevious />
							<CarouselNext />
						</Carousel>
					</div>
				</Panel>
				<Panel label="Vertical">
					<div style={{ maxWidth: "22rem", paddingInline: "1.5rem" }}>
						<Carousel orientation="vertical">
							<CarouselContent style={{ height: "8rem" }}>
								{SLIDES.map((slide) => (
									<CarouselItem key={slide} style={{ paddingLeft: 0 }}>
										<Card>
											<CardContent
												style={{
													display: "grid",
													placeItems: "center",
													height: "6rem",
												}}
											>
												{slide}
											</CardContent>
										</Card>
									</CarouselItem>
								))}
							</CarouselContent>
							<CarouselPrevious />
							<CarouselNext />
						</Carousel>
					</div>
				</Panel>
			</Section>
		</>
	);
}
