"use client";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import { CopyButton } from "@senly/ui/react/copy-button";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import { Input } from "@senly/ui/react/input";
import { Label } from "@senly/ui/react/label";
import { Progress } from "@senly/ui/react/progress";
import { Separator } from "@senly/ui/react/separator";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@senly/ui/react/sheet";
import { Switch } from "@senly/ui/react/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import { Toggle } from "@senly/ui/react/toggle";
import { AlertCircle, Bold, Info, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";

import { CurrencyCode } from "../example-currency";

export type PlaygroundControl =
	| {
			key: string;
			label: string;
			type: "select";
			options: string[];
			defaultValue: string;
	  }
	| {
			key: string;
			label: string;
			type: "boolean";
			defaultValue: boolean;
	  };

export interface PlaygroundSpec {
	title: string;
	controls: PlaygroundControl[];
	render: (values: Record<string, string | boolean>) => ReactNode;
	code: (values: Record<string, string | boolean>) => string;
}

function InteractiveDateTimePlayground({
	mode,
	clearable,
	disabled,
	invalid,
}: {
	mode: "datetime" | "date";
	clearable: boolean;
	disabled: boolean;
	invalid: boolean;
}) {
	const [val, setVal] = useState(
		mode === "date" ? "2026-06-01" : "2026-06-01T09:00",
	);
	return (
		<div className="w-full max-w-xs">
			<DateTimePicker
				mode={mode}
				value={val}
				onValueChange={setVal}
				clearable={clearable}
				disabled={disabled}
				invalid={invalid}
			/>
		</div>
	);
}

function pickOption<const T extends string>(
	value: string | boolean | undefined,
	options: readonly T[],
	fallback: T,
): T {
	for (const option of options) {
		if (option === value) return option;
	}
	return fallback;
}

export const PLAYGROUND_REGISTRY = {
	button: {
		title: "Button props",
		controls: [
			{
				key: "variant",
				label: "variant",
				type: "select",
				options: [
					"default",
					"secondary",
					"outline",
					"ghost",
					"destructive",
					"link",
				],
				defaultValue: "default",
			},
			{
				key: "size",
				label: "size",
				type: "select",
				options: ["sm", "default", "lg", "icon"],
				defaultValue: "default",
			},
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => {
			const variant = pickOption(
				v.variant,
				["default", "secondary", "outline", "ghost", "destructive", "link"],
				"default",
			);
			const size = pickOption(
				v.size,
				["sm", "default", "lg", "icon"],
				"default",
			);
			const disabled = Boolean(v.disabled);
			return (
				<Button
					variant={variant}
					size={size}
					disabled={disabled}
					aria-label={size === "icon" ? "Create invoice" : undefined}
				>
					{size === "icon" ? (
						<Plus className="size-4" aria-hidden="true" />
					) : (
						"Create invoice"
					)}
				</Button>
			);
		},
		code: (v) => {
			const props = [
				v.variant !== "default" ? `variant="${v.variant}"` : "",
				v.size !== "default" ? `size="${v.size}"` : "",
				v.disabled ? "disabled" : "",
			]
				.filter(Boolean)
				.join(" ");
			const inner = v.size === "icon" ? "<PlusIcon />" : "Create invoice";
			return `<Button${props ? ` ${props}` : ""}>${inner}</Button>`;
		},
	},

	badge: {
		title: "Badge props",
		controls: [
			{
				key: "status",
				label: "status",
				type: "select",
				options: ["active", "pending", "scheduled", "past-due"],
				defaultValue: "active",
			},
		],
		render: (v) => {
			if (v.status === "past-due") {
				return <Badge variant="destructive">Past due</Badge>;
			}
			const map = {
				active: {
					label: "Active",
					bg: "var(--senly-color-success-subtle)",
					fg: "var(--senly-color-success-subtle-foreground)",
					dot: "var(--senly-color-success)",
				},
				pending: {
					label: "Pending",
					bg: "var(--senly-color-warning-subtle)",
					fg: "var(--senly-color-warning-subtle-foreground)",
					dot: "var(--senly-color-warning)",
				},
				scheduled: {
					label: "Scheduled",
					bg: "var(--senly-color-info-subtle)",
					fg: "var(--senly-color-info-subtle-foreground)",
					dot: "var(--senly-color-info)",
				},
			} as const;
			const status = pickOption(
				v.status,
				["active", "pending", "scheduled"],
				"active",
			);
			const tone = map[status];
			return (
				<Badge
					variant="outline"
					style={{
						backgroundColor: tone.bg,
						color: tone.fg,
						borderColor: `color-mix(in srgb, ${tone.dot} 24%, transparent)`,
					}}
				>
					<span
						className="size-1.5 rounded-full"
						style={{ backgroundColor: tone.dot }}
						aria-hidden="true"
					/>
					{tone.label}
				</Badge>
			);
		},
		code: (v) =>
			v.status === "past-due"
				? '<Badge variant="destructive">Past due</Badge>'
				: `<Badge variant="outline" className="badge-${v.status}">${String(v.status)}</Badge>`,
	},

	alert: {
		title: "Alert props",
		controls: [
			{
				key: "variant",
				label: "variant",
				type: "select",
				options: ["default", "warning", "destructive"],
				defaultValue: "default",
			},
		],
		render: (v) => {
			const variant = pickOption(
				v.variant,
				["default", "warning", "destructive"],
				"default",
			);
			return (
				<div className="w-full max-w-md">
					<Alert variant={variant}>
						{variant === "destructive" ? (
							<AlertCircle className="size-4" aria-hidden="true" />
						) : (
							<Info className="size-4" aria-hidden="true" />
						)}
						<AlertTitle>
							{variant === "destructive"
								? "Payment failed"
								: variant === "warning"
									? "Approaching quota"
									: "Test mode enabled"}
						</AlertTitle>
						<AlertDescription>
							{variant === "destructive"
								? "The payment authorization was declined by the provider."
								: variant === "warning"
									? "You have used 90% of your included monthly events."
									: "Sandbox charges do not move real funds."}
						</AlertDescription>
					</Alert>
				</div>
			);
		},
		code: (v) =>
			`<Alert${v.variant !== "default" ? ` variant="${v.variant}"` : ""}>...</Alert>`,
	},

	input: {
		title: "Input states",
		controls: [
			{
				key: "type",
				label: "type",
				type: "select",
				options: ["email", "text", "password"],
				defaultValue: "email",
			},
			{
				key: "invalid",
				label: "aria-invalid",
				type: "boolean",
				defaultValue: false,
			},
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<div className="w-full max-w-xs">
				<Input
					type={String(v.type)}
					defaultValue={
						v.type === "password" ? "sn_live_secret" : "finance@acme.test"
					}
					aria-invalid={v.invalid ? true : undefined}
					disabled={Boolean(v.disabled)}
					aria-label="Playground input"
				/>
			</div>
		),
		code: (v) => {
			const props = [
				`type="${v.type}"`,
				v.invalid ? 'aria-invalid="true"' : "",
				v.disabled ? "disabled" : "",
			]
				.filter(Boolean)
				.join(" ");
			return `<Input ${props} />`;
		},
	},

	progress: {
		title: "Progress states",
		controls: [
			{
				key: "level",
				label: "value",
				type: "select",
				options: ["20", "55", "85", "100"],
				defaultValue: "55",
			},
			{
				key: "indeterminate",
				label: "indeterminate",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => {
			const value = v.indeterminate ? null : Number(v.level);
			return (
				<div className="w-full max-w-xs space-y-2">
					<div className="flex justify-between text-xs text-fd-muted-foreground">
						<span>Monthly quota</span>
						<span className="font-mono">
							{value === null ? "Loading..." : `${value}%`}
						</span>
					</div>
					<Progress value={value} max={100} aria-label="Monthly quota" />
				</div>
			);
		},
		code: (v) =>
			`<Progress value={${v.indeterminate ? "null" : v.level}} max={100} />`,
	},

	table: {
		title: "Table density",
		controls: [
			{
				key: "density",
				label: "density",
				type: "select",
				options: ["default", "compact"],
				defaultValue: "default",
			},
			{
				key: "stickyFirstColumn",
				label: "stickyFirstColumn",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<div className="w-full">
				<Table
					density={pickOption(v.density, ["default", "compact"], "default")}
					stickyFirstColumn={Boolean(v.stickyFirstColumn)}
				>
					<TableHeader>
						<TableRow>
							<TableHead>Invoice</TableHead>
							<TableHead>Customer</TableHead>
							<TableHead>Amount</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						<TableRow>
							<TableCell className="font-mono">INV-1042</TableCell>
							<TableCell>Elena Brooks</TableCell>
							<TableCell className="font-mono">
								<CurrencyCode /> 240.00
							</TableCell>
						</TableRow>
						<TableRow>
							<TableCell className="font-mono">INV-1043</TableCell>
							<TableCell>Kenji Sato</TableCell>
							<TableCell className="font-mono">
								<CurrencyCode /> 120.00
							</TableCell>
						</TableRow>
					</TableBody>
				</Table>
			</div>
		),
		code: (v) => {
			const props = [
				v.density !== "default" ? `density="${v.density}"` : "",
				v.stickyFirstColumn ? "stickyFirstColumn" : "",
			]
				.filter(Boolean)
				.join(" ");
			return `<Table${props ? ` ${props}` : ""}>...</Table>`;
		},
	},

	toggle: {
		title: "Toggle props",
		controls: [
			{
				key: "variant",
				label: "variant",
				type: "select",
				options: ["default", "outline"],
				defaultValue: "outline",
			},
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<Toggle
				variant={pickOption(v.variant, ["default", "outline"], "outline")}
				disabled={Boolean(v.disabled)}
				defaultPressed
				aria-label="Toggle bold"
			>
				<Bold className="size-4" aria-hidden="true" />
				Bold
			</Toggle>
		),
		code: (v) => {
			const props = [
				v.variant !== "default" ? `variant="${v.variant}"` : "",
				v.disabled ? "disabled" : "",
			]
				.filter(Boolean)
				.join(" ");
			return `<Toggle${props ? ` ${props}` : ""}>Bold</Toggle>`;
		},
	},

	sheet: {
		title: "Sheet placement",
		controls: [
			{
				key: "side",
				label: "side",
				type: "select",
				options: ["right", "left", "top", "bottom"],
				defaultValue: "right",
			},
		],
		render: (v) => {
			const side = pickOption(
				v.side,
				["right", "left", "top", "bottom"],
				"right",
			);
			return (
				<Sheet>
					<SheetTrigger render={<Button variant="outline" />}>
						Open {side} sheet
					</SheetTrigger>
					<SheetContent side={side}>
						<SheetHeader>
							<SheetTitle>Sheet ({side})</SheetTitle>
							<SheetDescription>
								Slides in from the {side} edge of the screen.
							</SheetDescription>
						</SheetHeader>
					</SheetContent>
				</Sheet>
			);
		},
		code: (v) => `<SheetContent side="${v.side}">...</SheetContent>`,
	},

	separator: {
		title: "Separator orientation",
		controls: [
			{
				key: "orientation",
				label: "orientation",
				type: "select",
				options: ["horizontal", "vertical"],
				defaultValue: "horizontal",
			},
		],
		render: (v) =>
			v.orientation === "vertical" ? (
				<div className="flex h-6 items-center gap-3 text-xs text-fd-muted-foreground">
					<span>Invoices</span>
					<Separator orientation="vertical" />
					<span>Payouts</span>
					<Separator orientation="vertical" />
					<span>Refunds</span>
				</div>
			) : (
				<div className="w-full max-w-xs space-y-2.5 text-xs">
					<div className="flex justify-between">
						<span>Subtotal</span>
						<span className="font-mono">
							<CurrencyCode /> 48.00
						</span>
					</div>
					<Separator orientation="horizontal" />
					<div className="flex justify-between font-medium">
						<span>Total</span>
						<span className="font-mono">
							<CurrencyCode /> 48.00
						</span>
					</div>
				</div>
			),
		code: (v) => `<Separator orientation="${v.orientation}" />`,
	},

	checkbox: {
		title: "Checkbox states",
		controls: [
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<div className="flex items-center gap-2.5">
				<Checkbox
					id="pg-checkbox"
					defaultChecked
					disabled={Boolean(v.disabled)}
				/>
				<Label htmlFor="pg-checkbox">Email receipt on payment</Label>
			</div>
		),
		code: (v) => `<Checkbox${v.disabled ? " disabled" : ""} defaultChecked />`,
	},

	switch: {
		title: "Switch states",
		controls: [
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<div className="flex items-center gap-3">
				<Switch id="pg-switch" defaultChecked disabled={Boolean(v.disabled)} />
				<Label htmlFor="pg-switch">Automatic payment retries</Label>
			</div>
		),
		code: (v) => `<Switch${v.disabled ? " disabled" : ""} defaultChecked />`,
	},

	accordion: {
		title: "Accordion modes",
		controls: [
			{
				key: "multiple",
				label: "multiple",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<div className="w-full max-w-sm">
				<Accordion
					key={String(v.multiple)}
					multiple={Boolean(v.multiple)}
					defaultValue={["one"]}
				>
					<AccordionItem value="one">
						<AccordionTrigger>
							<CurrencyCode /> settlement
						</AccordionTrigger>
						<AccordionContent>
							Settles directly in <CurrencyCode /> with no hidden FX spread.
						</AccordionContent>
					</AccordionItem>
					<AccordionItem value="two">
						<AccordionTrigger>USDC &amp; USDT settlement</AccordionTrigger>
						<AccordionContent>
							Settles directly on-chain in USDC or USDT without forced
							conversion.
						</AccordionContent>
					</AccordionItem>
					<AccordionItem value="three">
						<AccordionTrigger>
							<CurrencyCode secondary /> settlement
						</AccordionTrigger>
						<AccordionContent>
							Settles directly in <CurrencyCode secondary /> through the
							configured payment provider.
						</AccordionContent>
					</AccordionItem>
				</Accordion>
			</div>
		),
		code: (v) => `<Accordion${v.multiple ? " multiple" : ""}>...</Accordion>`,
	},

	"copy-button": {
		title: "CopyButton props",
		controls: [
			{
				key: "variant",
				label: "variant",
				type: "select",
				options: ["outline", "secondary", "ghost"],
				defaultValue: "outline",
			},
			{
				key: "size",
				label: "size",
				type: "select",
				options: ["xs", "sm"],
				defaultValue: "sm",
			},
		],
		render: (v) => (
			<CopyButton
				value="sn_live_9f8a7b6c5d4e3f2a"
				subject="API key"
				variant={pickOption(
					v.variant,
					["outline", "secondary", "ghost"],
					"outline",
				)}
				size={pickOption(v.size, ["xs", "sm"], "sm")}
			>
				Copy API key
			</CopyButton>
		),
		code: (v) =>
			`<CopyButton value="sn_live_..." subject="API key" variant="${v.variant}" size="${v.size}">Copy API key</CopyButton>`,
	},

	"date-time-picker": {
		title: "DateTimePicker props",
		controls: [
			{
				key: "mode",
				label: "mode",
				type: "select",
				options: ["datetime", "date"],
				defaultValue: "datetime",
			},
			{
				key: "clearable",
				label: "clearable",
				type: "boolean",
				defaultValue: true,
			},
			{
				key: "invalid",
				label: "invalid",
				type: "boolean",
				defaultValue: false,
			},
			{
				key: "disabled",
				label: "disabled",
				type: "boolean",
				defaultValue: false,
			},
		],
		render: (v) => (
			<InteractiveDateTimePlayground
				key={String(v.mode)}
				mode={pickOption(v.mode, ["datetime", "date"], "datetime")}
				clearable={Boolean(v.clearable)}
				disabled={Boolean(v.disabled)}
				invalid={Boolean(v.invalid)}
			/>
		),
		code: (v) => {
			const props = [
				v.mode !== "datetime" ? `mode="${v.mode}"` : "",
				v.clearable ? "clearable" : "",
				v.invalid ? "invalid" : "",
				v.disabled ? "disabled" : "",
			]
				.filter(Boolean)
				.join(" ");
			return `<DateTimePicker value={val} onValueChange={setVal}${props ? ` ${props}` : ""} />`;
		},
	},
} satisfies Record<string, PlaygroundSpec>;
