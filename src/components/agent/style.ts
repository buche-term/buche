// `buche:agent`'s style sheet. Dark colors after leclaude's and hargneiss's; light ones to
// match, through light-dark() as buche's theme does (src/host/theme.ts). Tokens are on `.ag`,
// each block's root (each block is a boundary: a shadow root of its own).

export const STYLE = `
.ag {
    --ag-teal: light-dark(#0f7b6c, #4ec9b0);
    --ag-path: light-dark(#a0522d, #ce9178);
    --ag-key: light-dark(#0b5cad, #9cdcfe);
    --ag-think: light-dark(#5561a0, #6272a4);
    --ag-think-fg: light-dark(#5a6b8a, #7a8faa);
    --ag-think-bg: light-dark(#f0f1fa, #15152a);
    --ag-card: light-dark(#f7f8fa, #1a1a1a);
    --ag-card-border: light-dark(#e1e4e8, #2e2e2e);
    --ag-code-bg: light-dark(#f3f4f6, #1e1e1e);
    --ag-inline-code: light-dark(#eef0f3, #2d2d2d);
    --ag-ins: light-dark(#1a7f37, #8be28b);
    --ag-ins-bg: light-dark(#e6ffec, #12241a);
    --ag-del: light-dark(#cf222e, #e08a8a);
    --ag-del-bg: light-dark(#ffebe9, #2a1515);
    --ag-working: light-dark(#e07a1f, #ff8c2e);
    --ag-working-hi: light-dark(#f0a050, #ffab52);
    --ag-stop: light-dark(#c62828, #d13030);
    --ag-quota: light-dark(#a16207, #b3860f);
    color: var(--bu-fg);
    font-family: var(--bu-font-sans);
    font-size: calc(var(--bu-size) + 1px);
    line-height: 1.5;
    text-align: left;
}
.ag * { box-sizing: border-box; }

/* ── a transcript ── */
.transcript { position: relative; display: flex; flex-direction: column; gap: 0.35em; }
.transcript.live { min-height: 26px; padding-bottom: 26px; }
.stats { position: absolute; top: 0; right: 0; font-size: 0.72em; color: var(--bu-muted); opacity: 0.7; white-space: nowrap; pointer-events: none; z-index: 1; }
.bar { position: absolute; left: 50%; bottom: 0; transform: translateX(-50%); width: 50%; height: 3px; border-radius: 3px; pointer-events: none; z-index: 2;
       background: linear-gradient(to right, transparent, var(--ag-working) 25%, var(--ag-working-hi) 50%, var(--ag-working) 75%, transparent); }
.working > .bar { animation: pulse 1.3s ease-in-out infinite; }
@keyframes pulse { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
.stopped > .bar { background: linear-gradient(to right, transparent, #6e0f0f 25%, #8a1414 50%, #6e0f0f 75%, transparent); animation: flash 0.7s ease-out 1 forwards; }
.errored > .bar { background: linear-gradient(to right, transparent, #7a5a12 25%, #b3860f 50%, #7a5a12 75%, transparent); animation: flash 0.7s ease-out 1 forwards; }
@keyframes flash { 0% { filter: brightness(1); } 40% { filter: brightness(2.6); } 100% { filter: brightness(1); } }
.stop { position: absolute; right: 7px; bottom: 5px; width: 16px; height: 16px; padding: 0; border: none; cursor: pointer; z-index: 3;
        background: var(--ag-stop); clip-path: polygon(30% 0%, 70% 0%, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0% 70%, 0% 30%);
        transition: filter 0.15s, transform 0.1s; }
.stop:hover { filter: brightness(1.2); }
.stop:active { transform: scale(0.9); }

/* ── markdown ── */
.md { overflow-wrap: break-word; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md p { margin: 0.4em 0; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin: 0.6em 0 0.3em; color: var(--bu-fg-strong); line-height: 1.3; }
.md h1 { font-size: 1.35em; } .md h2 { font-size: 1.2em; } .md h3 { font-size: 1.08em; } .md h4, .md h5, .md h6 { font-size: 1em; }
.md ul, .md ol { margin: 0.4em 0; padding-left: 1.5em; }
.md li > p { margin: 0.15em 0; }
.md li.task { list-style: none; }
.md .check { display: inline-block; width: 0.85em; height: 0.85em; margin: 0 0.45em 0 -1.25em; vertical-align: -0.08em; border: 1.5px solid var(--bu-muted); border-radius: 3px; }
.md .check.done { background: var(--ag-teal); border-color: var(--ag-teal); }
.md blockquote { margin: 0.4em 0; padding: 0 0.9em; border-left: 3px solid var(--bu-border-strong); color: var(--bu-muted); }
.md hr { border: none; border-top: 1px solid var(--bu-border-strong); margin: 0.7em 0; }
.md code { font-family: var(--bu-font-mono); background: var(--ag-inline-code); padding: 0.1em 0.35em; border-radius: 3px; font-size: 0.88em; }
.md a.link { color: var(--bu-accent); text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 40%, transparent); cursor: pointer; }
.md a.link:hover { text-decoration-color: currentColor; }
.md .raw { font-family: var(--bu-font-mono); font-size: 0.85em; color: var(--bu-muted); white-space: pre-wrap; }
.md .table-wrap { max-width: 100%; overflow-x: auto; margin: 0.5em 0; }
.md table { border-collapse: collapse; font-size: 0.92em; }
.md th, .md td { border: 1px solid var(--bu-border-strong); padding: 0.25em 0.7em; vertical-align: top; text-align: left; }
.md th { background: var(--bu-bg-alt); color: var(--bu-fg-strong); font-weight: 600; }
.md tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--bu-bg-alt) 60%, transparent); }
.md .code-block { margin: 0.5em 0; }

/* ── code ── */
.code-block { position: relative; background: var(--ag-code-bg); border-radius: 4px; }
.code-head { display: flex; align-items: center; gap: 1em; padding: 0.2em 0.5em 0.2em 0.8em; border-bottom: 1px solid var(--ag-card-border);
             font-family: var(--bu-font-mono); font-size: 0.75em; color: var(--bu-muted); }
.code-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.copy { font: 0.75em var(--bu-font-sans); color: var(--bu-muted); background: none; border: 1px solid transparent; border-radius: 3px; padding: 0.05em 0.5em; cursor: pointer; }
.code-block > .copy { position: absolute; top: 0.35em; right: 0.35em; opacity: 0; transition: opacity 0.15s; background: var(--ag-code-bg); z-index: 1; }
.code-block:hover > .copy, .copy.done { opacity: 1; }
.copy:hover { color: var(--bu-fg); border-color: var(--bu-border-strong); }
.copy.done { color: var(--ag-teal); }
pre.code { margin: 0; padding: 0.55em 0.8em; overflow: auto; max-height: 30em; font-family: var(--bu-font-mono); font-size: 0.85em; line-height: 1.45; color: var(--bu-fg); tab-size: 4; }
pre.code.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
pre.numbered .l { display: block; padding-left: calc(var(--ln-width) + 0.9em); text-indent: calc(-1 * (var(--ln-width) + 0.9em)); }
pre.numbered .ln { display: inline-block; width: var(--ln-width); margin-right: 0.9em; text-align: right; text-indent: 0; color: var(--bu-faint); user-select: none; }
.tk-c { color: light-dark(#6a737d, #959077); font-style: italic; }
.tk-k { color: light-dark(#0b6bcb, #66d9ef); }
.tk-s { color: light-dark(#8a6500, #e6db74); }
.tk-s2 { color: light-dark(#b35900, #fd971f); }
.tk-n { color: light-dark(#6f42c1, #ae81ff); }
.tk-o { color: light-dark(#d73a49, #ff4689); }
.tk-f { color: light-dark(#22863a, #a6e22e); }
.tk-d { color: light-dark(#005cc5, #9cdcfe); }
.tk-t { color: light-dark(#1b7c83, #4ec9b0); }
.tk-p { color: light-dark(#24292f, #d4d4d4); }
.tk-m { color: light-dark(#6a737d, #75715e); }
.tk-err { color: var(--bu-err); }
.tk-ins { color: var(--ag-ins); }
.tk-del { color: var(--ag-del); }
.tk-hunk { color: var(--ag-think); }

/* ── thinking ── */
.thinking { border-left: 3px solid var(--ag-think); background: var(--ag-think-bg); border-radius: 0 4px 4px 0; }
.thinking > summary { display: flex; align-items: baseline; gap: 0.5em; padding: 0.3em 0.8em; cursor: pointer; color: var(--ag-think); font-size: 0.85em; user-select: none; white-space: nowrap; list-style: none; }
.thinking > summary::-webkit-details-marker { display: none; }
.thinking .label { flex: none; }
.thinking.live .label { animation: pulse 1.6s ease-in-out infinite; }
/* (The END of the latest thought: the ellipsis on the left; <bdi> keeps the text reading left to right.) */
.last-thought { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; direction: rtl; text-align: left; color: var(--ag-think-fg); font-style: italic; }
.last-thought bdi { unicode-bidi: isolate; }
.thinking[open] .last-thought { display: none; }
.thinking .thoughts { max-height: 16em; overflow-y: auto; padding: 0 0.8em 0.6em; }
.thinking pre { margin: 0; padding: 0.3em 0; font-family: var(--bu-font-sans); font-size: 0.85em; color: var(--ag-think-fg); white-space: pre-wrap; overflow-wrap: break-word; }
.thinking hr { border: none; border-top: 1px dashed var(--ag-think); margin: 0.2em 0; opacity: 0.5; }

/* ── carets (details) ── */
.caret { flex: none; display: inline-block; width: 0.8em; color: var(--bu-muted); font-size: 0.8em; transition: transform 0.15s; }
.caret::before { content: "▸"; }
details[open] > summary > .caret, details[open] > summary .caret:first-child { transform: rotate(90deg); }

/* ── tools ── */
.tool { background: var(--ag-card); border: 1px solid var(--ag-card-border); border-radius: 5px; font-family: var(--bu-font-mono); font-size: 0.85em; }
.tool > .head { display: flex; align-items: center; gap: 0.45em; padding: 0.3em 0.7em; min-width: 0; list-style: none; }
.tool > summary.head { cursor: pointer; user-select: none; }
.tool > summary.head::-webkit-details-marker { display: none; }
.tool .name { flex: none; color: var(--ag-teal); font-weight: bold; }
.tool .icon { flex: none; }
.tool .title { flex: 0 1 auto; min-width: 0; color: var(--ag-path); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tool .meta { flex: none; margin-left: auto; color: var(--bu-muted); font-size: 0.9em; }
.tool .body { display: flex; flex-direction: column; gap: 0.4em; padding: 0 0.7em 0.5em; max-height: 24em; overflow-y: auto; }
.tool .code-block pre.code { font-size: 1em; max-height: none; }
.tool.asking { border-color: var(--bu-warn); }
.st { flex: none; display: inline-block; width: 1em; text-align: center; font-weight: bold; }
.st-ok { color: var(--bu-ok); }
.st-error { color: var(--bu-err); }
.st-denied { color: var(--bu-muted); }
.st-pending { color: var(--bu-warn); }
.st-running::before { content: ""; display: inline-block; width: 0.75em; height: 0.75em; vertical-align: -0.05em; box-sizing: border-box;
                      border: 2px solid var(--ag-teal); border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; }
.st-running.st-stalled::before { animation: none; border-color: var(--bu-faint); }
@keyframes spin { to { transform: rotate(360deg); } }
.args { border-collapse: collapse; align-self: flex-start; }
.ak { color: var(--ag-key); padding: 0.05em 1em 0.05em 0; vertical-align: top; white-space: nowrap; }
.av { color: var(--ag-path); white-space: pre-wrap; overflow-wrap: anywhere; }
.av.json { color: var(--bu-fg); }
.out { color: var(--ag-key); white-space: pre-wrap; overflow-wrap: anywhere; padding: 0.1em 0; }
.out.err, .out-long.err pre { color: var(--bu-err); }
.out.empty { color: var(--bu-muted); font-style: italic; }
.out-long > summary { cursor: pointer; color: var(--bu-muted); user-select: none; list-style: none; display: flex; align-items: center; gap: 0.3em; }
.out-long > summary::-webkit-details-marker { display: none; }
.out-long > summary:hover { color: var(--bu-fg); }
.out-long.err > summary { color: var(--bu-err); }
.out-long pre { margin: 0.3em 0 0; padding: 0.5em 0.7em; background: var(--ag-code-bg); border-radius: 4px; max-height: 18em; overflow: auto;
                white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--bu-font-mono); font-size: 1em; }
.out-text { color: var(--bu-fg); }
.diff { margin: 0; padding: 0.4em 0; background: var(--ag-code-bg); border-radius: 4px; font-family: var(--bu-font-mono); font-size: 1em; line-height: 1.4; overflow-x: auto; }
.diff > span { display: block; padding: 0 0.7em; white-space: pre-wrap; overflow-wrap: anywhere; }
.diff .sign { display: inline-block; width: 1.4em; user-select: none; opacity: 0.7; }
.diff .ins { color: var(--ag-ins); background: var(--ag-ins-bg); }
.diff .del { color: var(--ag-del); background: var(--ag-del-bg); }
.diff .ctx { color: var(--bu-muted); }
.diff .gap { color: var(--bu-faint); font-style: italic; }
.ask { display: flex; gap: 0.5em; }
.ask button { font: bold 0.95em var(--bu-font-sans); padding: 0.25em 0.9em; border: none; border-radius: 4px; cursor: pointer; }
.ask .allow { background: light-dark(#d7f0dc, #2d6a2d); color: light-dark(#14532d, #aaffaa); }
.ask .deny { background: light-dark(#fbdada, #6a2d2d); color: light-dark(#7f1d1d, #ffaaaa); }
.ask button:hover { filter: brightness(1.15); }

/* ── a user's message, notices ── */
.user { padding: 0.35em 0.8em; border-left: 3px solid var(--bu-accent); background: var(--bu-sel-faint); border-radius: 0 4px 4px 0; white-space: pre-wrap; overflow-wrap: break-word; color: var(--bu-fg-strong); }
.notice { display: flex; flex-direction: column; gap: 0.15em; padding: 0.45em 0.8em; border-left: 3px solid var(--bu-err); border-radius: 0 4px 4px 0;
          background: color-mix(in srgb, var(--bu-err) 10%, transparent); font-size: 0.85em; }
.notice .head { font-weight: bold; color: var(--bu-err); }
.notice .detail { white-space: pre-wrap; color: var(--bu-fg); opacity: 0.85; }
.notice.warn { border-left-color: var(--ag-quota); background: color-mix(in srgb, var(--ag-quota) 12%, transparent); }
.notice.warn .head { color: var(--ag-quota); }
.notice.info { border: none; background: none; padding: 0; }
.notice.info .head { color: var(--bu-warn); font-style: italic; font-weight: bold; opacity: 0.85; }
`;
