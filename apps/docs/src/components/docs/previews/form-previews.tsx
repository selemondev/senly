"use client";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxGroupLabel,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxSeparator,
} from "@senly/ui/react/combobox";
import { CopyButton } from "@senly/ui/react/copy-button";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@senly/ui/react/input-group";
import { InputOTP } from "@senly/ui/react/input-otp";
import { Label } from "@senly/ui/react/label";
import { NumberField } from "@senly/ui/react/number-field";
import { RadioGroup, RadioGroupItem } from "@senly/ui/react/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Slider } from "@senly/ui/react/slider";
import { Switch } from "@senly/ui/react/switch";
import { Textarea } from "@senly/ui/react/textarea";
import { Toggle } from "@senly/ui/react/toggle";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/react/toggle-group";
import {
	AlignCenter,
	AlignLeft,
	AlignRight,
	Bold,
	Italic,
	Plus,
	Search,
	Trash2,
	Underline,
} from "lucide-react";
import { useState } from "react";

import type { PreviewComponent } from "../component-preview";
import { CurrencyCode, useExampleCurrency } from "../example-currency";

function ButtonDefault() {
	return <Button>Create invoice</Button>;
}

function ButtonVariants() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Button variant="default">Default</Button>
			<Button variant="secondary">Secondary</Button>
			<Button variant="outline">Outline</Button>
			<Button variant="ghost">Ghost</Button>
			<Button variant="destructive">Destructive</Button>
			<Button variant="link">Link</Button>
		</div>
	);
}

function ButtonSizes() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Button size="sm">Small</Button>
			<Button size="default">Default</Button>
			<Button size="lg">Large</Button>
			<Button size="icon" aria-label="Add item">
				<Plus className="size-4" aria-hidden="true" />
			</Button>
		</div>
	);
}

function ButtonWithIcon() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Button>
				<Plus className="size-4" aria-hidden="true" />
				New plan
			</Button>
			<Button variant="destructive">
				<Trash2 className="size-4" aria-hidden="true" />
				Delete
			</Button>
			<Button disabled>Disabled</Button>
		</div>
	);
}

const BADGE_SUCCESS_STYLE = {
	backgroundColor: "var(--senly-color-success-subtle)",
	color: "var(--senly-color-success-subtle-foreground)",
	borderColor:
		"color-mix(in srgb, var(--senly-color-success) 24%, transparent)",
} as const;

const BADGE_WARNING_STYLE = {
	backgroundColor: "var(--senly-color-warning-subtle)",
	color: "var(--senly-color-warning-subtle-foreground)",
	borderColor:
		"color-mix(in srgb, var(--senly-color-warning) 28%, transparent)",
} as const;

const BADGE_INFO_STYLE = {
	backgroundColor: "var(--senly-color-info-subtle)",
	color: "var(--senly-color-info-subtle-foreground)",
	borderColor: "color-mix(in srgb, var(--senly-color-info) 24%, transparent)",
} as const;

function BadgeDefault() {
	return (
		<Badge variant="outline" style={BADGE_SUCCESS_STYLE}>
			<span
				className="size-1.5 rounded-full"
				style={{ backgroundColor: "var(--senly-color-success)" }}
				aria-hidden="true"
			/>
			Active
		</Badge>
	);
}

function BadgeVariants() {
	return (
		<div className="flex flex-wrap items-center gap-2.5">
			<Badge variant="outline" style={BADGE_SUCCESS_STYLE}>
				<span
					className="size-1.5 rounded-full"
					style={{ backgroundColor: "var(--senly-color-success)" }}
					aria-hidden="true"
				/>
				Paid
			</Badge>
			<Badge variant="outline" style={BADGE_WARNING_STYLE}>
				<span
					className="size-1.5 rounded-full"
					style={{ backgroundColor: "var(--senly-color-warning)" }}
					aria-hidden="true"
				/>
				Pending
			</Badge>
			<Badge variant="outline" style={BADGE_INFO_STYLE}>
				<span
					className="size-1.5 rounded-full"
					style={{ backgroundColor: "var(--senly-color-info)" }}
					aria-hidden="true"
				/>
				Scheduled
			</Badge>
			<Badge variant="destructive">Past due</Badge>
		</div>
	);
}

