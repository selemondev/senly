import { ArrowRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { z } from "zod";

import { isInlineCommand, senlyCommandInText } from "../../lib/inline-command";
import { cn } from "../landing/kit/cn";
import {
	type Brand,
	BrandLogo,
	brandNames,
	renderBrandText,
} from "../site/brand-label";

const INLINE_CONTENT_CLASS =
	"[&_a]:font-medium [&_a]:text-fd-foreground [&_a]:underline [&_a]:decoration-brand-text/60 [&_a]:underline-offset-4 [&_a]:transition-[text-decoration-color,text-decoration-thickness] [&_a:hover]:decoration-brand-text [&_a:hover]:decoration-2 [&_code]:rounded [&_code]:bg-fd-foreground/5 [&_code]:px-1.25 [&_code]:font-mono [&_code]:text-[0.875em] [&_code]:text-fd-foreground";

const codeText = z.string();

export function DocsCode({
	children,
	className,
	cliPage,
	...props
}: ComponentProps<"code"> & { cliPage: boolean }) {
	const text = codeText.safeParse(children).data;
	return (
		<code
			{...props}
			className={cn(
				className,
				text && isInlineCommand(text, cliPage) && "inline-command",
			)}
		>
			{children}
		</code>
	);
}

export function withInlineCommands(description: ReactNode): ReactNode {
	if (!description) return description;
	const text = codeText.safeParse(description).data;
	if (!text) return description;
	if (text.includes("`")) return <InlineText text={text} />;
	if (!senlyCommandInText.test(text)) return description;
	return (
		<InlineText
			text={text.replaceAll(new RegExp(senlyCommandInText, "g"), "`$&`")}
		/>
	);
}

function InlineText({ text }: { text: string }) {
	return text.split("`").map((part, index) =>
		index % 2 === 1 ? (
			<code
				key={index}
				className={cn(
					"rounded border border-fd-border/70 bg-fd-foreground/5 px-1.5 py-0.5 font-mono text-[0.875em] text-fd-foreground",
					isInlineCommand(part) ? "inline-command" : "font-medium",
				)}
			>
				{part}
			</code>
		) : (
			part
		),
	);
}

interface DocsHeroProps {
	eyebrow?: string;
	headline: string;
	summary: string;
	ctaHref?: string;
	ctaLabel?: string;
	secondaryHref?: string;
	secondaryLabel?: string;
}

export function DocsHero({
	eyebrow,
	headline,
	summary,
	ctaHref,
	ctaLabel,
	secondaryHref,
	secondaryLabel,
}: DocsHeroProps) {
	return (
		<section className="not-prose mt-2 mb-12 flex flex-col gap-3">
			{eyebrow ? (
				<p className="text-sm font-medium text-fd-muted-foreground">
					{eyebrow}
				</p>
			) : null}
			<p className="font-display text-[1.375rem] leading-[1.35] font-medium tracking-[-0.015em] text-pretty text-fd-foreground sm:text-[1.625rem]">
				{headline}
			</p>
			<p className="max-w-[40rem] text-base leading-relaxed text-pretty text-fd-muted-foreground">
				<InlineText text={summary} />
			</p>

			{(ctaHref && ctaLabel) || (secondaryHref && secondaryLabel) ? (
				<div className="mt-3 flex flex-wrap items-center gap-2">
					{ctaHref && ctaLabel ? (
						<a
							href={ctaHref}
							className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#a83a00] bg-brand-deep px-3.5 text-sm font-medium text-white transition-colors hover:bg-[#a83a00] sm:h-9"
						>
							{ctaLabel}
							<ArrowRight aria-hidden="true" className="size-3.5" />
						</a>
					) : null}
					{secondaryHref && secondaryLabel ? (
						<a
							href={secondaryHref}
							className="inline-flex h-10 items-center rounded-lg border border-fd-border bg-fd-secondary px-3.5 text-sm font-medium text-fd-secondary-foreground transition-colors hover:bg-[var(--senly-color-secondary-hover)] sm:h-9"
						>
							{secondaryLabel}
						</a>
					) : null}
				</div>
			) : null}
		</section>
	);
}

export function FeatureGrid({ children }: { children: ReactNode }) {
	return <ul className="not-prose my-6 flex flex-col gap-5">{children}</ul>;
}

interface FeatureTileProps {
	title: string;
	description: string;
	href?: string;
}

export function FeatureTile({ title, description, href }: FeatureTileProps) {
	return (
		<li className="flex flex-col gap-1">
			<p className="font-medium text-fd-foreground">
				{href ? (
					<a
						href={href}
						className="underline decoration-brand-text/60 underline-offset-4 transition-[text-decoration-color,text-decoration-thickness] hover:decoration-brand-text hover:decoration-2"
					>
						<InlineText text={title} />
					</a>
				) : (
					<InlineText text={title} />
				)}
			</p>
			<p className="text-[0.9375rem] leading-relaxed text-pretty text-fd-muted-foreground">
				<InlineText text={description} />
			</p>
		</li>
	);
}

export function StepRail({ children }: { children: ReactNode }) {
	return (
		<ol className="not-prose my-6 ms-2 flex flex-col gap-6 border-s border-fd-border ps-6 sm:ms-4 sm:ps-7">
			{children}
		</ol>
	);
}

interface StepItemProps {
	number: string;
	title: string;
	children: ReactNode;
}

export function StepItem({ number, title, children }: StepItemProps) {
	return (
		<li className="relative flex flex-col gap-1">
			<span
				aria-hidden="true"
				className="absolute -start-[2.375rem] top-0 flex size-7 items-center justify-center rounded-full border border-fd-border bg-fd-card font-mono text-xs font-medium text-fd-foreground tabular-nums sm:-start-[2.625rem]"
			>
				{number}
			</span>
			<p className="font-display text-base leading-7 font-semibold text-fd-foreground">
				{title}
			</p>
			<div
				className={`text-[0.9375rem] leading-relaxed text-pretty text-fd-muted-foreground ${INLINE_CONTENT_CLASS}`}
			>
				{children}
			</div>
		</li>
	);
}

const FLOW_NODES = [
	{
		label: "Product",
		prefix: "prod_",
		role: "What you sell",
	},
	{
		label: "Price",
		prefix: "price_",
		role: "Amount and billing interval",
	},
	{
		label: "Checkout",
		prefix: "cs_",
		role: "Items and payment options",
	},
	{
		label: "Payment intent",
		prefix: "pi_",
		role: "Collection attempt",
	},
	{
		label: "Invoice",
		prefix: "in_",
		role: "Charges and amount due",
	},
	{
		label: "Benefit grant",
		prefix: "bgr_",
		role: "Customer access",
	},
] as const;

export function ArchitectureFlow() {
	return (
		<figure className="not-prose my-6 overflow-hidden rounded-xl border border-fd-border bg-fd-card">
			<figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-fd-border px-4 py-3 text-sm">
				<span className="font-medium text-fd-foreground">Billing records</span>
				<span className="text-fd-muted-foreground">
					Each subscription renewal creates an invoice
				</span>
			</figcaption>
			<ol className="divide-y divide-fd-border">
				{FLOW_NODES.map((node, index) => (
					<li
						key={node.label}
						className="grid grid-cols-[1.5rem_1fr_auto] items-baseline gap-x-3 px-4 py-3 text-sm"
					>
						<span className="font-mono text-xs text-fd-muted-foreground tabular-nums">
							0{index + 1}
						</span>
						<span className="flex flex-col gap-x-2 sm:flex-row sm:items-baseline">
							<span className="font-medium text-fd-foreground">
								{node.label}
							</span>
							<span className="text-fd-muted-foreground">{node.role}</span>
						</span>
						<code className="font-mono text-xs text-fd-muted-foreground">
							{node.prefix}…
						</code>
					</li>
				))}
			</ol>
		</figure>
	);
}

export function RailCardGrid({ children }: { children: ReactNode }) {
	return (
		<div className="not-prose my-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
			{children}
		</div>
	);
}

const brandCells = new Map<ReactNode, ReactNode>(
	[
		...brandNames,
		"Tron Nile",
		"Solana Devnet",
		"Local Solana",
		"Local EVM",
		"Ethereum Sepolia",
		"Base Sepolia",
		"Arbitrum Sepolia",
		"Optimism Sepolia",
		"Polygon Amoy",
		"USDC, USDT",
		"EVM, Solana",
		"EVM networks",
		"M-PESA through Daraja",
		"S3 and LLM clients",
	].map((label) => [
		label,
		<span key={label} className="whitespace-nowrap">
			{renderBrandText(label)}
		</span>,
	]),
);

export function BrandCell({ children, ...props }: ComponentProps<"td">) {
	return <td {...props}>{brandCells.get(children) ?? children}</td>;
}

interface RailCardProps {
	title: string;
	brand?: Brand;
	badge: string;
	description: string;
	href: string;
	activeInDev?: boolean;
}

export function RailCard({
	title,
	brand,
	badge,
	description,
	href,
	activeInDev = false,
}: RailCardProps) {
	return (
		<a
			href={href}
			className="flex flex-col gap-2 rounded-xl border border-fd-border bg-fd-card p-4 text-sm transition-colors hover:bg-fd-accent/80"
		>
			<span className="flex items-baseline justify-between gap-3">
				<span className="inline-flex items-center gap-1.5 font-medium text-fd-foreground">
					{brand && <BrandLogo name={brand} />}
					{title}
				</span>
				<span
					className={
						activeInDev
							? "font-mono text-xs text-brand-text"
							: "font-mono text-xs text-fd-muted-foreground"
					}
				>
					{badge}
				</span>
			</span>
			<span className="leading-relaxed text-fd-muted-foreground">
				{renderBrandText(description)}
			</span>
			<span className="inline-flex items-center gap-1.5 font-medium text-fd-foreground">
				Read guide
				<ArrowRight aria-hidden="true" className="size-4" />
			</span>
		</a>
	);
}
