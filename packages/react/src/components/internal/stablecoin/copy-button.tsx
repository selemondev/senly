import { useEffect, useState } from "react";

const COPIED_MS = 1600;

type CopyButtonProps = {
	value: string;
	label: string;
	copiedLabel: string;
	variant?: "icon" | "block";
	id?: string;
	accessibleName?: string;
};

export function CopyButton({
	value,
	label,
	copiedLabel,
	variant = "icon",
	id,
	accessibleName,
}: CopyButtonProps) {
	const [copies, setCopies] = useState(0);
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (copies === 0) return;
		setCopied(true);
		const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [copies]);
	const copy = () => {
		navigator.clipboard?.writeText(value).then(
			() => setCopies((count) => count + 1),
			() => undefined,
		);
	};
	const text = copied ? copiedLabel : label;
	return (
		<>
			<button
				id={id}
				type="button"
				className={
					variant === "block"
						? "senly-checkout__stablecoin-secondary senly-checkout__copy"
						: "senly-checkout__copy senly-checkout__copy--icon"
				}
				data-copied={copied ? "" : undefined}
				aria-label={accessibleName ?? (variant === "icon" ? label : undefined)}
				title={variant === "icon" ? (accessibleName ?? label) : undefined}
				onClick={copy}
			>
				<svg
					className="senly-checkout__copy-icon"
					viewBox="0 0 16 16"
					width="16"
					height="16"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
					focusable="false"
				>
					<g className="senly-checkout__copy-glyph" data-glyph="copy">
						<rect x="5.5" y="5.5" width="8" height="8" rx="1.75" />
						<path d="M10.5 3.5v-.25A1.25 1.25 0 0 0 9.25 2h-5A1.25 1.25 0 0 0 3 3.25v5a1.25 1.25 0 0 0 1.25 1.25h.25" />
					</g>
					<g className="senly-checkout__copy-glyph" data-glyph="check">
						<path d="m3.5 8.5 3 3 6-7" />
					</g>
				</svg>
				{variant === "block" ? <span>{text}</span> : null}
			</button>
			<span
				className="senly-checkout__sr-only"
				role="status"
				aria-live="polite"
			>
				{copied ? copiedLabel : ""}
			</span>
		</>
	);
}
