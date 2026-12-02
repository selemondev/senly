import { Button } from "@senly/ui/react/button";
import { Calendar } from "@senly/ui/react/calendar";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/react/combobox";
import { CopyButton } from "@senly/ui/react/copy-button";
import { DatePicker } from "@senly/ui/react/date-picker";
import type { DateRange } from "@senly/ui/react/date-range-picker";
import { DateRangePicker } from "@senly/ui/react/date-range-picker";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import { InputOTP } from "@senly/ui/react/input-otp";
import { Label } from "@senly/ui/react/label";
import { NumberField } from "@senly/ui/react/number-field";
import { RadioGroup, RadioGroupItem } from "@senly/ui/react/radio-group";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Slider } from "@senly/ui/react/slider";
import { Switch } from "@senly/ui/react/switch";
import { Textarea } from "@senly/ui/react/textarea";
import { Toggle } from "@senly/ui/react/toggle";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/react/toggle-group";
import type { JSX, ReactNode } from "react";
import { useState } from "react";

import { Panel, Row, Section, Stack } from "../harness";

const BUTTON_VARIANTS = [
	"default",
	"secondary",
	"outline",
	"ghost",
	"destructive",
	"link",
] as const;

const BUTTON_SIZES = ["xs", "sm", "default", "lg"] as const;
const BUTTON_ICON_SIZES = ["icon-xs", "icon-sm", "icon", "icon-lg"] as const;

const TOGGLE_VARIANTS = ["default", "outline"] as const;
const TOGGLE_SIZES = ["sm", "default", "lg"] as const;

const FRUITS = [
	"Apple",
	"Banana",
	"Cherry",
	"Grape",
	"Mango",
	"Orange",
	"Peach",
	"Pear",
];

function PlusIcon() {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 5v14M5 12h14" />
		</svg>
	);
}

function BoldIcon() {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M6 4h8a4 4 0 0 1 0 8H6zM6 12h9a4 4 0 0 1 0 8H6z" />
		</svg>
	);
}

function ControlLabel({
	children,
	text,
}: {
	children: ReactNode;
	text: string;
}) {
	return (
		<label
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: "0.5rem",
			}}
		>
			{children}
			<span>{text}</span>
		</label>
	);
}

function ButtonSection() {
	return (
		<Section
			title="Button"
			description="Base UI primitive + namespaced senly-* styles. Every variant across every size, plus states."
		>
			<Panel>
				<div className="pg-matrix">
					{BUTTON_VARIANTS.map((variant) => (
						<div className="pg-matrix-row" key={variant}>
							<span className="pg-matrix-label">{variant}</span>
							<div className="pg-matrix-cells">
								{BUTTON_SIZES.map((size) => (
									<Button variant={variant} size={size} key={size}>
										Button
									</Button>
								))}
							</div>
						</div>
					))}
				</div>
			</Panel>

			<Panel label="Icon sizes">
				<Row>
					{BUTTON_ICON_SIZES.map((size) => (
						<Button variant="outline" size={size} key={size} aria-label="Add">
							<PlusIcon />
						</Button>
					))}
				</Row>
			</Panel>

			<Panel label="States">
				<Row>
					<Button>Default</Button>
					<Button disabled>Disabled</Button>
					<Button variant="destructive">Delete</Button>
					<Button variant="destructive" disabled>
						Delete
					</Button>
					<Button variant="link">Learn more</Button>
				</Row>
			</Panel>

			<Panel label="Pending">
				<Row>
					<Button pending>Save customer</Button>
					<Button variant="outline" pending>
						Retry delivery
					</Button>
					<Button size="sm" pending>
						Run query
					</Button>
				</Row>
			</Panel>
		</Section>
	);
}

function CopyButtonSection() {
	return (
		<Section
			title="Copy button"
			description="Copies a value, swaps its icon to a check and announces the copy."
		>
			<Panel label="Icon only">
				<Row>
					<CopyButton value="cus_1a2b3c" subject="customer ID" />
					<CopyButton value="cus_1a2b3c" subject="customer ID" size="sm" />
					<CopyButton
						value="whsec_9f8e7d"
						subject="signing secret"
						variant="outline"
						size="sm"
					/>
				</Row>
			</Panel>
			<Panel label="Labelled">
				<Row>
					<CopyButton value="cus_1a2b3c" subject="customer ID">
						Copy ID
					</CopyButton>
					<CopyButton
						value="SELECT * FROM customers;"
						subject="query"
						variant="secondary"
						size="sm"
					>
						Copy query
					</CopyButton>
					<CopyButton
						value="https://api.senly.dev/v1/customers"
						subject="endpoint URL"
						variant="outline"
						size="sm"
						iconPlacement="end"
					>
						Copy URL
					</CopyButton>
				</Row>
			</Panel>
		</Section>
	);
}

