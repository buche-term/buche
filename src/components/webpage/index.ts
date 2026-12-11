// `buche:webpage`: a web page, embedded: the page's `webpage` native (src/natives/webpage.ts) is
// handed the node's `url` (http or https). The page reaches nothing of the interface (but for
// buche's key bindings, typed in it). A link clicked in it loads in it; a middle click or a
// Mod+click opens a tab beside it, not shown. The program is told what the page is as it changes:
// `{webpage: "page", url, title, icon}` (`icon`: a tab's icon, the favicon; or null).

export default function webpage(node: any, ctx: any): unknown {
    const url = node?.url;
    return ctx.h("buche-native", { kind: "webpage", data: { url: typeof url === "string" && !ctx.isHandle(url) ? url : null, ended: !!ctx.ended } });
}
