import { Button } from "@senly/ui/react/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/react/dropdown-menu";
import { toast } from "@senly/ui/react/toast";
import type { ToastContent } from "@senly/ui/react/toast";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";
import { Ellipsis } from "lucide-react";
import { Fragment } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	disabledActionLabel,
	orderMenuItems,
	reasonSentence,
} from "../lib/detail-copy";
import { explainDomainError } from "../lib/domain-errors";

export type DetailAction = {
	id: string;
	label: string;
	name?: string;
	tone?: "info" | "success" | "warning" | "pause";
	icon?: ReactNode;
	onSelect: () => void;
	disabledReason?: string | null;
	pending?: boolean;
};

export type MenuMutation = {
	run: () => Promise<void>;
	pending: boolean;
	loading: ToastContent;
	success: ToastContent;
	failure: string;
};

export const runMenuMutation = (mutation: MenuMutation): void => {
	void toast.promise(mutation.run(), {
		loading: mutation.loading,
		success: mutation.success,
		error: (error) => ({
			title: mutation.failure,
			description:
				error instanceof Error ? explainDomainError(error).body : undefined,
		}),
	});
};

type MenuItemBase = {
	id: string;
	label: string;
	disabledReason?: string | null;
	destructive?: boolean;
};

export type DetailMenuItem = MenuItemBase &
	(
		| { onSelect: () => void; render?: never; mutation?: never }
		| { render: ReactElement; onSelect?: never; mutation?: never }
		| { mutation: MenuMutation; onSelect?: never; render?: never }
	);

const ActionButton = ({
	action,
	variant,
	size,
}: {
	action: DetailAction;
	variant: "default" | "outline";
	size: DetailActionsSize;
}): ReactElement => {
	const reason = action.disabledReason ?? null;
	const button = (
		<Button
			variant={variant}
			data-action-tone={action.tone}
			size={size}
			pending={action.pending === true}
			disabled={reason !== null}
			focusableWhenDisabled
			aria-label={
				reason === null
					? action.name
					: disabledActionLabel(action.name ?? action.label, reason)
			}
			onClick={action.onSelect}
		>
			{action.icon}
			{action.label}
		</Button>
	);
	if (reason === null) return button;
	return (
		<Tooltip>
			<TooltipTrigger render={<span className="domain-action-reason" />}>
				{button}
			</TooltipTrigger>
			<TooltipContent>{reasonSentence(reason)}</TooltipContent>
		</Tooltip>
	);
};

const selectHandler = (item: DetailMenuItem): (() => void) | undefined => {
	const { mutation } = item;
	if (mutation === undefined) return item.onSelect;
	return () => {
		if (!mutation.pending) runMenuMutation(mutation);
	};
};

export const DetailMenuEntry = ({
	item,
}: {
	item: DetailMenuItem;
}): ReactElement => {
	const reason = item.disabledReason ?? null;
	return (
		<DropdownMenuItem
			variant={item.destructive === true ? "destructive" : "default"}
			disabled={reason !== null}
			render={item.render}
			onClick={reason === null ? selectHandler(item) : undefined}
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

export type DetailActionsSize = "sm" | "default";

export const DetailActions = ({
	primary,
	secondary = [],
	menu = [],
	menuLabel,
	size = "sm",
}: {
	primary?: DetailAction | undefined;
	secondary?: ReadonlyArray<DetailAction>;
	menu?: ReadonlyArray<DetailMenuItem>;
	menuLabel: string;
	size?: DetailActionsSize;
}): ReactElement | null => {
	if (primary === undefined && secondary.length === 0 && menu.length === 0)
		return null;
	const items = orderMenuItems(menu);
	const buttons = [
		...secondary.map((action) => (
			<ActionButton
				key={action.id}
				action={action}
				variant="outline"
				size={size}
			/>
		)),
		...(primary === undefined
			? []
			: [
					<ActionButton
						key={primary.id}
						action={primary}
						variant="default"
						size={size}
					/>,
				]),
	];
	const leading = items.length === 0 ? buttons : buttons.slice(0, -1);
	return (
		<div className="domain-detail__actions">
			{leading}
			{items.length === 0 ? null : (
				<span className="domain-detail__actions-end">
					{buttons.at(-1)}
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									variant="outline"
									size={size === "sm" ? "icon-sm" : "icon"}
									aria-label={menuLabel}
								/>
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
									<DetailMenuEntry item={item} />
								</Fragment>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				</span>
			)}
		</div>
	);
};