function InputSection() {
	return (
		<Section
			title="Input"
			description="Text field with hairline border, focus ring, and invalid/disabled states."
		>
			<Panel>
				<Stack>
					<Input placeholder="you@example.com" />
					<Input defaultValue="Prefilled value" />
					<Input placeholder="Disabled" disabled />
					<Input placeholder="Invalid input" aria-invalid />
				</Stack>
			</Panel>
		</Section>
	);
}

function LabelSection() {
	return (
		<Section title="Label" description="Form label paired with a control.">
			<Panel>
				<div style={{ display: "grid", gap: "0.375rem", maxWidth: "22rem" }}>
					<Label htmlFor="pg-email">Email address</Label>
					<Input id="pg-email" placeholder="you@example.com" />
				</div>
			</Panel>
		</Section>
	);
}

function TextareaSection() {
	return (
		<Section
			title="Textarea"
			description="Multi-line field sharing the input's border, focus ring, and states."
		>
			<Panel>
				<Stack maxWidth="28rem">
					<Textarea placeholder="Leave a note…" />
					<Textarea defaultValue="Prefilled multi-line content." disabled />
				</Stack>
			</Panel>
		</Section>
	);
}

function CheckboxSection() {
	return (
		<Section
			title="Checkbox"
			description="Base UI checkbox with brand-filled checked state, indeterminate, and disabled variants."
		>
			<Panel>
				<Row>
					<ControlLabel text="Unchecked">
						<Checkbox />
					</ControlLabel>
					<ControlLabel text="Checked">
						<Checkbox defaultChecked />
					</ControlLabel>
					<ControlLabel text="Indeterminate">
						<Checkbox indeterminate />
					</ControlLabel>
					<ControlLabel text="Disabled">
						<Checkbox disabled />
					</ControlLabel>
					<ControlLabel text="Disabled checked">
						<Checkbox defaultChecked disabled />
					</ControlLabel>
				</Row>
			</Panel>
		</Section>
	);
}

function SwitchSection() {
	return (
		<Section
			title="Switch"
			description="Toggle switch with thumb; on, off, and disabled states."
		>
			<Panel>
				<Row>
					<ControlLabel text="Off">
						<Switch />
					</ControlLabel>
					<ControlLabel text="On">
						<Switch defaultChecked />
					</ControlLabel>
					<ControlLabel text="Disabled">
						<Switch disabled />
					</ControlLabel>
					<ControlLabel text="Disabled on">
						<Switch defaultChecked disabled />
					</ControlLabel>
				</Row>
			</Panel>
		</Section>
	);
}

function RadioGroupSection() {
	return (
		<Section
			title="RadioGroup"
			description="Single-choice group; vertical default with selected and disabled items."
		>
			<Panel label="Default">
				<RadioGroup defaultValue="monthly" aria-label="Billing period">
					<ControlLabel text="Monthly">
						<RadioGroupItem value="monthly" />
					</ControlLabel>
					<ControlLabel text="Yearly">
						<RadioGroupItem value="yearly" />
					</ControlLabel>
					<ControlLabel text="Lifetime (unavailable)">
						<RadioGroupItem value="lifetime" disabled />
					</ControlLabel>
				</RadioGroup>
			</Panel>
			<Panel label="Disabled group">
				<RadioGroup defaultValue="b" disabled aria-label="Disabled options">
					<ControlLabel text="Option A">
						<RadioGroupItem value="a" />
					</ControlLabel>
					<ControlLabel text="Option B">
						<RadioGroupItem value="b" />
					</ControlLabel>
				</RadioGroup>
			</Panel>
		</Section>
	);
}

function SliderSection() {
	return (
		<Section
			title="Slider"
			description="Single-thumb range control with brand indicator; default, stepped, and disabled."
		>
			<Panel>
				<Stack maxWidth="20rem">
					<Slider defaultValue={40} aria-label="Volume" />
					<Slider
						defaultValue={25}
						min={0}
						max={100}
						step={25}
						aria-label="Steps"
					/>
					<Slider defaultValue={60} disabled aria-label="Disabled" />
				</Stack>
			</Panel>
		</Section>
	);
}

function ToggleSection() {
	return (
		<Section
			title="Toggle"
			description="Two-state button. Variants across sizes, plus pressed and disabled."
		>
			<Panel>
				<div className="pg-matrix">
					{TOGGLE_VARIANTS.map((variant) => (
						<div className="pg-matrix-row" key={variant}>
							<span className="pg-matrix-label">{variant}</span>
							<div className="pg-matrix-cells">
								{TOGGLE_SIZES.map((size) => (
									<Toggle
										variant={variant}
										size={size}
										key={size}
										aria-label="Bold"
									>
										<BoldIcon />
									</Toggle>
								))}
							</div>
						</div>
					))}
				</div>
			</Panel>
			<Panel label="States">
				<Row>
					<Toggle aria-label="Unpressed">Off</Toggle>
					<Toggle defaultPressed aria-label="Pressed">
						On
					</Toggle>
					<Toggle variant="outline" defaultPressed aria-label="Pressed outline">
						On
					</Toggle>
					<Toggle disabled aria-label="Disabled">
						Disabled
					</Toggle>
					<Toggle defaultPressed disabled aria-label="Disabled pressed">
						Disabled
					</Toggle>
				</Row>
			</Panel>
		</Section>
	);
}

