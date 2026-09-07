import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@senly/ui/card";
import { Input } from "@senly/ui/input";
import { Label } from "@senly/ui/label";
import { Separator } from "@senly/ui/separator";
import { Textarea } from "@senly/ui/textarea";
import type { ReactNode } from "react";
import { useState } from "react";
import type { Swatch } from "./tokens";
import { senlyBranding, senlyPalette } from "./tokens";

type Theme = "light" | "dark";

const VARIANTS = [
	"default",
	"secondary",
	"outline",
	"ghost",
	"destructive",
	"link",
] as const;

const SIZES = ["xs", "sm", "default", "lg"] as const;
const ICON_SIZES = ["icon-xs", "icon-sm", "icon", "icon-lg"] as const;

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

function SwatchGrid({ swatches }: { swatches: Swatch[] }) {
	return (
		<div className="pg-swatches">
			{swatches.map((swatch) => (
				<div className="pg-swatch" key={swatch.name}>
					<span
						className="pg-swatch-chip"
						style={{ background: swatch.value }}
					/>
					<span className="pg-swatch-name">{swatch.name}</span>
					<code className="pg-swatch-value">{swatch.value}</code>
				</div>
			))}
		</div>
	);
}

function Section({
	title,
	description,
	children,
}: {
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<section className="pg-section">
			<div className="pg-section-head">
				<h2 className="pg-section-title">{title}</h2>
				{description ? <p className="pg-section-desc">{description}</p> : null}
			</div>
			{children}
		</section>
	);
}

export function App() {
	const [theme, setTheme] = useState<Theme>("light");
	const isDark = theme === "dark";

	return (
		<div className={isDark ? "pg-root dark" : "pg-root"}>
			<header className="pg-header">
				<div className="pg-brand">
					<span className="pg-brand-mark" />
					<div>
						<h1 className="pg-title">Senly UI Playground</h1>
						<p className="pg-subtitle">
							Senly design system · brand <code>#ff5800</code>
						</p>
					</div>
				</div>
				<Button
					variant="outline"
					size="sm"
					onClick={() => setTheme(isDark ? "light" : "dark")}
				>
					{isDark ? "Light theme" : "Dark theme"}
				</Button>
			</header>

			<main className="pg-main">
				<Section
					title="Button"
					description="Base UI primitive + namespaced senly-* styles. Every variant across every size, plus states."
				>
					<div className="pg-panel">
						<div className="pg-matrix">
							{VARIANTS.map((variant) => (
								<div className="pg-matrix-row" key={variant}>
									<span className="pg-matrix-label">{variant}</span>
									<div className="pg-matrix-cells">
										{SIZES.map((size) => (
											<Button variant={variant} size={size} key={size}>
												Button
											</Button>
										))}
									</div>
								</div>
							))}
						</div>
					</div>

					<div className="pg-panel">
						<span className="pg-panel-label">Icon sizes</span>
						<div className="pg-row">
							{ICON_SIZES.map((size) => (
								<Button
									variant="outline"
									size={size}
									key={size}
									aria-label="Add"
								>
									<PlusIcon />
								</Button>
							))}
						</div>
					</div>

					<div className="pg-panel">
						<span className="pg-panel-label">States</span>
						<div className="pg-row">
							<Button>Default</Button>
							<Button disabled>Disabled</Button>
							<Button variant="destructive">Delete</Button>
							<Button variant="destructive" disabled>
								Delete
							</Button>
							<Button variant="link">Learn more</Button>
						</div>
					</div>
				</Section>

				<Section
					title="Input"
					description="Text field with hairline border, focus ring, and invalid/disabled states."
				>
					<div className="pg-panel">
						<div style={{ display: "grid", gap: "0.75rem", maxWidth: "22rem" }}>
							<Input placeholder="you@example.com" />
							<Input defaultValue="Prefilled value" />
							<Input placeholder="Disabled" disabled />
							<Input placeholder="Invalid input" aria-invalid />
						</div>
					</div>
				</Section>

				<Section title="Label" description="Form label paired with a control.">
					<div className="pg-panel">
						<div
							style={{ display: "grid", gap: "0.375rem", maxWidth: "22rem" }}
						>
							<Label htmlFor="pg-email">Email address</Label>
							<Input id="pg-email" placeholder="you@example.com" />
						</div>
					</div>
				</Section>

				<Section
					title="Textarea"
					description="Multi-line field sharing the input's border, focus ring, and states."
				>
					<div className="pg-panel">
						<div style={{ display: "grid", gap: "0.75rem", maxWidth: "28rem" }}>
							<Textarea placeholder="Leave a note…" />
							<Textarea defaultValue="Prefilled multi-line content." disabled />
						</div>
					</div>
				</Section>

				<Section
					title="Badge"
					description="Compact status label in brand, secondary, outline, and destructive tones."
				>
					<div className="pg-panel">
						<div className="pg-row">
							<Badge>Brand</Badge>
							<Badge variant="secondary">Secondary</Badge>
							<Badge variant="outline">Outline</Badge>
							<Badge variant="destructive">Overdue</Badge>
						</div>
					</div>
				</Section>

				<Section
					title="Card"
					description="Composable surface with soft layered elevation and header, content, and footer slots."
				>
					<div className="pg-panel">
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
					</div>
				</Section>

				<Section
					title="Separator"
					description="Hairline divider for grouping content, horizontal or vertical."
				>
					<div className="pg-panel">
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
					</div>
				</Section>

				<Section
					title="Design tokens"
					description="The Senly palette, anchored on #ff5800."
				>
					<div className="pg-panel">
						<span className="pg-panel-label">Senly</span>
						<SwatchGrid swatches={senlyPalette} />
					</div>

					<div className="pg-panel">
						<span className="pg-panel-label">
							Senly branding · confidence{" "}
							{Math.round(senlyBranding.overallConfidence * 100)}%
						</span>
						<SwatchGrid swatches={senlyBranding.swatches} />
					</div>
				</Section>

				<Section
					title="Next components"
					description="Add a component in packages/ui, then drop it into a section here to see and test it live."
				>
					<div className="pg-panel pg-placeholder">
						Input, Badge, Card, Dialog … coming soon.
					</div>
				</Section>
			</main>
		</div>
	);
}
