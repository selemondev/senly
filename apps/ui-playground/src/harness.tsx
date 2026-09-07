import type { ReactNode } from "react";

/**
 * Playground harness primitives. Every section file under `./sections` is
 * built from these so the light and dark panes render identical trees.
 */

export function Section({
	title,
	description,
	children,
}: {
	title: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<section
			className="pg-section"
			id={`pg-${title.toLowerCase().replace(/\s+/g, "-")}`}
		>
			<div className="pg-section-head">
				<h2 className="pg-section-title">{title}</h2>
				{description ? <p className="pg-section-desc">{description}</p> : null}
			</div>
			{children}
		</section>
	);
}

export function Panel({
	label,
	children,
}: {
	label?: string;
	children: ReactNode;
}) {
	return (
		<div className="pg-panel">
			{label ? <span className="pg-panel-label">{label}</span> : null}
			{children}
		</div>
	);
}

export function Row({ children }: { children: ReactNode }) {
	return <div className="pg-row">{children}</div>;
}

export function Stack({
	children,
	maxWidth = "22rem",
}: {
	children: ReactNode;
	maxWidth?: string;
}) {
	return (
		<div style={{ display: "grid", gap: "0.75rem", maxWidth }}>{children}</div>
	);
}
