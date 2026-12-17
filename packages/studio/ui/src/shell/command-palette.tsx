import { Dialog, DialogContent, DialogTitle } from "@senly/ui/react/dialog";
import { Input } from "@senly/ui/react/input";
import { Kbd } from "@senly/ui/react/kbd";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import {
	Fragment,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { useActions } from "./action-registry";
import type { StudioAction } from "./action-registry";
import { useRecordActions } from "./use-record-actions";
import type { RecordSearchStatus } from "./use-record-actions";

const matches = (action: StudioAction, query: string): boolean => {
	if (query === "") return true;
	const needle = query.toLowerCase();
	if (action.label.toLowerCase().includes(needle)) return true;
	if (action.group.toLowerCase().includes(needle)) return true;
	for (const keyword of action.keywords ?? []) {
		if (keyword.toLowerCase().includes(needle)) return true;
	}
	return false;
};

const groupOrder = (actions: StudioAction[]): string[] => {
	const seen: string[] = [];
	for (const action of actions) {
		if (!seen.includes(action.group)) seen.push(action.group);
	}
	return seen;
};

const recordNoteFor = (
	status: RecordSearchStatus,
	term: string,
): string | null => {
	if (status === "loading") return "Searching provider records…";
	if (status === "empty")
		return `No record matches “${term}”. Paste a full record ID such as cus_… or pi_…, or a provider receipt or request ID.`;
	if (status === "error") return "Provider record search failed.";
	return null;
};

export const CommandPalette = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const actions = useActions();
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);

	const records = useRecordActions(query, open);
	const matched: StudioAction[] = [];
	for (const action of actions) {
		if (matches(action, query)) matched.push(action);
	}
	const visible = [...matched, ...records.actions];
	const active = visible[Math.min(activeIndex, visible.length - 1)];
	const recordNote = recordNoteFor(records.status, query.trim());

	const chosen = useRef<StudioAction | null>(null);

	const opener = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!open) return;
		const focused = document.activeElement;
		opener.current =
			focused instanceof HTMLElement && focused !== document.body
				? focused
				: null;
	}, [open]);

	useEffect(() => {
		if (!open) return;
		chosen.current = null;
		setQuery("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [open]);

	const choose = (action: StudioAction): void => {
		chosen.current = action;
		onOpenChange(false);
	};

	const runActive = (): void => {
		if (active !== undefined) choose(active);
	};

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			onOpenChangeComplete={(isOpen) => {
				if (isOpen) return;
				const returnTo = opener.current;
				opener.current = null;
				if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
				const action = chosen.current;
				chosen.current = null;
				action?.run();
			}}
		>
			<DialogContent
				instant
				className="studio-palette"
				showClose={false}
				finalFocus={false}
			>
				<DialogTitle className="studio-visually-hidden">
					Command palette
				</DialogTitle>
				<Input
					ref={inputRef}
					placeholder="Search pages, actions, record IDs or provider receipts…"
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0 ? 0 : (index + 1) % visible.length,
							);
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0
									? 0
									: (index - 1 + visible.length) % visible.length,
							);
						} else if (event.key === "Enter") {
							event.preventDefault();
							runActive();
						}
					}}
					role="combobox"
					aria-expanded={visible.length > 0}
					aria-autocomplete="list"
					aria-controls={listId}
					aria-activedescendant={
						active === undefined ? undefined : `${listId}-${active.id}`
					}
					aria-label="Search pages, actions, record IDs or provider receipts"
				/>
				<div className="studio-palette__list" id={listId} role="listbox">
					{visible.length === 0 ? (
						recordNote === null ? (
							<p className="studio-palette__empty">
								No page or action matches “{query}”. Try a page name, an action,
								a record ID such as cus_…, or a provider receipt.
							</p>
						) : null
					) : (
						groupOrder(visible).map((group) => (
							<div className="studio-palette__group" key={group}>
								<p className="studio-palette__group-label">{group}</p>
								{visible.map((action) =>
									action.group === group ? (
										<button
											type="button"
											key={action.id}
											id={`${listId}-${action.id}`}
											role="option"
											aria-selected={action.id === active?.id}
											data-active={
												action.id === active?.id ? "true" : undefined
											}
											className="studio-palette__item"
											onMouseMove={() =>
												setActiveIndex(visible.indexOf(action))
											}
											onClick={() => choose(action)}
										>
											<span>{action.label}</span>
											{action.hotkey === undefined ? null : (
												<Kbd className="studio-shortcut">
													{formatForDisplay(action.hotkey)}
												</Kbd>
											)}
											{action.sequence === undefined ? null : (
												<span className="studio-shortcut">
													{action.sequence.map((step, index) => (
														<Fragment key={step}>
															{index > 0 ? " then " : null}
															<Kbd>{formatForDisplay(step)}</Kbd>
														</Fragment>
													))}
												</span>
											)}
										</button>
									) : null,
								)}
							</div>
						))
					)}
					{recordNote === null ? null : (
						<p className="studio-palette__empty" role="status">
							{recordNote}
						</p>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
};
