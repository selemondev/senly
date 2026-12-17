import { Button, buttonVariants } from "@senly/ui/react/button";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	Background,
	BaseEdge,
	getBezierPath,
	Handle,
	Position,
	ReactFlow,
	useNodesState,
	useReactFlow,
	useUpdateNodeInternals,
} from "@xyflow/react";
import type { EdgeProps, NodeProps, ReactFlowInstance } from "@xyflow/react";
import {
	Crosshair,
	GripVertical,
	Maximize,
	Minus,
	PanelLeft,
	PanelLeftClose,
	Plus,
	RotateCcw,
} from "lucide-react";
import { memo, useContext, useEffect, useMemo, useState, useRef } from "react";
import type { ReactElement } from "react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { useSchemaSnapshot } from "../../lib/queries";
import { canvasGraph, NODE_WIDTH, tableId } from "./canvas-graph";
import type { TableNode } from "./canvas-graph";
import { useDatabaseClient } from "./client";
import { columnType } from "./column-type";
import { LeftPanelContext } from "./panel";
import { diagramTable } from "./relationships";

import "@xyflow/react/dist/base.css";
import "./canvas.css";

const route = getRouteApi("/database/schema/canvas");

const TableCard = memo(({ id, data }: NodeProps<TableNode>) => {
	const { table, keys, foreign } = data;
	const [expanded, setExpanded] = useState(false);
	const update = useUpdateNodeInternals();
	useEffect(() => {
		update(id);
	}, [expanded, id, update]);
	const visible = new Set(keys);
	for (const column of table.columns) {
		if (visible.size >= 4) break;
		visible.add(column.name);
	}
	const extra = table.columns.length - visible.size;
	const { getNode, setNodes } = useReactFlow<TableNode>();
	const shifted = useRef(new Map<string, number>());
	const toggle = () => {
		const node = getNode(id);
		if (!node) return;
		const delta = extra * 28;
		const previous = shifted.current;
		const moved = new Map<string, number>();
		shifted.current = moved;
		setNodes((nodes) =>
			nodes.map((other) => {
				const { x, y } = other.position;
				if (expanded) {
					if (previous.get(other.id) !== y) return other;
					return { ...other, position: { x, y: y - delta } };
				}
				if (y <= node.position.y || Math.abs(x - node.position.x) >= NODE_WIDTH)
					return other;
				moved.set(other.id, y + delta);
				return { ...other, position: { x, y: y + delta } };
			}),
		);
		setExpanded(!expanded);
	};

	return (
		<div className="canvas-card" style={{ width: NODE_WIDTH }}>
			<header className="canvas-title">
				<GripVertical size={16} aria-hidden="true" />
				<span title={table.schema + "." + table.name} translate="no">
					{table.schema}.{table.name}
				</span>
			</header>
			{table.columns
				.filter((c) => expanded || visible.has(c.name))
				.map((c) => (
					<div className="canvas-column" key={c.name} translate="no">
						{keys.has(c.name) ? (
							<Handle type="target" id={c.name} position={Position.Left} />
						) : null}
						<span title={c.name}>{c.name}</span>
						{c.isPrimaryKey ? <strong title="Primary key">PK</strong> : null}
						{foreign.has(c.name) ? (
							<strong title="Foreign key">FK</strong>
						) : null}
						<span title={columnType(c)}>{columnType(c)}</span>
						{foreign.has(c.name) ? (
							<Handle type="source" id={c.name} position={Position.Right} />
						) : null}
					</div>
				))}
			{extra > 0 ? (
				<footer className="nodrag">
					<Button
						variant="ghost"
						size="sm"
						aria-expanded={expanded}
						onClick={toggle}
					>
						{expanded
							? "Show fewer columns"
							: extra === 1
								? "Show 1 more column"
								: `Show ${extra} more columns`}
					</Button>
				</footer>
			) : null}
		</div>
	);
});

