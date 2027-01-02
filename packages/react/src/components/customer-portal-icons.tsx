import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{children}
		</svg>
	);
}

export function MenuIcon() {
	return (
		<Icon>
			<path d="M2 4h12M2 8h12M2 12h12" />
		</Icon>
	);
}

export function OverviewIcon() {
	return (
		<Icon>
			<rect x="2" y="2" width="5" height="5" rx="1.25" />
			<rect x="9" y="2" width="5" height="5" rx="1.25" />
			<rect x="2" y="9" width="5" height="5" rx="1.25" />
			<rect x="9" y="9" width="5" height="5" rx="1.25" />
		</Icon>
	);
}

export function PlansIcon() {
	return (
		<Icon>
			<path d="M8 1.75 14.25 5 8 8.25 1.75 5 8 1.75Z" />
			<path d="m1.75 8 6.25 3.25L14.25 8" />
			<path d="m1.75 11 6.25 3.25L14.25 11" />
		</Icon>
	);
}

export function PaymentIcon() {
	return (
		<Icon>
			<rect x="1.5" y="3" width="13" height="10" rx="1.5" />
			<path d="M1.5 6h13M4 10h2" />
		</Icon>
	);
}

export function PencilIcon() {
	return (
		<Icon>
			<path d="m10 3 3 3M2 14l3.5-.75 8-8a2.12 2.12 0 0 0-3-3l-8 8L2 14Z" />
		</Icon>
	);
}

export function PhoneIcon() {
	return (
		<Icon>
			<rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
			<path d="M7 12.25h2" />
		</Icon>
	);
}

export function InvoiceIcon() {
	return (
		<Icon>
			<path d="M3.5 1.75h9v12.5l-2.25-1.25L8 14.25 5.75 13 3.5 14.25V1.75Z" />
			<path d="M6 5.25h4M6 8h4" />
		</Icon>
	);
}

export function UsageIcon() {
	return (
		<Icon>
			<path d="M2 13.5h12" />
			<path d="M4 11V8M7 11V4.5M10 11V6.5M13 11V3" />
		</Icon>
	);
}

export function BackIcon() {
	return (
		<Icon>
			<path d="M13 8H3M7 4 3 8l4 4" />
		</Icon>
	);
}

export function CloseIcon() {
	return (
		<Icon>
			<path d="m4 4 8 8M12 4l-8 8" />
		</Icon>
	);
}

export function PlusIcon() {
	return (
		<Icon>
			<path d="M8 3.5v9M3.5 8h9" />
		</Icon>
	);
}

export function ChevronIcon() {
	return (
		<Icon>
			<path d="m4.5 6.25 3.5 3.5 3.5-3.5" />
		</Icon>
	);
}

export function ChevronRightIcon() {
	return (
		<Icon>
			<path d="m6.25 4.5 3.5 3.5-3.5 3.5" />
		</Icon>
	);
}

export function CheckIcon() {
	return (
		<Icon>
			<path d="m3.5 8.25 3 3 6-6.5" />
		</Icon>
	);
}

export function MinusIcon() {
	return (
		<Icon>
			<path d="M5 8h6" />
		</Icon>
	);
}

export function KeyIcon() {
	return (
		<Icon>
			<circle cx="5.25" cy="10.75" r="2.75" />
			<path d="m7.25 8.75 6-6M11 5l1.75 1.75M9.5 6.5l1.25 1.25" />
		</Icon>
	);
}

export function AgentIcon() {
	return (
		<Icon>
			<rect x="2.5" y="4.5" width="11" height="8.5" rx="2" />
			<path d="M8 2v2.5M6 8.5v.5M10 8.5v.5" />
		</Icon>
	);
}

export function AccountIcon() {
	return (
		<Icon>
			<circle cx="8" cy="5.5" r="2.75" />
			<path d="M2.75 14c.6-2.6 2.75-4.25 5.25-4.25S12.65 11.4 13.25 14" />
		</Icon>
	);
}

export function DownloadIcon() {
	return (
		<Icon>
			<path d="M8 2.5v8M4.75 7.5 8 10.75l3.25-3.25M3 13.5h10" />
		</Icon>
	);
}

export function LinkIcon() {
	return (
		<Icon>
			<path d="M6.75 9.25a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-.5.5" />
			<path d="M9.25 6.75a2.5 2.5 0 0 0-3.5 0l-2 2a2.5 2.5 0 0 0 3.5 3.5l.5-.5" />
		</Icon>
	);
}
