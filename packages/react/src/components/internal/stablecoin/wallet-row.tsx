import {
	type IconRect,
	walletMark,
	type NetworkLogo,
	walletAccent,
	walletIcon,
} from "@senly/billing-core";
import {
	type CSSProperties,
	type MouseEvent,
	type ReactNode,
	useEffect,
	useState,
} from "react";

import { LogoMark } from "./logo";

export function useWalletAccent(
	name: string,
	icon: string | null,
	logo: NetworkLogo | null | undefined,
): CSSProperties | undefined {
	const { source, accent: solid } = walletMark(name, icon, logo);
	const [sampled, setSampled] = useState<{
		source: string;
		accent: string | null;
	} | null>(null);
	useEffect(() => {
		if (!source) return;
		let live = true;
		walletAccent(source).then((accent) => {
			if (live) setSampled({ source, accent });
		});
		return () => {
			live = false;
		};
	}, [source]);
	const accent = source
		? sampled?.source === source
			? sampled.accent
			: null
		: solid;
	if (!accent) return undefined;
	const style: CSSProperties & Record<`--${string}`, string> = {
		"--senly-wallet-accent": accent,
	};
	return style;
}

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
	detailWarning?: boolean;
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
	detailWarning = false,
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
	const style = useWalletAccent(name, icon, logo);
	const content = (
		<>
			<span className="senly-checkout__wallet-row-text">
				<span className="senly-checkout__wallet-row-name">{name}</span>
				{detail ? (
					<span
						className="senly-checkout__wallet-row-detail"
						data-tone={detailWarning ? "warning" : undefined}
					>
						{detail}
					</span>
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
				style={style}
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
			style={style}
			disabled={disabled}
			onClick={select}
		>
			{content}
		</button>
	);
}
