"use client";

import { useEffect, useRef, useState } from "react";

import { type ThemeMode, type ThemeVars, themeCss } from "./theme-palette";

type CopyState = "idle" | "copied" | "failed";

/** github-dark's CSS scopes, the theme the site's code windows render with. */
const TOKEN = {
	plain: "text-[#e1e4e8]",
	attribute: "text-[#b392f0]",
	operator: "text-[#f97583]",
	string: "text-[#9ecbff]",
	property: "text-[#ffab70]",
	value: "text-[#79b8ff]",
};

/** Numbers each line from a CSS counter in the gutter, so selection and copy skip the numbers. */
const LINE =
	"relative block [counter-increment:line] before:absolute before:-left-16 before:w-9 before:indent-0 before:text-right before:text-white/40 before:content-[counter(line)]";

/**
 * The rule the preview applies, highlighted like the site's code windows, with a chip beside each
 * colour. Copy takes the same text without the chips. Fills the window body it sits in.
 */
export function ThemeCssCode({
	mode,
	vars,
}: {
	mode: ThemeMode;
	vars: ThemeVars;
}) {
	const [state, setState] = useState<CopyState>("idle");
	const timer = useRef<number>(undefined);
	const css = themeCss(mode, vars);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	async function copy() {
		window.clearTimeout(timer.current);
		try {
			await navigator.clipboard.writeText(css);
			setState("copied");
		} catch {
			setState("failed");
		}
		timer.current = window.setTimeout(() => setState("idle"), 2000);
	}

	return (
		<div className="relative h-full min-w-0 bg-[#16161a] text-[#e1e4e8]">
			<button
				type="button"
				onClick={copy}
				aria-label="Copy theme CSS"
				className="absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-lg text-white/60 transition-colors hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--senly-color-ring)] motion-reduce:transition-none"
			>
				{state === "copied" ? (
					<svg
						aria-hidden="true"
						viewBox="0 0 16 16"
						className="size-4 text-brand"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M3 8.5l3 3 7-7" />
					</svg>
				) : (
					<svg
						aria-hidden="true"
						viewBox="0 0 16 16"
						className="size-4"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinejoin="round"
					>
						<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
						<path d="M3 10.5V3.5A1 1 0 0 1 4 2.5h6.5" strokeLinecap="round" />
					</svg>
				)}
			</button>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute inset-y-0 left-0 w-12 border-r border-white/10"
			/>
			{/* Lines wrap with a hanging indent on narrow windows instead of scrolling. */}
			<pre
				translate="no"
				className="py-5 pr-16 pl-16 font-mono text-xs leading-[1.7] whitespace-pre-wrap [counter-reset:line]"
			>
				<code>
					<span className={LINE}>
						<span className={TOKEN.plain}>[</span>
						<span className={TOKEN.attribute}>data-senly-theme</span>
						<span className={TOKEN.operator}>=</span>
						<span className={TOKEN.string}>"{mode}"</span>
						<span className={TOKEN.plain}>{"] {"}</span>
					</span>
					{vars.map(([property, value]) => (
						<span key={property} className={`${LINE} pl-[4ch] -indent-[2ch]`}>
							<span className={TOKEN.property}>{property}</span>
							<span className={TOKEN.plain}>: </span>
							{value.startsWith("#") ? (
								<span
									aria-hidden="true"
									className="mr-1.5 inline-block size-2.5 rounded-[3px] align-[-1px] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.2)]"
									style={{ backgroundColor: value }}
								/>
							) : null}
							<span className={TOKEN.value}>{value}</span>
							<span className={TOKEN.plain}>;</span>
						</span>
					))}
					<span className={`${LINE} ${TOKEN.plain}`}>{"}"}</span>
				</code>
			</pre>
			<span role="status" aria-live="polite" className="sr-only">
				{state === "copied"
					? "Copied"
					: state === "failed"
						? "Copy failed"
						: ""}
			</span>
		</div>
	);
}
