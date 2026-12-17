"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const METHOD_STYLES: Record<
	HttpMethod,
	{ bg: string; fg: string; border: string }
> = {
	GET: {
		bg: "var(--senly-color-success-subtle)",
		fg: "var(--senly-color-success-subtle-foreground)",
		border: "color-mix(in srgb, var(--senly-color-success) 26%, transparent)",
	},
	POST: {
		bg: "var(--senly-color-info-subtle)",
		fg: "var(--senly-color-info-subtle-foreground)",
		border: "color-mix(in srgb, var(--senly-color-info) 26%, transparent)",
	},
	PUT: {
		bg: "var(--senly-color-warning-subtle)",
		fg: "var(--senly-color-warning-subtle-foreground)",
		border: "color-mix(in srgb, var(--senly-color-warning) 30%, transparent)",
	},
	PATCH: {
		bg: "var(--senly-color-warning-subtle)",
		fg: "var(--senly-color-warning-subtle-foreground)",
		border: "color-mix(in srgb, var(--senly-color-warning) 30%, transparent)",
	},
	DELETE: {
		bg: "var(--senly-color-destructive-subtle)",
		fg: "var(--senly-color-destructive-subtle-foreground)",
		border:
			"color-mix(in srgb, var(--senly-color-destructive) 26%, transparent)",
	},
};

function methodStyle(method: string) {
	switch (method.toUpperCase()) {
		case "POST":
			return METHOD_STYLES.POST;
		case "PUT":
			return METHOD_STYLES.PUT;
		case "PATCH":
			return METHOD_STYLES.PATCH;
		case "DELETE":
			return METHOD_STYLES.DELETE;
		default:
			return METHOD_STYLES.GET;
	}
}

export function ApiMethodBadge({ method }: { method: string }) {
	const upper = method.toUpperCase();
	const tone = methodStyle(upper);
	return (
		<span
			className="inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-none font-semibold tracking-wide"
			style={{
				backgroundColor: tone.bg,
				color: tone.fg,
				borderColor: tone.border,
			}}
		>
			{upper}
		</span>
	);
}

export function ApiStatusBadge({ status }: { status: string }) {
	const code = Number(status);
	const tone =
		code >= 200 && code < 300
			? METHOD_STYLES.GET
			: code >= 400 && code < 500
				? METHOD_STYLES.PUT
				: code >= 500
					? METHOD_STYLES.DELETE
					: METHOD_STYLES.POST;

	return (
		<span
			className="inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-none font-semibold"
			style={{
				backgroundColor: tone.bg,
				color: tone.fg,
				borderColor: tone.border,
			}}
		>
			{status}
		</span>
	);
}

export function ApiEndpoint({
	method,
	path,
}: {
	method: string;
	path: string;
}) {
	const [copied, setCopied] = useState(false);
	const upper = method.toUpperCase();

	async function handleCopy() {
		try {
			await navigator.clipboard.writeText(`${upper} ${path}`);
			setCopied(true);
			setTimeout(() => setCopied(false), 1400);
		} catch {
			// Ignore clipboard failures in restricted contexts.
		}
	}

	const segments = path.split(/(\{[^}]+\})/g);

	return (
		<div className="not-prose my-3 flex items-center justify-between gap-3 rounded-xl border border-fd-border bg-fd-card px-3.5 py-2.5 shadow-2xs">
			<div className="flex min-w-0 items-center gap-2.5 overflow-x-auto">
				<ApiMethodBadge method={upper} />
				<code className="font-mono text-[13px] whitespace-nowrap text-fd-foreground">
					{segments.map((seg, i) =>
						seg.startsWith("{") && seg.endsWith("}") ? (
							<span
								key={i}
								className="rounded bg-fd-muted px-1 py-0.5 font-medium text-brand-text"
							>
								{seg}
							</span>
						) : (
							<span key={i}>{seg}</span>
						),
					)}
				</code>
			</div>
			<button
				type="button"
				onClick={handleCopy}
				title="Copy endpoint"
				aria-label={`Copy ${upper} ${path}`}
				className="senly-showcase-pill-btn shrink-0"
			>
				<span className="senly-icon-morph">
					<span data-visible={String(!copied)}>
						<Copy className="size-3.5" aria-hidden="true" />
					</span>
					<span data-visible={String(copied)}>
						<Check className="size-3.5 text-emerald-500" aria-hidden="true" />
					</span>
				</span>
			</button>
		</div>
	);
}