function ToggleGroupSection() {
	return (
		<Section
			title="ToggleGroup"
			description="Grouped toggles; single (exclusive) and multiple selection, plus disabled."
		>
			<Panel label="Single">
				<ToggleGroup defaultValue={["center"]} aria-label="Text alignment">
					<ToggleGroupItem value="left">Left</ToggleGroupItem>
					<ToggleGroupItem value="center">Center</ToggleGroupItem>
					<ToggleGroupItem value="right">Right</ToggleGroupItem>
				</ToggleGroup>
			</Panel>
			<Panel label="Multiple">
				<ToggleGroup
					multiple
					defaultValue={["bold", "italic"]}
					aria-label="Text formatting"
				>
					<ToggleGroupItem value="bold">Bold</ToggleGroupItem>
					<ToggleGroupItem value="italic">Italic</ToggleGroupItem>
					<ToggleGroupItem value="underline">Underline</ToggleGroupItem>
					<ToggleGroupItem value="strike" disabled>
						Strike
					</ToggleGroupItem>
				</ToggleGroup>
			</Panel>
			<Panel label="Disabled">
				<ToggleGroup defaultValue={["b"]} disabled aria-label="Disabled group">
					<ToggleGroupItem value="a">A</ToggleGroupItem>
					<ToggleGroupItem value="b">B</ToggleGroupItem>
					<ToggleGroupItem value="c">C</ToggleGroupItem>
				</ToggleGroup>
			</Panel>
		</Section>
	);
}

function SelectSection() {
	return (
		<Section
			title="Select"
			description="Popover picker with grouped items, labels, separators, and disabled items."
		>
			<Panel>
				<Row>
					<Select>
						<SelectTrigger style={{ minWidth: "12rem" }}>
							<SelectValue placeholder="Pick a fruit" />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectLabel>Orchard</SelectLabel>
								<SelectItem value="Apple">Apple</SelectItem>
								<SelectItem value="Pear">Pear</SelectItem>
								<SelectItem value="Peach">Peach</SelectItem>
							</SelectGroup>
							<SelectSeparator />
							<SelectGroup>
								<SelectLabel>Tropical</SelectLabel>
								<SelectItem value="Mango">Mango</SelectItem>
								<SelectItem value="Banana">Banana</SelectItem>
								<SelectItem value="Durian" disabled>
									Durian (out of season)
								</SelectItem>
							</SelectGroup>
						</SelectContent>
					</Select>

					<Select defaultValue="Pear">
						<SelectTrigger style={{ minWidth: "12rem" }}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="Apple">Apple</SelectItem>
							<SelectItem value="Pear">Pear</SelectItem>
							<SelectItem value="Peach">Peach</SelectItem>
						</SelectContent>
					</Select>

					<Select defaultValue="Apple" disabled>
						<SelectTrigger style={{ minWidth: "12rem" }}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="Apple">Apple</SelectItem>
						</SelectContent>
					</Select>
				</Row>
			</Panel>
		</Section>
	);
}

function ComboboxSection() {
	return (
		<Section
			title="Combobox"
			description="Filterable input with popup list, check indicator, and empty state."
		>
			<Panel>
				<Row>
					<Combobox items={FRUITS}>
						<ComboboxInput
							placeholder="Search fruit…"
							style={{ minWidth: "14rem" }}
						/>
						<ComboboxContent>
							<ComboboxEmpty>No fruit found.</ComboboxEmpty>
							<ComboboxList>
								{(item: string) => (
									<ComboboxItem key={item} value={item}>
										{item}
									</ComboboxItem>
								)}
							</ComboboxList>
						</ComboboxContent>
					</Combobox>

					<Combobox items={FRUITS} defaultValue="Mango">
						<ComboboxInput
							placeholder="Preselected"
							style={{ minWidth: "14rem" }}
						/>
						<ComboboxContent>
							<ComboboxEmpty>No fruit found.</ComboboxEmpty>
							<ComboboxList>
								{(item: string) => (
									<ComboboxItem key={item} value={item}>
										{item}
									</ComboboxItem>
								)}
							</ComboboxList>
						</ComboboxContent>
					</Combobox>

					<Combobox items={FRUITS} disabled>
						<ComboboxInput
							placeholder="Disabled"
							style={{ minWidth: "14rem" }}
						/>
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
				</Row>
			</Panel>
		</Section>
	);
}

