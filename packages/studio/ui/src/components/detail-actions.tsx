import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@senly/ui/tooltip";
import { Ellipsis, LoaderCircle } from "lucide-react";
import { Fragment } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	disabledActionLabel,
	orderMenuItems,
	reasonSentence,
} from "../lib/detail-copy";

/** A header button. */
export type DetailAction = {
	id: string;
	/** The visible verb phrase: "Edit", "Finalize invoice". */
	label: string;
	/** The accessible name when the label is short: "Edit customer". */
	name?: string;
	icon?: ReactNode;
	onSelect: () => void;
	/** A lower-case clause: "this connector is read-only". */
	disabledReason?: string | null;
	pending?: boolean;
};

/** A ⋯ menu entry. Destructive entries sort last and are never coloured. */
export type DetailMenuItem = {
	id: string;
	/** "Delete customer…": an ellipsis when the item opens a confirm. */
	label: string;
	onSelect?: () => void;
	/** A `<Link>` for entries that navigate, so Cmd/Ctrl-click still works. */
	render?: ReactElement;
	disabledReason?: string | null;
	destructive?: boolean;
};

const ActionButton = ({
	action,
	variant,
}: {
	action: DetailAction;
	variant: "default" | "outline";
}): ReactElement => {
	const reason = action.disabledReason ?? null;
	const pending = action.pending === true;
	const button = (
		<Button
			variant={variant}
			size="sm"
			disabled={reason !== null || pending}
			focusableWhenDisabled
			aria-busy={pending}
			aria-label={
				reason === null
					? action.name
					: disabledActionLabel(action.name ?? action.label, reason)
			}
			onClick={action.onSelect}
		>
			{pending ? (
				<LoaderCircle
					className="domain-spin"
					aria-hidden="true"
					data-icon="inline-start"
				/>
			) : (
				action.icon
			)}
			{action.label}
		</Button>
	);
	if (reason === null) return button;
	// The reason shows on hover and keyboard focus, not only to a screen reader.
	// A disabled Button takes no pointer events, so the wrapper is the trigger:
	// it catches the hover, and the focusable button's focus bubbles up to it.
	return (
		<Tooltip>
			<TooltipTrigger render={<span className="domain-action-reason" />}>
				{button}
			</TooltipTrigger>
			<TooltipContent>{reasonSentence(reason)}</TooltipContent>
		</Tooltip>
	);
};

const MenuEntry = ({ item }: { item: DetailMenuItem }): ReactElement => {
	const reason = item.disabledReason ?? null;
	return (
		<DropdownMenuItem
			disabled={reason !== null}
			render={item.render}
			onClick={reason === null ? item.onSelect : undefined}
			aria-label={
				reason === null ? undefined : disabledActionLabel(item.label, reason)
			}
		>
			<span className="domain-menu-item">
				<span>{item.label}</span>
				{reason === null ? null : (
					<span className="domain-menu-item__reason">
						{reasonSentence(reason)}
					</span>
				)}
			</span>
		</DropdownMenuItem>
	);
};

/**
 * Secondary outline buttons, at most one filled primary, then a ⋯ menu whose
 * destructive entries sit last behind a separator. Red belongs only to the
 * confirm dialog a destructive entry opens.
 */
export const DetailActions = ({
	primary,
	secondary = [],
	menu = [],
	menuLabel,
}: {
	primary?: DetailAction | undefined;
	secondary?: ReadonlyArray<DetailAction>;
	menu?: ReadonlyArray<DetailMenuItem>;
	/** "More customer actions". */
	menuLabel: string;
}): ReactElement | null => {
	if (primary === undefined && secondary.length === 0 && menu.length === 0)
		return null;
	const items = orderMenuItems(menu);
	return (
		<div className="domain-detail__actions">
			{secondary.map((action) => (
				<ActionButton key={action.id} action={action} variant="outline" />
			))}
			{primary === undefined ? null : (
				<ActionButton action={primary} variant="default" />
			)}
			{items.length === 0 ? null : (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button variant="outline" size="icon-sm" aria-label={menuLabel} />
						}
					>
						<Ellipsis aria-hidden="true" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{items.map((item, index) => (
							<Fragment key={item.id}>
								{item.destructive === true &&
								index > 0 &&
								items[index - 1]?.destructive !== true ? (
									<DropdownMenuSeparator />
								) : null}
								<MenuEntry item={item} />
							</Fragment>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
};
