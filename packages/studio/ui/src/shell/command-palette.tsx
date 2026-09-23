import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import { Input } from "@senly/ui/input";
import { Kbd } from "@senly/ui/kbd";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import { useEffect, useId, useRef, useState } from "react";

import { useActions } from "./action-registry";
import type { StudioAction } from "./action-registry";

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

	const visible: StudioAction[] = [];
	for (const action of actions) {
		if (matches(action, query)) visible.push(action);
	}
	const active = visible[Math.min(activeIndex, visible.length - 1)];

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setActiveIndex(0);
		// The dialog mounts its content on open, so the ref is live here.
		inputRef.current?.focus();
	}, [open]);

	const runActive = (): void => {
		if (active === undefined) return;
		onOpenChange(false);
		active.run();
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-palette" showClose={false}>
				<DialogTitle className="studio-visually-hidden">
					Command palette
				</DialogTitle>
				<Input
					ref={inputRef}
					placeholder="Search actions…"
					value={query}
					// The palette owns arrow/enter so the roving highlight stays in
					// sync with the rendered list; Escape is Base UI's to handle.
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
					aria-label="Search actions"
				/>
				<div className="studio-palette__list" id={listId} role="listbox">
					{visible.length === 0 ? (
						<p className="studio-palette__empty">No actions match “{query}”.</p>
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
											onClick={() => {
												onOpenChange(false);
												action.run();
											}}
										>
											<span>{action.label}</span>
											{action.hotkey === undefined ? null : (
												<Kbd>{formatForDisplay(action.hotkey)}</Kbd>
											)}
										</button>
									) : null,
								)}
							</div>
						))
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
};
