import {
	type IconRect,
	type NetworkLogo,
	walletIcon,
} from "@senly/billing-core";
import type { MouseEvent, ReactNode } from "react";

import { LogoMark } from "./logo";

export function WalletIcon({
	icon,
	name,
	logo,
}: {
	icon: string | null;
	name: string;
	logo?: NetworkLogo | null;
}) {
	const source = walletIcon(icon);
	if (source)
		return (
			<img
				className="senly-checkout__wallet-icon"
				src={source}
				alt=""
				width={32}
				height={32}
				draggable={false}
			/>
		);
	if (logo)
		return (
			<span className="senly-checkout__wallet-icon" aria-hidden="true">
				<LogoMark logo={logo} />
			</span>
		);
	return (
		<span
			className="senly-checkout__wallet-icon senly-checkout__wallet-initial"
			aria-hidden="true"
		>
			{name.trim().charAt(0).toUpperCase()}
		</span>
	);
}

type WalletRowProps = {
	name: string;
	icon: string | null;
	logo?: NetworkLogo | null;
	detail?: ReactNode;
	accessibleName: string;
	href?: string;
	onSelect?: (iconRect: IconRect | null) => void;
	disabled?: boolean;
};

export function WalletRow({
	name,
	icon,
	logo,
	detail,
	accessibleName,
	href,
	onSelect,
	disabled = false,
}: WalletRowProps) {
	const select = onSelect
		? (event: MouseEvent<HTMLElement>) =>
				onSelect(
					event.currentTarget
						.querySelector(".senly-checkout__wallet-icon")
						?.getBoundingClientRect() ?? null,
				)
		: undefined;
	const content = (
		<>
			<span className="senly-checkout__wallet-row-text">
				<span className="senly-checkout__wallet-row-name">{name}</span>
				{detail ? (
					<span className="senly-checkout__wallet-row-detail">{detail}</span>
				) : null}
			</span>
			<WalletIcon icon={icon} name={name} logo={logo} />
		</>
	);
	if (href !== undefined && !disabled)
		return (
			<a
				className="senly-checkout__wallet-row"
				href={href}
				aria-label={accessibleName}
				onClick={select}
			>
				{content}
			</a>
		);
	return (
		<button
			type="button"
			className="senly-checkout__wallet-row"
			aria-label={accessibleName}
			disabled={disabled}
			onClick={select}
		>
			{content}
		</button>
	);
}
