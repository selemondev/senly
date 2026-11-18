import { splitAddress } from "@senly/billing-core";

export function AddressText({ address }: { address: string }) {
	const { start, middle, end } = splitAddress(address);
	return (
		<span className="senly-checkout__address" translate="no">
			<span className="senly-checkout__address-edge">{start}</span>
			<span className="senly-checkout__address-middle">{middle}</span>
			<span className="senly-checkout__address-edge">{end}</span>
		</span>
	);
}