function InputDefault() {
	return (
		<div className="w-full max-w-sm">
			<Input type="email" placeholder="finance@acme.test" />
		</div>
	);
}

function InputStates() {
	return (
		<div className="grid w-full max-w-sm gap-3">
			<Input defaultValue="billing@acme.test" aria-label="Default input" />
			<Input
				defaultValue="not-an-email"
				aria-invalid="true"
				aria-label="Invalid input"
			/>
			<Input
				defaultValue="Read-only value"
				disabled
				aria-label="Disabled input"
			/>
		</div>
	);
}

function TextareaDefault() {
	return (
		<div className="w-full max-w-md">
			<Textarea
				rows={3}
				placeholder="Add invoice notes or wire transfer instructions..."
			/>
		</div>
	);
}

function TextareaStates() {
	return (
		<div className="grid w-full max-w-md gap-3">
			<Textarea
				rows={2}
				defaultValue="Net 30 payment terms apply."
				aria-invalid="true"
				aria-label="Invalid textarea"
			/>
			<Textarea
				rows={2}
				defaultValue="Locked memo on finalized invoice."
				disabled
				aria-label="Disabled textarea"
			/>
		</div>
	);
}

function LabelDefault() {
	return (
		<div className="grid w-full max-w-sm gap-2">
			<Label htmlFor="preview-customer-name">Customer name</Label>
			<Input id="preview-customer-name" placeholder="Elena Brooks" />
		</div>
	);
}

function FieldDefault() {
	return (
		<div className="w-full max-w-sm">
			<Field>
				<FieldLabel htmlFor="preview-webhook-url">Webhook endpoint</FieldLabel>
				<Input
					id="preview-webhook-url"
					type="url"
					placeholder="https://api.acme.test/webhooks/senly"
				/>
				<FieldDescription>
					Senly signs every delivery with your endpoint secret.
				</FieldDescription>
			</Field>
		</div>
	);
}

function FieldValidation() {
	return (
		<div className="w-full max-w-sm">
			<Field>
				<FieldLabel htmlFor="preview-tax-id">Tax ID</FieldLabel>
				<Input id="preview-tax-id" defaultValue="EU-000" aria-invalid="true" />
				<FieldError>Enter a valid VAT registration number.</FieldError>
			</Field>
		</div>
	);
}

function CheckboxDefault() {
	const [checked, setChecked] = useState(true);
	return (
		<div className="flex items-center gap-2.5">
			<Checkbox
				id="preview-auto-charge"
				checked={checked}
				onCheckedChange={(v) => setChecked(Boolean(v))}
			/>
			<Label htmlFor="preview-auto-charge">
				Automatically email PDF receipts
			</Label>
		</div>
	);
}

function CheckboxStates() {
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2.5">
				<Checkbox id="preview-cb-unchecked" defaultChecked={false} />
				<Label htmlFor="preview-cb-unchecked">Unchecked</Label>
			</div>
			<div className="flex items-center gap-2.5">
				<Checkbox id="preview-cb-checked" defaultChecked />
				<Label htmlFor="preview-cb-checked">Checked</Label>
			</div>
			<div className="flex items-center gap-2.5">
				<Checkbox id="preview-cb-disabled" defaultChecked disabled />
				<Label htmlFor="preview-cb-disabled">Disabled</Label>
			</div>
		</div>
	);
}

function SwitchDefault() {
	const [enabled, setEnabled] = useState(true);
	return (
		<div className="flex items-center gap-3">
			<Switch
				id="preview-prorate"
				checked={enabled}
				onCheckedChange={(v) => setEnabled(Boolean(v))}
			/>
			<Label htmlFor="preview-prorate">
				Prorate mid-cycle plan changes ({enabled ? "On" : "Off"})
			</Label>
		</div>
	);
}

