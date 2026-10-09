/**
 * The pointer a demo's autopilot moves. Its tip sits on the parent's origin, so translating the parent to a
 * point puts the tip on it. A `data-press` attribute on an ancestor shrinks it toward the tip.
 */
export function AutopilotCursor() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 20 20"
			className="absolute -top-[2.5px] -left-1 size-5 origin-[4px_2.5px] drop-shadow-[0_1px_1px_rgb(0_0_0/0.25)] transition-[scale] duration-140 ease-out [[data-press]_&]:scale-85"
		>
			<path
				d="M4 2.5v13.2l3.4-3.1 2.3 5.1 2.2-1-2.3-5h4.6z"
				fill="var(--color-fd-foreground)"
				stroke="var(--color-fd-background)"
				strokeWidth="1.2"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