function FieldSection() {
	return (
		<Section
			title="Field"
			description="Label, control, description, and error wired together with Base UI Field."
		>
			<Panel>
				<Stack>
					<Field>
						<FieldLabel>Display name</FieldLabel>
						<FieldControl placeholder="Ada Lovelace" />
						<FieldDescription>Shown on your public profile.</FieldDescription>
					</Field>

					<Field invalid>
						<FieldLabel>Username</FieldLabel>
						<FieldControl defaultValue="ada lovelace" />
						<FieldDescription>
							Lowercase letters and digits only.
						</FieldDescription>
						<FieldError match>Usernames cannot contain spaces.</FieldError>
					</Field>

					<Field disabled>
						<FieldLabel>Organization</FieldLabel>
						<FieldControl defaultValue="Senly Inc." />
						<FieldDescription>
							Managed by your workspace admin.
						</FieldDescription>
					</Field>
				</Stack>
			</Panel>
		</Section>
	);
}

function NumberFieldSection() {
	return (
		<Section
			title="NumberField"
			description="Stepper with decrement/increment buttons; default, bounded, and disabled."
		>
			<Panel>
				<Row>
					<NumberField defaultValue={3} aria-label="Quantity" />
					<NumberField
						defaultValue={50}
						min={0}
						max={100}
						step={10}
						aria-label="Percent"
					/>
					<NumberField defaultValue={1} disabled aria-label="Disabled" />
				</Row>
			</Panel>
		</Section>
	);
}

function InputOTPDemo() {
	const [value, setValue] = useState("");
	return (
		<Stack maxWidth="28rem">
			<InputOTP length={6} value={value} onChange={setValue} />
			<span style={{ fontSize: "0.8125rem" }}>
				Value: <code>{value || "—"}</code>
			</span>
		</Stack>
	);
}

function InputOTPSection() {
	return (
		<Section
			title="InputOTP"
			description="Six single-character slots with auto-advance, backspace, and paste handling."
		>
			<Panel label="Controlled">
				<InputOTPDemo />
			</Panel>
			<Panel label="Filled and disabled">
				<Stack maxWidth="28rem">
					<InputOTP length={6} value="482913" onChange={() => {}} />
					<InputOTP length={6} value="12" onChange={() => {}} disabled />
					<InputOTP length={4} value="" onChange={() => {}} inputMode="text" />
				</Stack>
			</Panel>
		</Section>
	);
}

function CalendarDemo() {
	const [selected, setSelected] = useState<Date | undefined>(() => new Date());
	return (
		<Stack maxWidth="28rem">
			<Calendar mode="single" selected={selected} onSelect={setSelected} />
			<span style={{ fontSize: "0.8125rem" }}>
				Selected: <code>{selected ? selected.toDateString() : "none"}</code>
			</span>
		</Stack>
	);
}

function DateRangePickerDemo() {
	const [range, setRange] = useState<DateRange>({ from: undefined });
	return (
		<Stack maxWidth="28rem">
			<DateRangePicker value={range} onChange={setRange} />
			<span style={{ fontSize: "0.8125rem" }}>
				Range:{" "}
				<code>
					{range.from ? range.from.toDateString() : "—"} →{" "}
					{range.to ? range.to.toDateString() : "—"}
				</code>
			</span>
		</Stack>
	);
}

function DatePickerDemo() {
	const [date, setDate] = useState<Date | undefined>();
	return (
		<Stack maxWidth="16rem">
			<DatePicker value={date} onChange={setDate} />
			<DatePicker defaultValue={new Date()} />
			<DatePicker disabled />
			<span style={{ fontSize: "0.8125rem" }}>
				Selected: <code>{date ? date.toDateString() : "none"}</code>
			</span>
		</Stack>
	);
}

function CalendarSection() {
	return (
		<Section
			title="Calendar"
			description="react-day-picker wrapped with senly-calendar styles; single-select controlled, the DateRangePicker with start/end fields and presets, and the popover DatePicker."
		>
			<Panel label="Single">
				<CalendarDemo />
			</Panel>
			<Panel label="Date range">
				<DateRangePickerDemo />
			</Panel>
			<Panel label="Date picker">
				<DatePickerDemo />
			</Panel>
		</Section>
	);
}

export function FormsSections(): JSX.Element {
	return (
		<>
			<ButtonSection />
			<CopyButtonSection />
			<InputSection />
			<LabelSection />
			<TextareaSection />
			<CheckboxSection />
			<SwitchSection />
			<RadioGroupSection />
			<SliderSection />
			<ToggleSection />
			<ToggleGroupSection />
			<SelectSection />
			<ComboboxSection />
			<FieldSection />
			<NumberFieldSection />
			<InputOTPSection />
			<CalendarSection />
		</>
	);
}
