// `buche:webpage`: a web page, embedded: the page's `webpage` native (src/natives/webpage.ts) is
// handed the node's `url` (http or https). The page reaches nothing of the interface (but for
// buche's key bindings, typed in it). A link clicked in it loads in it; a middle click or a
// Mod+click opens a tab beside it, not shown. The program is told what the page is as it changes:
// `{webpage: "page", url, title, icon}` (`icon`: a tab's icon, the favicon; or null).
//
// `wire: true`: the page reaches the network through the program alone (in Electron): it's told
// each request, `{webpage: "fetch", id, url, method, headers, body?}`, answers it in `responses`
// (`{<id>: {status, headers, body?}}`, `headers` as [name, value] pairs, `body` in base64; or
// `{<id>: {error}}`), and is told `{webpage: "got", ids}` once they're handed over, to drop them.
// A link to a new window is told, `{webpage: "open", url, disposition}`, not opened.

export default function webpage(node: any, ctx: any): unknown {
    const url = node?.url;
    const plain = (v: unknown) => v && typeof v === "object" && !ctx.isHandle(v);
    const data: Record<string, unknown> = { url: typeof url === "string" && !ctx.isHandle(url) ? url : null, ended: !!ctx.ended };
    if (node?.wire === true) {
        data.wire = true;
        data.responses = plain(node.responses) ? node.responses : {};
    }
    return ctx.h("buche-native", { kind: "webpage", data });
}
