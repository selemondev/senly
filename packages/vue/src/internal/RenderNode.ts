import type { FunctionalComponent, VNodeChild } from "vue";

export interface RenderNodeProps {
	node?: VNodeChild;
}

/** Renders a `VNodeChild` prop (the Vue counterpart of a React `ReactNode` prop) in place. */
const RenderNode: FunctionalComponent<RenderNodeProps> = (props) =>
	props.node === false || props.node === true ? null : props.node;

RenderNode.props = ["node"];

export default RenderNode;
