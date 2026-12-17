import type { ReceiptSummary } from "../../../../src/lanes/domain/contract";
import { formatAssetAmount } from "../../lib/domain-format";

export const receiptAssetAmount = (
	receipt: Pick<
		ReceiptSummary,
		"assetAmount" | "assetId" | "assetSymbol" | "assetDecimals"
	>,
): string | null =>
	receipt.assetAmount === null
		? null
		: formatAssetAmount(
				receipt.assetAmount,
				receipt.assetSymbol ?? receipt.assetId,
				receipt.assetDecimals,
			);
