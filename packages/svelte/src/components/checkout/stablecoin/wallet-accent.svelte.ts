import {
	type NetworkLogo,
	walletMark,
	walletAccent,
} from "@senly/billing-core";

export function walletAccentStyle(
	get: () => {
		icon: string | null;
		name: string;
		logo?: NetworkLogo | null | undefined;
	},
) {
	const mark = $derived(walletMark(get().name, get().icon, get().logo));
	let sampled = $state<{ source: string; accent: string | null } | null>(null);

	$effect(() => {
		const current = mark.source;
		if (!current) return;
		let live = true;
		walletAccent(current).then((accent) => {
			if (live) sampled = { source: current, accent };
		});
		return () => {
			live = false;
		};
	});

	const accent = $derived(
		mark.source
			? sampled?.source === mark.source
				? sampled.accent
				: null
			: mark.accent,
	);
	return () => (accent ? `--senly-wallet-accent: ${accent}` : undefined);
}
