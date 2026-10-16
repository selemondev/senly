import type { ReactElement, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Icon(props: IconProps): ReactElement {
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			{...props}
		/>
	);
}

export function CheckIcon(props: IconProps): ReactElement {
	return (
		<Icon strokeWidth="2" {...props}>
			<path d="M13 4.5 6.5 11 3.5 8" />
		</Icon>
	);
}

export function CopyIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
			<path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
		</Icon>
	);
}

export function XIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<path d="M12 4 4 12M4 4l8 8" />
		</Icon>
	);
}

export function SpinnerIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<path d="M8 2a6 6 0 1 0 6 6" />
		</Icon>
	);
}

export function SuccessIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<circle cx="8" cy="8" r="6.25" />
			<path d="m5.5 8 1.75 1.75L10.5 6.5" />
		</Icon>
	);
}

export function ErrorIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<circle cx="8" cy="8" r="6.25" />
			<path d="M10 6 6 10M6 6l4 4" />
		</Icon>
	);
}

export function WarningIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5z" />
			<path d="M8 6.25v3M8 11.25h.01" />
		</Icon>
	);
}

export function InfoIcon(props: IconProps): ReactElement {
	return (
		<Icon {...props}>
			<circle cx="8" cy="8" r="6.25" />
			<path d="M8 7.25V11M8 5h.01" />
		</Icon>
	);
}