const ForeignKey = ({
	sourceX,
	sourceY,
	targetX,
	targetY,
	style,
	markerEnd,
}: EdgeProps) => {
	const reverse = sourceX - NODE_WIDTH > targetX;
	const sameLane = Math.abs(sourceX - NODE_WIDTH - targetX) < NODE_WIDTH;
	const start = reverse && !sameLane ? sourceX - NODE_WIDTH : sourceX;
	const end = reverse || sameLane ? targetX + NODE_WIDTH : targetX;
	const [path] = getBezierPath({
		sourceX: start,
		sourceY,
		sourcePosition: reverse && !sameLane ? Position.Left : Position.Right,
		targetX: end,
		targetY,
		targetPosition: reverse || sameLane ? Position.Right : Position.Left,
	});
	return (
		<BaseEdge
			path={
				sameLane
					? `M ${start} ${sourceY} C ${start + 64} ${sourceY}, ${end + 64} ${targetY}, ${end} ${targetY}`
					: path
			}
			style={style}
			markerEnd={markerEnd}
		/>
	);
};
const nodeTypes = { table: TableCard };
const edgeTypes = { foreignKey: ForeignKey };

const Canvas = ({
	tables,
	focus,
	reset,
}: {
	tables: TableMeta[];
	focus: TableMeta;
	reset: () => void;
}): ReactElement => {
	const navigate = route.useNavigate();
	const clicked = useRef<string | null>(null);
	const select = (node: TableNode) => {
		if (node.id === focusId) return;
		clicked.current = node.id;
		void navigate({
			search: { schema: node.data.table.schema, focus: node.data.table.name },
			replace: true,
		});
	};
	const [graph] = useState(() => canvasGraph(tables, focus));
	const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
	const [flow, setFlow] = useState<ReactFlowInstance<TableNode> | null>(null);
	const stage = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const element = stage.current;
		if (!element || !flow) return;
		let width = element.clientWidth;
		let height = element.clientHeight;
		const observer = new ResizeObserver(() => {
			const viewport = flow.getViewport();
			const x = viewport.x + (element.clientWidth - width) / 2;
			const y = viewport.y + (element.clientHeight - height) / 2;
			width = element.clientWidth;
			height = element.clientHeight;
			if (x !== viewport.x || y !== viewport.y)
				void flow.setViewport({ ...viewport, x, y });
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [flow]);
	const focusId = tableId(focus);
	const selected = nodes.find((node) => node.selected);
	const active = selected?.id;
	const center = (id: string) =>
		flow?.fitView({ nodes: [{ id }], maxZoom: 0.82, padding: 0.16 });
	useEffect(() => {
		if (!flow) return;
		if (clicked.current === focusId) {
			clicked.current = null;
			return;
		}
		clicked.current = null;
		setNodes((current) =>
			current.map((node) => ({ ...node, selected: node.id === focusId })),
		);
		void flow.fitView({
			nodes: [{ id: focusId }],
			maxZoom: 0.82,
			padding: 0.16,
		});
	}, [flow, focusId, setNodes]);
	const edges = useMemo(
		() =>
			graph.edges.map((edge) => {
				const highlighted = edge.source === active || edge.target === active;
				return {
					...edge,
					type: "foreignKey",
					className: highlighted
						? "canvas-related"
						: active
							? "canvas-other"
							: "canvas-all",
					zIndex: highlighted ? 1 : 0,
					markerEnd: highlighted ? "canvas-arrow" : "canvas-arrow-muted",
				};
			}),
		[active, graph],
	);
	const panel = useContext(LeftPanelContext);
	const table = selected?.data.table ?? focus;
	const toggle = panel.collapsed ? "Show table list" : "Hide table list";
	return (
		<>
			<div className="db-toolbar canvas-toolbar">
				<Button
					variant="ghost"
					size="icon-sm"
					title={toggle}
					aria-label={toggle}
					onClick={panel.toggle}
				>
					{panel.collapsed ? <PanelLeft /> : <PanelLeftClose />}
				</Button>
				<h1 tabIndex={-1}>Schema canvas</h1>
				<Link
					className={buttonVariants({ variant: "outline", size: "sm" })}
					to="/database/schema/map"
					search={{ schema: table.schema, focus: table.name }}
				>
					View diagram
				</Link>
			</div>
			<div
				ref={stage}
				className="canvas-stage"
				role="region"
				aria-label="Database canvas"
			>
				<ReactFlow<TableNode>
					nodes={nodes}
					edges={edges}
					onNodesChange={onNodesChange}
					nodeTypes={nodeTypes}
					edgeTypes={edgeTypes}
					onInit={setFlow}
					onNodeClick={(_, node) => select(node)}
					onNodeDragStart={(_, node) => select(node)}
					nodesConnectable={false}
					edgesReconnectable={false}
					deleteKeyCode={null}
					edgesFocusable={false}
					minZoom={0.025}
					maxZoom={2}
					multiSelectionKeyCode={null}
					elevateNodesOnSelect
					onPaneClick={() =>
						setNodes((current) =>
							current.map((node) => ({ ...node, selected: false })),
						)
					}
				>
					<Background gap={20} size={1} color="var(--senly-color-border)" />
					<svg aria-hidden="true" width="0" height="0">
						<defs>
							{["canvas-arrow", "canvas-arrow-muted"].map((name) => (
								<marker
									key={name}
									id={name}
									markerWidth="7"
									markerHeight="7"
									refX="6"
									refY="3.5"
									orient="auto"
								>
									<path
										d="M0 0 L7 3.5 L0 7 Z"
										fill={
											name === "canvas-arrow"
												? "var(--senly-color-brand-emphasis)"
												: "var(--senly-color-muted-foreground)"
										}
									/>
								</marker>
							))}
						</defs>
					</svg>
				</ReactFlow>
				<div className="canvas-controls">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Zoom out"
						title="Zoom out"
						onClick={() => void flow?.zoomOut()}
					>
						<Minus />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Zoom in"
						title="Zoom in"
						onClick={() => void flow?.zoomIn()}
					>
						<Plus />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Fit all tables"
						title="Fit all tables"
						onClick={() => {
							setNodes((current) =>
								current.map((node) => ({ ...node, selected: false })),
							);
							void flow?.fitView({ padding: 0.1, maxZoom: 1 });
						}}
					>
						<Maximize />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Center table"
						title="Center table"
						onClick={() => {
							const id = tableId(table);
							setNodes((current) =>
								current.map((node) => ({ ...node, selected: node.id === id })),
							);
							void center(id);
						}}
					>
						<Crosshair />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Reset layout"
						title="Reset layout"
						onClick={reset}
					>
						<RotateCcw />
					</Button>
				</div>
			</div>
		</>
	);
};

export const CanvasPage = (): ReactElement => {
	const { schema, focus } = route.useSearch();
	const [revision, setRevision] = useState(0);
	const snapshot = useSchemaSnapshot(useDatabaseClient());
	const tables = snapshot.data?.tables ?? [];
	const table = diagramTable(tables, schema, focus);
	return table === undefined ? (
		<div className="db-blank">
			<h1 tabIndex={-1} className="db-blank__title">
				Schema canvas
			</h1>
			<p role="status">
				{snapshot.isPending
					? "Reading schema…"
					: tables.length === 0
						? "No tables in this database."
						: "Table unavailable. Select another table."}
			</p>
			{tables.length > 0 ? (
				<Link
					className={buttonVariants({ variant: "outline", size: "sm" })}
					to="/database/schema/canvas"
					search={{}}
				>
					Show available tables
				</Link>
			) : null}
		</div>
	) : (
		<Canvas
			key={snapshot.data?.schemaHash + ":" + revision}
			reset={() => setRevision((value) => value + 1)}
			tables={tables}
			focus={table}
		/>
	);
};