function SwitchStates() {
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-3">
				<Switch id="preview-sw-off" defaultChecked={false} />
				<Label htmlFor="preview-sw-off">Test mode</Label>
			</div>
			<div className="flex items-center gap-3">
				<Switch id="preview-sw-on" defaultChecked />
				<Label htmlFor="preview-sw-on">Automatic retries</Label>
			</div>
			<div className="flex items-center gap-3">
				<Switch id="preview-sw-dis" defaultChecked disabled />
				<Label htmlFor="preview-sw-dis">Locked by organization policy</Label>
			</div>
		</div>
	);
}

function RadioGroupDefault() {
	const [value, setValue] = useState("monthly");
	return (
		<RadioGroup
			value={value}
			onValueChange={(v) => setValue(String(v))}
			aria-label="Billing interval"
		>
			<div className="flex items-center gap-2.5">
				<RadioGroupItem value="monthly" id="preview-rg-monthly" />
				<Label htmlFor="preview-rg-monthly">
					Monthly (<CurrencyCode /> 49 / mo)
				</Label>
			</div>
			<div className="flex items-center gap-2.5">
				<RadioGroupItem value="annual" id="preview-rg-annual" />
				<Label htmlFor="preview-rg-annual">
					Annual (<CurrencyCode /> 490 / yr)
				</Label>
			</div>
			<div className="flex items-center gap-2.5">
				<RadioGroupItem value="custom" id="preview-rg-custom" disabled />
				<Label htmlFor="preview-rg-custom">Enterprise (contact sales)</Label>
			</div>
		</RadioGroup>
	);
}

