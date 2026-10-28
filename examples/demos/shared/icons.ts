/**
 * The page's icons: Lucide, the set the shadcn preset names, drawn from the
 * package rather than pasted in. The stylesheet sizes them through `.lucide`.
 */
import { createElement, type IconNode } from 'lucide';

export function icon(node: IconNode): SVGElement {
	return createElement(node, { class: 'lucide', 'aria-hidden': 'true' });
}
