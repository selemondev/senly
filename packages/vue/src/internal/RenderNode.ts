import type { FunctionalComponent, VNodeChild } from "vue";

export interface RenderNodeProps {
	node?: VNodeChild;
}

const RenderNode: FunctionalComponent<RenderNodeProps> = (props) =>
	props.node === false || props.node === true ? null : props.node;

RenderNode.props = ["node"];

export default RenderNode;