function SelectDefault() {
	const initialCurrency = useExampleCurrency();
	const [currency, setCurrency] = useState<string>(initialCurrency);
	return (
		<div className="w-full max-w-xs">
			<Select
				value={currency}
				onValueChange={(v) => {
					if (v) setCurrency(String(v));
				}}
			>
				<SelectTrigger aria-label="Invoice currency">
					<SelectValue placeholder="Choose currency" />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="USD">USD</SelectItem>
					<SelectItem value="USDC">USDC</SelectItem>
					<SelectItem value="USDT">USDT</SelectItem>
					<SelectItem value="EUR">EUR</SelectItem>
					<SelectItem value="GBP">GBP</SelectItem>
					<SelectItem value="KES">KES</SelectItem>
					<SelectItem value="NGN">NGN</SelectItem>
					<SelectItem value="INR">INR</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

const CURRENCIES = [
	"USD",
	"USDC",
	"USDT",
	"EUR",
	"GBP",
	"KES",
	"NGN",
	"INR",
	"JPY",
	"CAD",
	"AUD",
];

function ComboboxDefault() {
	const initialCurrency = useExampleCurrency();
	const [selected, setSelected] = useState<string | null>(initialCurrency);
	return (
		<div className="w-full max-w-xs">
			<Combobox
				items={CURRENCIES}
				value={selected}
				onValueChange={(v) => setSelected(v ? String(v) : null)}
			>
				<ComboboxInput placeholder="Search currency..." />
				<ComboboxContent>
					<ComboboxEmpty>No matching currency.</ComboboxEmpty>
					<ComboboxList>
						{(item: string) => (
							<ComboboxItem key={item} value={item}>
								{item}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
		</div>
	);
}

function SliderDefault() {
	const [seats, setSeats] = useState(25);
	return (
		<div className="w-full max-w-sm space-y-3">
			<div className="flex items-center justify-between text-xs text-fd-muted-foreground">
				<span>Included seats</span>
				<span className="font-mono font-medium text-fd-foreground">
					{seats}
				</span>
			</div>
			<Slider
				value={seats}
				min={1}
				max={100}
				step={1}
				onValueChange={(v) => setSeats(Array.isArray(v) ? (v[0] ?? 1) : v)}
				aria-label="Included seats"
			/>
		</div>
	);
}

function SliderRange() {
	const [bounds, setBounds] = useState<[number, number]>([20, 75]);
	return (
		<div className="w-full max-w-sm space-y-3">
			<div className="flex items-center justify-between text-xs text-fd-muted-foreground">
				<span>Alert thresholds</span>
				<span className="font-mono font-medium text-fd-foreground">
					{bounds[0]}% to {bounds[1]}%
				</span>
			</div>
			<Slider
				value={bounds}
				min={0}
				max={100}
				step={5}
				onValueChange={(v) => {
					if (Array.isArray(v) && v.length >= 2) {
						setBounds([v[0] ?? 0, v[1] ?? 100]);
					}
				}}
				aria-label="Alert threshold range"
			/>
		</div>
	);
}

function NumberFieldDefault() {
	const [qty, setQty] = useState<number | null>(5);
	return (
		<div className="w-full max-w-[180px]">
			<NumberField
				value={qty}
				onValueChange={setQty}
				min={1}
				max={50}
				step={1}
				aria-label="Seat quantity"
			/>
		</div>
	);
}

function InputGroupDefault() {
	const initialCurrency = useExampleCurrency();
	return (
		<div className="grid w-full max-w-sm gap-3">
			<InputGroup>
				<InputGroupAddon align="inline-start">
					<CurrencyCode />
				</InputGroupAddon>
				<InputGroupInput
					type="number"
					defaultValue="49.00"
					aria-label={`Amount in ${initialCurrency}`}
				/>
				<InputGroupAddon align="inline-end">/ mo</InputGroupAddon>
			</InputGroup>
			<InputGroup>
				<InputGroupAddon align="inline-start">
					<Search className="size-3.5" aria-hidden="true" />
				</InputGroupAddon>
				<InputGroupInput placeholder="Filter invoices by ID..." />
			</InputGroup>
		</div>
	);
}

function InputOTPDefault() {
	const [code, setCode] = useState("482910");
	return <InputOTP length={6} value={code} onChange={setCode} />;
}

function ToggleDefault() {
	return (
		<Toggle aria-label="Toggle bold">
			<Bold className="size-4" aria-hidden="true" />
		</Toggle>
	);
}

function ToggleVariants() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<Toggle variant="default" defaultPressed aria-label="Bold">
				<Bold className="size-4" aria-hidden="true" />
				Bold
			</Toggle>
			<Toggle variant="outline" aria-label="Italic">
				<Italic className="size-4" aria-hidden="true" />
				Italic
			</Toggle>
			<Toggle variant="outline" disabled aria-label="Underline">
				<Underline className="size-4" aria-hidden="true" />
				Disabled
			</Toggle>
		</div>
	);
}

function ToggleGroupDefault() {
	const [align, setAlign] = useState<string[]>(["left"]);
	return (
		<ToggleGroup value={align} onValueChange={setAlign} aria-label="Alignment">
			<ToggleGroupItem value="left" aria-label="Align left">
				<AlignLeft className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
			<ToggleGroupItem value="center" aria-label="Align center">
				<AlignCenter className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
			<ToggleGroupItem value="right" aria-label="Align right">
				<AlignRight className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
		</ToggleGroup>
	);
}

function ToggleGroupMultiple() {
	const [formats, setFormats] = useState<string[]>(["bold", "italic"]);
	return (
		<ToggleGroup
			multiple
			value={formats}
			onValueChange={setFormats}
			aria-label="Text formatting"
		>
			<ToggleGroupItem value="bold" aria-label="Bold">
				<Bold className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
			<ToggleGroupItem value="italic" aria-label="Italic">
				<Italic className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
			<ToggleGroupItem value="underline" aria-label="Underline">
				<Underline className="size-4" aria-hidden="true" />
			</ToggleGroupItem>
		</ToggleGroup>
	);
}

function CopyButtonDefault() {
	return (
		<div className="flex flex-wrap items-center gap-3">
			<CopyButton
				value="sn_live_9f8a7b6c5d4e3f2a"
				subject="API key"
				variant="outline"
			/>
			<CopyButton
				value="sn_live_9f8a7b6c5d4e3f2a"
				subject="API key"
				variant="secondary"
			>
				Copy API key
			</CopyButton>
		</div>
	);
}

const GROUPED_CURRENCIES = [
	{ value: "Popular", items: ["USD", "USDC", "USDT", "EUR", "GBP"] },
	{ value: "More", items: ["KES", "JPY", "CAD", "INR", "NGN"] },
];

function ComboboxGrouped() {
	const initialCurrency = useExampleCurrency();
	const [selected, setSelected] = useState<string | null>(initialCurrency);
	return (
		<div className="w-full max-w-xs">
			<Combobox
				items={GROUPED_CURRENCIES}
				value={selected}
				onValueChange={(v) => setSelected(v ? String(v) : null)}
			>
				<ComboboxInput placeholder="Search by currency..." />
				<ComboboxContent>
					<ComboboxEmpty>No currency found.</ComboboxEmpty>
					<ComboboxList>
						{(group: { value: string; items: string[] }, idx: number) => (
							<ComboboxGroup key={group.value} items={group.items}>
								{idx > 0 ? <ComboboxSeparator /> : null}
								<ComboboxGroupLabel>{group.value}</ComboboxGroupLabel>
								{group.items.map((item) => (
									<ComboboxItem key={item} value={item}>
										{item}
									</ComboboxItem>
								))}
							</ComboboxGroup>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
		</div>
	);
}

function ComboboxDisabled() {
	const initialCurrency = useExampleCurrency();
	return (
		<div className="w-full max-w-xs">
			<Field>
				<FieldLabel>Settlement currency</FieldLabel>
				<Combobox items={CURRENCIES} defaultValue={initialCurrency} disabled>
					<ComboboxInput placeholder="Locked" />
					<ComboboxContent>
						<ComboboxList>
							{(item: string) => (
								<ComboboxItem key={item} value={item}>
									{item}
								</ComboboxItem>
							)}
						</ComboboxList>
					</ComboboxContent>
				</Combobox>
				<FieldDescription>
					Locked after the first invoice is finalized.
				</FieldDescription>
			</Field>
		</div>
	);
}

function CopyButtonVariants() {
	return (
		<div className="flex flex-wrap items-center gap-2.5">
			<CopyButton
				value="sn_live_1234"
				subject="API key"
				variant="outline"
				size="sm"
			>
				Outline
			</CopyButton>
			<CopyButton
				value="sn_live_1234"
				subject="API key"
				variant="secondary"
				size="sm"
			>
				Secondary
			</CopyButton>
			<CopyButton
				value="sn_live_1234"
				subject="API key"
				variant="ghost"
				size="sm"
			>
				Ghost
			</CopyButton>
		</div>
	);
}

function CopyButtonPlacements() {
	return (
		<div className="flex flex-wrap items-center gap-2.5">
			<CopyButton
				value="sn_live_1234"
				subject="API key"
				variant="outline"
				size="sm"
			/>
			<CopyButton
				value="sn_live_1234"
				subject="API key"
				variant="outline"
				size="sm"
				iconPlacement="end"
			>
				Copy token
			</CopyButton>
		</div>
	);
}

function InputGroupActions() {
	return (
		<div className="w-full max-w-sm">
			<InputGroup>
				<InputGroupInput
					readOnly
					defaultValue="sn_live_9f8a7b6c5d4e3f2a"
					aria-label="Live API key"
				/>
				<InputGroupAddon align="inline-end">
					<CopyButton
						value="sn_live_9f8a7b6c5d4e3f2a"
						subject="API key"
						variant="ghost"
						size="xs"
					/>
				</InputGroupAddon>
			</InputGroup>
		</div>
	);
}

function InputOTPFour() {
	const [pin, setPin] = useState("2048");
	return <InputOTP length={4} value={pin} onChange={setPin} />;
}

function LabelRequired() {
	return (
		<div className="grid w-full max-w-xs gap-2">
			<Label htmlFor="preview-req-email">
				Billing email <span className="text-red-500">*</span>
			</Label>
			<Input
				id="preview-req-email"
				type="email"
				required
				placeholder="billing@acme.test"
			/>
		</div>
	);
}

function NumberFieldStepFive() {
	const [amount, setAmount] = useState<number | null>(50);
	return (
		<div className="w-full max-w-[180px]">
			<NumberField
				value={amount}
				onValueChange={setAmount}
				min={0}
				max={500}
				step={5}
				aria-label="Spend cap"
			/>
		</div>
	);
}

function RadioGroupCards() {
	const [tier, setTier] = useState("growth");
	return (
		<RadioGroup
			value={tier}
			onValueChange={(v) => setTier(String(v))}
			aria-label="Select plan"
			className="grid w-full max-w-sm gap-2"
		>
			{[
				{ id: "starter", name: "Starter", price: "19/mo" },
				{ id: "growth", name: "Growth", price: "49/mo" },
			].map((opt) => (
				<label
					key={opt.id}
					htmlFor={`rg-card-${opt.id}`}
					className="flex cursor-pointer items-center justify-between rounded-lg border border-fd-border bg-[var(--senly-color-card)] px-3.5 py-2.5 text-xs"
				>
					<span className="flex items-center gap-2.5 font-medium">
						<RadioGroupItem value={opt.id} id={`rg-card-${opt.id}`} />
						{opt.name}
					</span>
					<span className="text-fd-muted-foreground tabular-nums">
						<CurrencyCode /> {opt.price}
					</span>
				</label>
			))}
		</RadioGroup>
	);
}

function SelectDisabled() {
	const initialCurrency = useExampleCurrency();
	return (
		<div className="w-full max-w-xs">
			<Select defaultValue={initialCurrency} disabled>
				<SelectTrigger aria-label="Locked currency">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={initialCurrency}>
						<CurrencyCode />
					</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

export const FORM_PREVIEWS = {
	button: ButtonDefault,
	"button-variants": ButtonVariants,
	"button-sizes": ButtonSizes,
	"button-with-icon": ButtonWithIcon,
	badge: BadgeDefault,
	"badge-variants": BadgeVariants,
	input: InputDefault,
	"input-states": InputStates,
	textarea: TextareaDefault,
	"textarea-states": TextareaStates,
	label: LabelDefault,
	"label-required": LabelRequired,
	field: FieldDefault,
	"field-error": FieldValidation,
	checkbox: CheckboxDefault,
	"checkbox-states": CheckboxStates,
	switch: SwitchDefault,
	"switch-states": SwitchStates,
	"radio-group": RadioGroupDefault,
	"radio-group-cards": RadioGroupCards,
	select: SelectDefault,
	"select-disabled": SelectDisabled,
	combobox: ComboboxDefault,
	"combobox-grouped": ComboboxGrouped,
	"combobox-disabled": ComboboxDisabled,
	slider: SliderDefault,
	"slider-range": SliderRange,
	"number-field": NumberFieldDefault,
	"number-field-step": NumberFieldStepFive,
	"input-group": InputGroupDefault,
	"input-group-actions": InputGroupActions,
	"input-otp": InputOTPDefault,
	"input-otp-four": InputOTPFour,
	toggle: ToggleDefault,
	"toggle-variants": ToggleVariants,
	"toggle-group": ToggleGroupDefault,
	"toggle-group-multiple": ToggleGroupMultiple,
	"copy-button": CopyButtonDefault,
	"copy-button-variants": CopyButtonVariants,
	"copy-button-placements": CopyButtonPlacements,
} satisfies Record<string, PreviewComponent>;
