// `buche:carreau`: a tiling workspace (panes, tabs, groups, splitters, floating windows, drag
// and drop, navigation mode), as a confined component: carreau's model, workspace and drop
// logic (core/, dnd.ts), drawn as a tree (view.ts), with what needs the page done by
// buche's gestures. Bundled into one source (scripts/build.mjs), evaluated in the
// compartment of each scope that uses it.
//
// Node: {layout?, cells: {id: node}, tabs?: {id: TabInfo}, height?, cellLimit?, keys?}. The
// layout is state; each tab shows the cell under its id, drawn on its own under a size limit
// (`cellLimit`, default 20,000 nodes; the tab's menu lifts it). What a tab shows (`TabInfo`:
// label, long, icon, accent, status, with buche's structured text) is the cell's own `$tab`,
// or `tabs[id]` (a cell from another scope is a handle: unreadable). The navigation state,
// the cells being closed and the lifted limits are overlay. Closing a tab hides it at once
// and tells its producer (`{carreau: "close", cells}`), which removes the cell.

import { STYLE } from "./style.ts";
import { CarreauView, defineActions } from "./view.ts";

export default {
    style: STYLE,
    render(node: unknown, ctx: any): unknown {
        defineActions();
        let view: CarreauView | undefined = ctx.state?.view;
        if (!view) {
            view = new CarreauView();
            ctx.setState({ view, v: 0 });
        }
        return view.render(node, ctx);
    },
};
