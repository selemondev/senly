import { splitAddress } from "@senly/billing-core";

export function AddressText({
	address,
	short = false,
}: {
	address: string;
	short?: boolean;
}) {
	const { start, middle, end } = splitAddress(address);
	return (
		<span
			className="senly-checkout__address"
			data-short={short ? "" : undefined}
			title={short ? address : undefined}
			translate="no"
		>
			<span className="senly-checkout__address-edge">{start}</span>
			<span className="senly-checkout__address-middle">
				{short && middle ? "…" : middle}
			</span>
			<span className="senly-checkout__address-edge">{end}</span>
		</span>
	);
}
