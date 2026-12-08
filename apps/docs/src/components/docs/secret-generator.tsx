"use client";

import { Check, Copy, RefreshCw, Terminal } from "lucide-react";
import { useState } from "react";

const generateHexSecret = (): string => {
	const randomBytes = new Uint8Array(32);
	window.crypto.getRandomValues(randomBytes);
	return Array.from(randomBytes, (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
};

export function SecretGenerator() {
	const [secretValue, setSecretValue] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	const handleGenerate = () => {
		setSecretValue(generateHexSecret());
		setCopied(false);
	};

	const handleCopy = async () => {
		if (secretValue === null) return;
		try {
			await navigator.clipboard.writeText(secretValue);
			setCopied(true);
			window.setTimeout(() => {
				setCopied(false);
			}, 1800);
		} catch {
			// Clipboard API unavailable in restricted contexts
		}
	};

	const hasSecret = secretValue !== null;

	return (
		<div className="not-prose my-5 overflow-hidden rounded-xl border border-fd-border bg-fd-card shadow-xs">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-fd-border bg-fd-muted/40 px-3.5 py-2">
				<div className="flex items-center gap-2 text-xs font-medium text-fd-muted-foreground">
					<Terminal aria-hidden="true" className="size-3.5 text-brand-text" />
					<span className="font-mono text-fd-foreground">
						openssl rand -hex 32
					</span>
					<span className="hidden rounded border border-fd-border bg-fd-background px-1.5 py-0.5 text-[11px] font-normal text-fd-muted-foreground sm:inline-block">
						Local Web Crypto
					</span>
				</div>

				{/* Optical alignment (jakub.kr): icon-side padding = text-side padding - 2px (pl-2 pr-2.5) */}
				<button
					type="button"
					onClick={handleGenerate}
					className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-[#a83a00] bg-brand-deep pl-2 pr-2.5 text-xs leading-none font-medium whitespace-nowrap text-white transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-[#a83a00] active:scale-[0.97]"
				>
					<RefreshCw aria-hidden="true" className="size-3 shrink-0" />
					<span>Generate</span>
				</button>
			</div>

			<div className="px-4 py-3.5 font-mono text-[13px] leading-relaxed">
				<div className="flex items-center gap-2 text-fd-muted-foreground">
					<span className="select-none text-brand-text">$</span>
					<span>openssl rand -hex 32</span>
				</div>

				<div className="mt-1.5 flex min-h-[24px] items-center justify-between gap-3">
					<code
						className={
							hasSecret
								? "break-all text-fd-foreground selection:bg-brand/20"
								: "select-none text-fd-muted-foreground/60"
						}
					>
						{secretValue ??
							"••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••"}
					</code>

					{/* Optical alignment (jakub.kr): icon-side padding = text-side padding - 2px (pl-1.5 pr-2) */}
					<button
						type="button"
						disabled={!hasSecret}
						onClick={() => void handleCopy()}
						aria-label="Copy generated secret"
						className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border border-fd-border bg-fd-secondary pl-1.5 pr-2 font-sans text-[11px] leading-none font-medium whitespace-nowrap text-fd-secondary-foreground transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-fd-accent active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-fd-secondary"
					>
						<span className="relative grid size-3 shrink-0 place-items-center">
							<Copy
								aria-hidden="true"
								className={`col-start-1 row-start-1 size-3 transition-[opacity,transform,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
									copied
										? "scale-50 opacity-0 blur-[2px]"
										: "scale-100 opacity-100 blur-0"
								}`}
							/>
							<Check
								aria-hidden="true"
								className={`col-start-1 row-start-1 size-3 text-emerald-500 transition-[opacity,transform,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
									copied
										? "scale-100 opacity-100 blur-0"
										: "scale-50 opacity-0 blur-[2px]"
								}`}
							/>
						</span>
						<span className="grid items-center justify-items-start">
							<span
								className={
									copied
										? "col-start-1 row-start-1 invisible"
										: "col-start-1 row-start-1"
								}
								aria-hidden={copied}
							>
								Copy
							</span>
							<span
								className={
									copied
										? "col-start-1 row-start-1"
										: "col-start-1 row-start-1 invisible"
								}
								aria-hidden={!copied}
							>
								Copied
							</span>
						</span>
					</button>
				</div>
			</div>
		</div>
	);
}
