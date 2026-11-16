import { Link } from "@tanstack/react-router";

import type { ProviderCallbackListRow } from "../../../../src/lanes/domain/contract";
import { withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { StreamTimeCell } from "../../components/time-cell";
import { CALLBACK_COLUMNS } from "./list";
import { CALLBACK_OUTCOME_LABELS } from "./search";

const SECONDARY_COLUMNS: Readonly<Record<string, true>> = {
	response: true,
	phone: true,
	correlation: true,
	provider: true,
};

const relatedColumns = (
	omitId?: string,
): RelatedColumn<ProviderCallbackListRow>[] =>
	withSortKeys(
		CALLBACK_COLUMNS.filter((column) => column.id !== omitId).map((column) => {
			if (column.id === "received") {
				return {
					...column,
					cell: (callback: ProviderCallbackListRow) => (
						<Link
							to="/callbacks/$id"
							params={{ id: callback.id }}
							className="domain-rows__link"
						>
							<StreamTimeCell iso={callback.createdAt} />
						</Link>
					),
				};
			}
			return SECONDARY_COLUMNS[column.id] === true
				? { ...column, hiddenByDefault: true }
				: column;
		}),
		{ received: "created", handled: "outcome" },
	);

export const CALLBACK_TABLE_COLUMNS = relatedColumns("object");

export const SAME_REFERENCE_TABLE_COLUMNS = relatedColumns();

export const CALLBACK_FILTER_LABELS = { outcome: CALLBACK_OUTCOME_LABELS };
