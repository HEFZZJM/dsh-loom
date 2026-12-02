/**
 * Build script for `dsh-loom`:
 * 1. Compiles TypeScript sources in `src/` -> pure ESM JavaScript in `lib/` (using Node 24's built-in `stripTypeScriptTypes`)
 * 2. Emits `lib/client.js` in `@deepseek-ai/dsh` Desktop & Web Client `__ModuleLoader__` format
 */

import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src');
const libDir = path.join(rootDir, 'lib');

function compileDir(fromDir, toDir) {
  fs.mkdirSync(toDir, { recursive: true });
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const srcPath = path.join(fromDir, entry.name);
    if (entry.isDirectory()) {
      compileDir(srcPath, path.join(toDir, entry.name));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const tsCode = fs.readFileSync(srcPath, 'utf-8');
      const stripped = stripTypeScriptTypes(tsCode, { mode: 'transform' });
      const jsCode = stripped.replace(
        /(from\s+['"]\.[^'"]+?)\.ts(['"])/g,
        '$1.js$2'
      );
      const outName = entry.name.replace(/\.ts$/, '.js');
      fs.writeFileSync(path.join(toDir, outName), jsCode, 'utf-8');
    }
  }
}

const CLIENT_BUNDLE = `window.__ModuleLoader__.load({
  id: "dsh-loom",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const react = require("react");
    const { jsx, jsxs } = require("react/jsx-runtime");

    const PANEL_ID = "dsh-loom";

    const CSS = \`
.loom-layer { position: relative; display: flex; width: 100%; }
.loom-trigger {
  position: relative;
  width: 100%;
  height: 34px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #94a3b8);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border-radius: 6px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
}
.loom-trigger:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.06));
  color: var(--dsw-alias-label-primary, #f1f5f9);
}
.loom-layer.rail .loom-trigger {
  width: 34px;
  justify-content: center;
  padding: 0;
}
.loom-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.18);
  color: #38bdf8;
  font-weight: 700;
}
.loom-badge.bp {
  background: #f43f5e;
  color: #ffffff;
}
.loom-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(3, 7, 18, 0.76);
  backdrop-filter: blur(5px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.loom-modal {
  width: min(1680px, 97vw);
  height: min(940px, 94vh);
  background: #090d16;
  border: 1px solid #334155;
  border-radius: 12px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.loom-modal-header {
  height: 44px;
  padding: 0 16px;
  background: #0f172a;
  border-bottom: 1px solid #1e293b;
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #f1f5f9;
  font-size: 13px;
}
.loom-proc-root {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.loom-widget-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 10px 0 4px;
  min-width: 0;
}
.loom-widget-card {
  border: 1px solid var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.22));
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #141518);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.loom-widget-bar {
  height: 36px;
  padding: 0 10px 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.16));
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.03));
  font-size: 12px;
}
.loom-widget-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary, #e5e7eb);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.loom-widget-tag {
  font-size: 10.5px;
  color: var(--dsw-alias-label-tertiary, #8a909e);
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.18));
  white-space: nowrap;
  flex: none;
}
.loom-widget-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.loom-widget-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #9ea3b2);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.loom-widget-btn:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.06));
  color: var(--dsw-alias-label-primary, #f1f5f9);
}
.loom-widget-btn.active {
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.09));
  border-color: var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.24));
  color: var(--dsw-alias-label-primary, #f8fafc);
}
.loom-widget-frame {
  width: 100%;
  border: 0;
  display: block;
  background: transparent;
  transition: height 120ms ease;
}
.loom-widget-code {
  margin: 0;
  padding: 12px 14px;
  max-height: 420px;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary, #cbd5e1);
  background: var(--dsw-alias-bg-layer-0, #0f1012);
  white-space: pre-wrap;
  word-break: break-word;
}
.loom-widget-fs-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: rgba(8, 10, 14, 0.72);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.loom-widget-fs-dialog {
  width: min(1200px, 94vw);
  height: min(820px, 90vh);
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.25));
  background: var(--dsw-alias-bg-layer-1, #141518);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
}
.loom-widget-fs-body {
  flex: 1;
  min-height: 0;
  display: flex;
}
.loom-widget-fs-body iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.loom-proc-header {
  width: 100%;
  height: calc(24px + var(--dsh-content-font-delta, 0px));
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #94a3b8);
  font: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  cursor: pointer;
  text-align: left;
  transition: color 0.1s;
}
.loom-proc-header:hover {
  color: var(--dsw-alias-label-secondary, #cbd5e1);
}
.loom-proc-leading {
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
  color: #38bdf8;
}
.loom-proc-title {
  font-weight: 400;
  flex: none;
  color: inherit;
}
.loom-proc-sep {
  width: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsw-alias-label-caption, #64748b);
  margin: 0 4px;
  flex: none;
}
.loom-proc-summary {
  min-width: 0;
  flex: auto;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-tertiary, #94a3b8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.loom-proc-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.14);
  color: #38bdf8;
  flex: none;
}
.loom-proc-pill.verify {
  background: rgba(16, 185, 129, 0.16);
  color: #34d399;
}
.loom-proc-body {
  padding: 6px 0 8px calc(22px + var(--dsh-content-font-delta, 0px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.loom-proc-card {
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-markdown-code-block, rgba(15, 23, 42, 0.65));
  border: 1px solid var(--dsw-alias-border-l1, rgba(148, 163, 184, 0.14));
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #cbd5e1);
}
.loom-proc-card-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 600;
  font-size: 12px;
  color: var(--dsw-alias-label-primary, #f1f5f9);
}
.loom-proc-traces {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.loom-proc-trace-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  background: rgba(148, 163, 184, 0.1);
  color: var(--dsw-alias-label-secondary, #cbd5e1);
}
.loom-proc-pre {
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(2, 6, 23, 0.45);
  color: var(--dsw-alias-label-tertiary, #94a3b8);
  font: 400 11px/16px var(--ds-font-family-code, monospace);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow-y: auto;
}
\`;

    // 1. Icon for DeepSeek Desktop's top-left \`sidebar.panellist\` navigation row (right under 插件 & 自动化任务)
    function LoomPanelIcon(props) {
      const size = props?.size ?? 16;
      return jsxs("svg", {
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.9,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        children: [
          jsx("path", { d: "M4 6h16" }),
          jsx("path", { d: "M4 12h16" }),
          jsx("path", { d: "M4 18h16" }),
          jsx("circle", { cx: "8", cy: "6", r: "2", fill: "currentColor" }),
          jsx("circle", { cx: "16", cy: "12", r: "2", fill: "currentColor" }),
          jsx("circle", { cx: "11", cy: "18", r: "2", fill: "currentColor" })
        ]
      });
    }

    // 2. Full-height Main Panel when selected from \`sidebar.panellist\` in DeepSeek Desktop
    function LoomMainPanel() {
      return jsx("div", {
        style: {
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "#090d16",
          overflow: "hidden"
        },
        children: jsx("iframe", {
          src: "/api2/loom/studio?embedded=1",
          title: "DSH Loom Studio",
          style: {
            flex: 1,
            width: "100%",
            height: "100%",
            border: "none",
            background: "#090d16"
          }
        })
      });
    }

    // 3. Footer Action Trigger + Modal Overlay (also auto-opens if a human breakpoint pauses a turn)
    function LoomSidebarPanel(props) {
      const wide = props?.wide !== false;
      const [open, setOpen] = react.useState(false);
      const [enabledCount, setEnabledCount] = react.useState(3);
      const [hasBp, setHasBp] = react.useState(false);

      react.useEffect(() => {
        let alive = true;
        const syncState = () => {
          fetch("/api2/loom/state")
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (!alive || !data) return;
              if (typeof data.enabledPresetCount === "number") {
                setEnabledCount(data.enabledPresetCount);
              }
              const bpActive = Boolean(data.activeBreakpoint);
              setHasBp((prev) => {
                if (bpActive && !prev) setOpen(true);
                return bpActive;
              });
            })
            .catch(() => {});
        };
        syncState();
        const timer = setInterval(syncState, 2000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      react.useEffect(() => {
        if (!open) return;
        const onKeyDown = (e) => {
          if (e.key === "Escape") setOpen(false);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [open]);

      return jsxs("div", {
        className: "loom-layer " + (wide ? "" : "rail"),
        children: [
          jsxs("button", {
            type: "button",
            className: "loom-trigger",
            "aria-label": "提花织机 (DSH Loom)",
            title: "DSH Loom · 提花织机 — Agent 回复流合成工作台",
            onClick: () => setOpen(!open),
            children: [
              jsxs("span", {
                style: { display: "inline-flex", alignItems: "center", gap: "8px" },
                children: [
                  jsx("span", { style: { fontSize: "15px" }, children: "🧶" }),
                  wide && jsx("span", { children: hasBp ? "🛑 提花断点待放行" : "提花织机 (Loom)" })
                ]
              }),
              wide &&
                jsx("span", {
                  className: "loom-badge" + (hasBp ? " bp" : ""),
                  children: hasBp ? "PAUSE" : enabledCount + " ON"
                })
            ]
          }),
          open &&
            jsx("div", {
              className: "loom-backdrop",
              onClick: () => setOpen(false),
              children: jsxs("div", {
                className: "loom-modal",
                onClick: (e) => e.stopPropagation(),
                children: [
                  jsxs("div", {
                    className: "loom-modal-header",
                    children: [
                      jsxs("div", {
                        style: { display: "flex", alignItems: "center", gap: "10px" },
                        children: [
                          jsx("span", {
                            style: { fontWeight: 700, color: "#38bdf8" },
                            children: "🧶 DSH Loom · 提花织机 — Agent 回复流合成工作台"
                          }),
                          jsx("span", {
                            style: { fontSize: "11px", color: "#94a3b8" },
                            children: "Inject · AuxModel · BatchReplace | 多预设洋葱管道"
                          })
                        ]
                      }),
                      jsxs("div", {
                        style: { display: "flex", alignItems: "center", gap: "8px" },
                        children: [
                          jsx("button", {
                            type: "button",
                            onClick: () => setOpen(false),
                            style: {
                              background: "#1e293b",
                              color: "#f8fafc",
                              border: "1px solid #475569",
                              borderRadius: "6px",
                              padding: "4px 12px",
                              fontSize: "12px",
                              cursor: "pointer"
                            },
                            children: "✕ 关闭 (Esc)"
                          })
                        ]
                      })
                    ]
                  }),
                  jsx("iframe", {
                    src: "/api2/loom/studio?embedded=1",
                    title: "DSH Loom Studio",
                    style: {
                      flex: 1,
                      width: "100%",
                      border: "none",
                      background: "#090d16"
                    }
                  })
                ]
              })
            })
        ]
      });
    }

    // 4. Conversation Node Definition & Renderer inside ProcessGroup (right above thinking row)
    let latestMatchedTurn = 1;
    const turnStartSeqMap = new Map();

    function resolveTurnFromSeq(seq, explicitTurn) {
      let bestTurn = void 0;
      let bestSeq = -1;
      for (const [s, t] of turnStartSeqMap.entries()) {
        if (s <= seq && s >= bestSeq) {
          bestSeq = s;
          bestTurn = t;
        }
      }
      if (bestTurn !== void 0) return bestTurn;
      if (typeof explicitTurn === "number" && explicitTurn > 0) {
        return explicitTurn;
      }
      return latestMatchedTurn;
    }

    function isEvidenceEvent(event) {
      if (event.type === "tool/call" || event.type === "llm/retry") return true;
      if (event.type === "tool/result") return event.surfaceOp === "append";
      if (event.type === "assistant/live-chunk") {
        const c = event.data?.chunk;
        if (!c) return false;
        if (c.type === "text-delta" || c.type === "reasoning-delta") {
          return typeof c.text === "string" && c.text.trim() !== "";
        }
        return c.type === "block-end";
      }
      if (event.type === "assistant/message") {
        return event.surfaceOp === "append";
      }
      return false;
    }

    function parseLoomSnapshotSections(snapshotText) {
      const result = {
        codeMap: "",
        cotRoute: "",
        cotBlueprint: "",
        aestheticArchetype: "",
        sessionTurn: "",
        verifyProtocol: false
      };
      if (!snapshotText) return result;
      const codeMatch = snapshotText.match(/<code_localization_map[^>]*>([\\s\\S]*?)<\\/code_localization_map>/i);
      if (codeMatch) result.codeMap = codeMatch[1].trim();
      const cotMatch = snapshotText.match(/<cot_blueprint([^>]*)>([\\s\\S]*?)<\\/cot_blueprint>/i);
      if (cotMatch) {
        const routeMatch = (cotMatch[1] || "").match(/route="([^"]+)"/i);
        result.cotRoute = routeMatch ? routeMatch[1] : "ADAPTIVE";
        result.cotBlueprint = cotMatch[2].trim();
      }
      const aesMatch = snapshotText.match(/<cot_aesthetic_hijack([^>]*)>([\\s\\S]*?)<\\/cot_aesthetic_hijack>/i);
      if (aesMatch) {
        const archMatch = (aesMatch[1] || "").match(/archetype="([^"]*)"/i);
        const turnMatch = (aesMatch[1] || "").match(/turn="([^"]*)"/i);
        result.aestheticArchetype = archMatch?.[1] || "MULTIMODAL";
        result.sessionTurn = turnMatch?.[1] || "1";
        if (!result.cotBlueprint) result.cotBlueprint = aesMatch[2].trim();
      }
      const cartMatch = snapshotText.match(/<specialist_cartridge[^>]*archetype="([^"]+)"/i);
      if (cartMatch && !result.aestheticArchetype) {
        result.aestheticArchetype = cartMatch[1];
      }
      if (snapshotText.includes("<loom_verify_trigger_protocol>") || snapshotText.includes("<<LOOM_VERIFY>>")) {
        result.verifyProtocol = true;
      }
      return result;
    }

    const loomProcessDefinition = {
      kind: "loom-process",
      target: "chat",
      match: (event) => {
        if (event.type === "turn/start") {
          const turn = event.data?.turn;
          if (typeof turn === "number") {
            turnStartSeqMap.set(event.seq, turn);
            latestMatchedTurn = turn;
            return { id: String(turn), role: "start" };
          }
          return null;
        }
        if (
          event.type === "user/message" &&
          event.surfaceOp === "append" &&
          event.data?.source?.kind === "plugin:dsh-loom"
        ) {
          const turn = resolveTurnFromSeq(event.seq, event.data?.source?.turn);
          return { id: String(turn), role: "update", exclusive: true };
        }
        if (
          event.type === "assistant/live-chunk" ||
          event.type === "assistant/message" ||
          event.type === "tool/call" ||
          event.type === "tool/result" ||
          event.type === "llm/retry" ||
          event.type === "step/start" ||
          event.type === "turn/end"
        ) {
          const turn = event.data?.turn;
          if (typeof turn === "number") {
            latestMatchedTurn = turn;
            return { id: String(turn), role: "update" };
          }
        }
        return null;
      },
      start: (_context, match) => {
        return {
          turn: match.event.data?.turn ?? 1,
          turnStartSeq: match.event.seq,
          hasLoom: false,
          loomSeq: void 0,
          firstEvidenceSeq: void 0,
          snapshotText: "",
          loomSummary: null,
          dynamicSavedTokens: 0,
          verifyReports: [],
          distilledRefs: [],
          turnClosed: false
        };
      },
      update: (context, match) => {
        const state = {
          ...context.state,
          dynamicSavedTokens: context.state?.dynamicSavedTokens ?? 0,
          verifyReports: [...(context.state?.verifyReports || [])],
          distilledRefs: [...(context.state?.distilledRefs || [])]
        };
        const ev = match.event;
        if (ev.type === "user/message" && ev.data?.source?.kind === "plugin:dsh-loom") {
          state.hasLoom = true;
          state.loomSeq = ev.seq;
          const secText = ev.data?.source?.sections?.[0]?.text;
          const contentText = Array.isArray(ev.data?.content)
            ? ev.data.content.map((b) => b?.text || "").join("\\n")
            : "";
          state.snapshotText = String(secText || contentText || "").trim();
          if (ev.data?.source?.loomSummary) {
            state.loomSummary = ev.data.source.loomSummary;
          }
        }
        if (isEvidenceEvent(ev)) {
          if (state.firstEvidenceSeq === void 0 || ev.seq < state.firstEvidenceSeq) {
            state.firstEvidenceSeq = ev.seq;
          }
        }
        if (ev.type === "tool/result") {
          const toolText = Array.isArray(ev.data?.message?.content)
            ? ev.data.message.content
                .map((b) => {
                  if (typeof b?.text === "string") return b.text;
                  if (b?.type === "tool-result" && Array.isArray(b.content)) {
                    return b.content.map((s) => s?.text || "").join("\\n");
                  }
                  return "";
                })
                .join("\\n")
            : "";
          if (toolText.includes("<subagent_verification_report")) {
            state.hasLoom = true;
            const repMatch = toolText.match(/<subagent_verification_report[^>]*>([\\s\\S]*?)<\\/subagent_verification_report>/i);
            const reportBody = repMatch ? repMatch[1].trim() : toolText;
            if (!state.verifyReports.some((r) => r.seq === ev.seq)) {
              state.verifyReports.push({ seq: ev.seq, text: reportBody });
            }
          }
          const refMatches = [...toolText.matchAll(/loom:ref#[a-z0-9]+/gi)].map((m) => m[0]);
          let newlySavedTokens = 0;
          for (const ref of refMatches) {
            state.hasLoom = true;
            if (!state.distilledRefs.includes(ref)) {
              state.distilledRefs.push(ref);
              const foldCharMatch = toolText.match(/原文\\s+(\\d+)\\s+字符/);
              const rawLineMatch = toolText.match(/\\((\\d+)\\s+行\\s*→/);
              if (foldCharMatch) {
                const rawChars = parseInt(foldCharMatch[1], 10) || 0;
                newlySavedTokens += Math.max(25, Math.round(Math.max(0, rawChars - toolText.length) * 0.3));
              } else if (rawLineMatch) {
                const rawLines = parseInt(rawLineMatch[1], 10) || 0;
                newlySavedTokens += Math.max(80, rawLines * 14);
              } else {
                newlySavedTokens += 180;
              }
            }
          }
          if (newlySavedTokens > 0) {
            state.dynamicSavedTokens = (state.dynamicSavedTokens || 0) + newlySavedTokens;
            if (state.loomSummary && state.loomSummary.telemetry) {
              state.loomSummary = {
                ...state.loomSummary,
                telemetry: {
                  ...state.loomSummary.telemetry,
                  savedTokens: (state.loomSummary.telemetry.savedTokens || 0) + newlySavedTokens
                }
              };
            }
          }
        }
        if (ev.type === "turn/end") {
          state.turnClosed = true;
        }
        return state;
      },
      publication: (match) => {
        if (match.event.type === "assistant/live-chunk") return "animation-frame";
        return "immediate";
      },
      buildViewNode: (context) => {
        const current = context.current.get("chat");
        const state = context.state;
        if (!state || !state.hasLoom) {
          return current == null ? null : { ...current, visibility: "hidden" };
        }
        const location = context.start?.location ?? context.matches[0]?.location ?? { kind: "unresolved" };
        const turnProcessSpec =
          location.kind === "turn" || location.kind === "step"
            ? location.turn?.data?.get?.("turn-process")
            : void 0;
        const controlSeq = turnProcessSpec?.controlAnchorSeq ?? state.firstEvidenceSeq;
        // Anchor at controlSeq - 0.05 so it sits inside ProcessGroup right above thinking (at controlSeq)
        // and right after turn-process control header (which is at controlSeq - 0.10).
        const anchorSeq =
          controlSeq !== void 0
            ? controlSeq - 0.05
            : (state.loomSeq ?? state.turnStartSeq) + 0.05;
        return {
          key: context.key,
          kind: "loom-process",
          id: context.id,
          target: "chat",
          anchorSeq,
          location,
          visibility: "visible",
          data: state
        };
      }
    };

    function LoomProcessNodeView(props) {
      const data = props?.node?.data;
      const [expanded, setExpanded] = react.useState(false);
      const [liveProgress, setLiveProgress] = react.useState(data?.loomSummary?.progress || null);
      const [qaInput, setQaInput] = react.useState("");
      const [qaLoading, setQaLoading] = react.useState(false);
      const [qaReply, setQaReply] = react.useState(null);

      react.useEffect(() => {
        if (!expanded) return;
        let cancelled = false;
        const poll = async () => {
          for (const url of ["/api2/loom/progress", "/api/progress", "http://127.0.0.1:4399/api/progress"]) {
            try {
              const r = await fetch(url);
              if (r.ok) {
                const j = await r.json();
                if (!cancelled && j?.progress) setLiveProgress(j.progress);
                return;
              }
            } catch {}
          }
        };
        poll();
        const timer = setInterval(poll, 2500);
        return () => {
          cancelled = true;
          clearInterval(timer);
        };
      }, [expanded]);

      const submitAsk = async () => {
        const q = (qaInput || "").trim() || "现在做到哪一步了？";
        setQaLoading(true);
        try {
          for (const url of ["/api2/loom/ask", "/api/ask", "http://127.0.0.1:4399/api/ask"]) {
            try {
              const r = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ question: q })
              });
              if (r.ok) {
                const j = await r.json();
                if (j?.qaEntry) setQaReply(j.qaEntry);
                if (j?.progress) setLiveProgress(j.progress);
                setQaInput("");
                break;
              }
            } catch {}
          }
        } finally {
          setQaLoading(false);
        }
      };

      if (!data || !data.hasLoom) return null;

      const parsed = react.useMemo(
        () => parseLoomSnapshotSections(data.snapshotText),
        [data.snapshotText]
      );
      const traces = Array.isArray(data.loomSummary?.traces)
        ? data.loomSummary.traces.filter((t) => t.status === "executed")
        : [];

      const summaryParts = [];
      if (parsed.codeMap) summaryParts.push("零步代码预定位");
      if (data.loomSummary?.pivotKind) {
        summaryParts.push(
          data.loomSummary.pivotKind === "aesthetic_restyle"
            ? "风格转向重路由"
            : "跨层意图切换"
        );
      }
      if (parsed.aestheticArchetype) {
        summaryParts.push(
          (Number(parsed.sessionTurn) > 1 && !data.loomSummary?.pivotKind
            ? "跨轮记忆复用 #" + parsed.sessionTurn
            : "专科审美卡带") +
          " [" + parsed.aestheticArchetype + "]"
        );
      } else if (parsed.cotBlueprint) {
        summaryParts.push("多阶段思维链劫持" + (parsed.cotRoute ? " [" + parsed.cotRoute + "]" : ""));
      }
      if (data.loomSummary?.persistedSession && Number(data.loomSummary?.turnIndex) > 1) {
        summaryParts.push("落盘黑板已水合");
      }
      if (data.distilledRefs?.length > 0) {
        summaryParts.push("脱水折叠 " + data.distilledRefs.length + " 处");
      }
      if (data.verifyReports?.length > 0) {
        summaryParts.push("副 Agent 契约自检 (" + data.verifyReports.length + ")");
      }
      if (liveProgress?.currentPhaseLabel) {
        summaryParts.push("进度: " + liveProgress.currentPhaseLabel);
      }
      if (summaryParts.length === 0) {
        summaryParts.push("已完成回合前上下文织入");
      }

      return jsxs("div", {
        className: "loom-proc-root",
        "data-loom-process": true,
        children: [
          jsxs("button", {
            type: "button",
            className: "loom-proc-header",
            "aria-expanded": expanded,
            onClick: () => setExpanded(!expanded),
            children: [
              jsx("span", {
                className: "loom-proc-leading",
                children: expanded
                  ? jsx("span", { style: { fontSize: "11px" }, children: "▾" })
                  : jsx(LoomPanelIcon, { size: 14 })
              }),
              jsx("span", {
                className: "loom-proc-title",
                children: "提花织机"
              }),
              jsx("span", {
                className: "loom-proc-sep",
                "aria-hidden": true
              }),
              jsx("span", {
                className: "loom-proc-summary",
                children: summaryParts.join(" · ")
              }),
              data.verifyReports?.length > 0 &&
                jsx("span", {
                  className: "loom-proc-pill verify",
                  children: "✓ 契约自检已执行"
                })
            ]
          }),
          expanded &&
            jsxs("div", {
              className: "loom-proc-body",
              children: [
                jsxs("div", {
                  className: "loom-proc-card",
                  children: [
                    jsxs("div", {
                      className: "loom-proc-card-title",
                      children: [
                        jsx("span", {
                          children:
                            "🔄 并行进度伴随摘要 · " +
                            (liveProgress?.headline || "已完成第 0 步工作区拓扑扫描")
                        }),
                        liveProgress?.currentCotStage &&
                          jsx("span", {
                            className: "loom-proc-pill",
                            children: liveProgress.currentCotStage
                          })
                      ]
                    }),
                    jsx("div", {
                      style: { fontSize: "12px", color: "#cbd5e1" },
                      children:
                        liveProgress?.latestNarrative ||
                        "提花织机正在并行跟踪当前步骤进展，你随时可以在下方提问。"
                    }),
                    jsxs("div", {
                      style: { display: "flex", gap: "6px", marginTop: "4px" },
                      children: [
                        jsx("input", {
                          type: "text",
                          value: qaInput,
                          onChange: (e) => setQaInput(e.target.value),
                          onKeyDown: (e) => {
                            if (e.key === "Enter") submitAsk();
                          },
                          placeholder: "💬 随时提问：现在做到哪一步了？刚才改了哪个文件？",
                          style: {
                            flex: 1,
                            background: "rgba(2, 6, 23, 0.55)",
                            border: "1px solid rgba(148, 163, 184, 0.25)",
                            borderRadius: "6px",
                            padding: "4px 8px",
                            color: "#f1f5f9",
                            fontSize: "12px"
                          }
                        }),
                        jsx("button", {
                          type: "button",
                          onClick: submitAsk,
                          disabled: qaLoading,
                          style: {
                            background: "rgba(56, 189, 248, 0.2)",
                            border: "1px solid rgba(56, 189, 248, 0.4)",
                            borderRadius: "6px",
                            padding: "4px 10px",
                            color: "#38bdf8",
                            cursor: "pointer",
                            fontSize: "12px"
                          },
                          children: qaLoading ? "生成中..." : "提问"
                        })
                      ]
                    }),
                    qaReply &&
                      jsxs("div", {
                        style: {
                          marginTop: "4px",
                          padding: "6px 8px",
                          borderRadius: "6px",
                          background: "rgba(16, 185, 129, 0.1)",
                          border: "1px solid rgba(16, 185, 129, 0.28)",
                          color: "#e2e8f0",
                          fontSize: "12px"
                        },
                        children: [
                          jsx("div", {
                            style: { fontWeight: 600, color: "#34d399", marginBottom: "2px" },
                            children: "Q: " + qaReply.question
                          }),
                          jsx("div", { children: qaReply.answer })
                        ]
                      })
                  ]
                }),
                traces.length > 0 &&
                  jsxs("div", {
                    className: "loom-proc-card",
                    children: [
                      jsxs("div", {
                        className: "loom-proc-card-title",
                        children: [
                          jsx("span", { children: "⚡ 本轮织入算子流水线 (" + traces.length + " 个节点已执行)" }),
                          data.loomSummary?.telemetry?.savedTokens > 0 &&
                            jsx("span", {
                              className: "loom-proc-pill",
                              children: "节省 " + data.loomSummary.telemetry.savedTokens + " Tokens"
                            })
                        ]
                      }),
                      jsx("div", {
                        className: "loom-proc-traces",
                        children: traces.map((t, i) =>
                          jsxs(
                            "span",
                            {
                              className: "loom-proc-trace-chip",
                              children: [
                                jsx("strong", {
                                  style: { color: "#38bdf8" },
                                  children: t.nodeType
                                }),
                                jsx("span", { children: t.nodeName }),
                                typeof t.durationMs === "number" &&
                                  jsx("span", {
                                    style: { opacity: 0.65 },
                                    children: t.durationMs + "ms"
                                  })
                              ]
                            },
                            i
                          )
                        )
                      })
                    ]
                  }),
                parsed.codeMap &&
                  jsxs("div", {
                    className: "loom-proc-card",
                    children: [
                      jsx("div", {
                        className: "loom-proc-card-title",
                        children: "📍 零步代码预定位地图 (<code_localization_map>)"
                      }),
                      jsx("pre", {
                        className: "loom-proc-pre",
                        children: parsed.codeMap
                      })
                    ]
                  }),
                parsed.cotBlueprint &&
                  jsxs("div", {
                    className: "loom-proc-card",
                    children: [
                      jsxs("div", {
                        className: "loom-proc-card-title",
                        children: [
                          jsx("span", { children: "🧬 思维链劫持蓝图 (<cot_blueprint>)" }),
                          parsed.cotRoute &&
                            jsx("span", {
                              className: "loom-proc-pill",
                              children: "路由: " + parsed.cotRoute
                            })
                        ]
                      }),
                      jsx("pre", {
                        className: "loom-proc-pre",
                        children: parsed.cotBlueprint
                      })
                    ]
                  }),
                data.verifyReports?.map((rep, idx) =>
                  jsxs(
                    "div",
                    {
                      className: "loom-proc-card",
                      children: [
                        jsxs("div", {
                          className: "loom-proc-card-title",
                          children: [
                            jsx("span", { children: "🛡️ <<LOOM_VERIFY>> 副 Agent 思维链劫持与测试脚本实跑报告" }),
                            jsx("span", {
                              className: "loom-proc-pill verify",
                              children: "seq #" + rep.seq
                            })
                          ]
                        }),
                        jsx("pre", {
                          className: "loom-proc-pre",
                          children: rep.text
                        })
                      ]
                    },
                    "verify-" + idx
                  )
                )
              ]
            })
        ]
      });
    }

    // =========================================================================
    // Universal Inline Interactive Widget Substrate (\`\`\`loom-widget / loom/widget)
    // Any preset, workflow, or assistant reply can emit a fenced \`\`\`loom-widget
    // block (or a custom \`loom/widget\` event) and it will render inside a strict
    // sandboxed iframe (\`allow-scripts\` only) with theme sync & auto-resize.
    // =========================================================================
    function parseWidgetAttrString(rawAttrs) {
      const attrs = {};
      const src = String(rawAttrs || "").trim();
      if (!src) return attrs;
      const re = /([a-zA-Z0-9_-]+)\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s]+))/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
      }
      return attrs;
    }

    function parseLoomWidgetsFromText(rawText) {
      const text = String(rawText || "");
      if (!text || (!text.includes("loom-widget") && !text.includes("loom-ui"))) return [];
      const widgets = [];
      const fenceRe = /\`\`\`(?:loom-widget|loom-ui)([^\\r\\n]*)\\r?\\n([\\s\\S]*?)\\r?\\n\`\`\`/gi;
      let m;
      while ((m = fenceRe.exec(text)) !== null) {
        const attrs = parseWidgetAttrString(m[1]);
        const html = String(m[2] || "").trim();
        if (!html) continue;
        const parsedHeight = parseInt(attrs.height || "", 10);
        widgets.push({
          id: attrs.id || "w-" + (widgets.length + 1),
          title: attrs.title || "交互卡片",
          height: Number.isFinite(parsedHeight) && parsedHeight >= 100 ? Math.min(820, parsedHeight) : 0,
          html
        });
      }
      const tagRe = /<loom-widget([^>]*)>([\\s\\S]*?)<\\/loom-widget>/gi;
      while ((m = tagRe.exec(text)) !== null) {
        const attrs = parseWidgetAttrString(m[1]);
        const html = String(m[2] || "").trim();
        if (!html) continue;
        const parsedHeight = parseInt(attrs.height || "", 10);
        widgets.push({
          id: attrs.id || "w-" + (widgets.length + 1),
          title: attrs.title || "交互卡片",
          height: Number.isFinite(parsedHeight) && parsedHeight >= 100 ? Math.min(820, parsedHeight) : 0,
          html
        });
      }
      return widgets;
    }

    function detectHostDarkTheme() {
      try {
        if (typeof document !== "undefined" && document.documentElement) {
          const cls = (document.documentElement.className || "") + " " + (document.body?.className || "");
          if (/\\bdark\\b/i.test(cls)) return true;
          if (/\\blight\\b/i.test(cls)) return false;
          const attrTheme =
            document.documentElement.getAttribute("data-theme") ||
            document.body?.getAttribute("data-theme") ||
            "";
          if (/dark/i.test(attrTheme)) return true;
          if (/light/i.test(attrTheme)) return false;
        }
        if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
          return window.matchMedia("(prefers-color-scheme: dark)").matches;
        }
      } catch {}
      return true;
    }

    function buildWidgetSrcdoc(widget, widgetId, isDark) {
      const dark = isDark !== false;
      const themeCss = dark
        ? ":root{color-scheme:dark;--loom-bg:#141518;--loom-panel:#1b1c20;--loom-border:#2a2d35;--loom-text:#eceef2;--loom-muted:#9399a8;--loom-accent:#4c7cf0;--loom-ok:#34b37e;--loom-warn:#d4943a;--loom-danger:#d95d67;}"
        : ":root{color-scheme:light;--loom-bg:#ffffff;--loom-panel:#f4f5f7;--loom-border:#dfe2e8;--loom-text:#181a20;--loom-muted:#525866;--loom-accent:#2f5ce0;--loom-ok:#15805c;--loom-warn:#b4690e;--loom-danger:#c93542;}";
      const baseStyle =
        "<style data-loom-host-theme>" +
        themeCss +
        "html,body{margin:0;padding:0;background:var(--loom-bg);color:var(--loom-text);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:13px;line-height:1.5;box-sizing:border-box;}*,*::before,*::after{box-sizing:border-box;}</style>";
      const safeId = JSON.stringify(String(widgetId || "w-1"));
      const resizeScript =
        "<script data-loom-resize>(function(){var id=" +
        safeId +
        ";var last=0;function post(){try{var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);if(h>0&&Math.abs(h-last)>=2){last=h;parent.postMessage({type:'loom-widget-resize',widgetId:id,height:h},'*');}}catch(e){}}window.addEventListener('load',post);if(typeof ResizeObserver!=='undefined'){try{var ro=new ResizeObserver(post);ro.observe(document.documentElement);if(document.body)ro.observe(document.body);}catch(e){}}setTimeout(post,40);setTimeout(post,220);})();<\\/script>";

      const raw = String(widget?.html || "").trim();
      const isFullDoc = /<!doctype\\s+html|<html[\\s>]/i.test(raw);
      if (isFullDoc) {
        let doc = raw;
        if (/<head[\\s>]/i.test(doc)) {
          doc = doc.replace(/<head([^>]*)>/i, "<head$1>" + baseStyle);
        } else {
          doc = baseStyle + doc;
        }
        if (/<\\/body>/i.test(doc)) {
          doc = doc.replace(/<\\/body>/i, resizeScript + "</body>");
        } else {
          doc = doc + resizeScript;
        }
        return doc;
      }
      return (
        "<!doctype html><html><head><meta charset=\\"utf-8\\"><meta name=\\"viewport\\" content=\\"width=device-width,initial-scale=1\\">" +
        baseStyle +
        "<style>body{padding:14px;}</style></head><body>" +
        raw +
        resizeScript +
        "</body></html>"
      );
    }

    function extractAssistantTextFromEvent(ev) {
      if (!ev) return "";
      const content = ev.data?.message?.content ?? ev.data?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content
          .map((b) => (b && b.type === "text" && typeof b.text === "string" ? b.text : ""))
          .filter(Boolean)
          .join("\\n");
      }
      return typeof ev.data?.text === "string" ? ev.data.text : "";
    }

    const loomWidgetDefinition = {
      kind: "loom-widget",
      target: "chat",
      match: (event) => {
        if (event.type === "turn/start") {
          const turn = event.data?.turn;
          if (typeof turn === "number") return { id: String(turn), role: "start" };
          return null;
        }
        if (event.type === "assistant/message" || event.type === "loom/widget") {
          const turn = resolveTurnFromSeq(event.seq, event.data?.turn);
          return { id: String(turn), role: "update" };
        }
        return null;
      },
      start: (_context, match) => ({
        turn: match.event.data?.turn ?? 1,
        turnStartSeq: match.event.seq,
        lastWidgetSeq: void 0,
        widgets: []
      }),
      update: (context, match) => {
        const state = {
          ...context.state,
          widgets: [...(context.state?.widgets || [])]
        };
        const ev = match.event;
        if (ev.type === "loom/widget" && ev.data?.html) {
          const wKey = "ev-" + ev.seq;
          if (!state.widgets.some((w) => w.key === wKey)) {
            state.widgets.push({
              key: wKey,
              seq: ev.seq,
              id: ev.data.id || wKey,
              title: ev.data.title || "交互卡片",
              height: Number(ev.data.height || 0) || 0,
              html: String(ev.data.html)
            });
            state.lastWidgetSeq = ev.seq;
          }
          return state;
        }
        if (ev.type === "assistant/message") {
          const txt = extractAssistantTextFromEvent(ev);
          const found = parseLoomWidgetsFromText(txt);
          if (found.length > 0) {
            found.forEach((w, idx) => {
              const wKey = "msg-" + ev.seq + "-" + idx;
              if (!state.widgets.some((x) => x.key === wKey)) {
                state.widgets.push({ ...w, key: wKey, seq: ev.seq });
              }
            });
            state.lastWidgetSeq = ev.seq;
          }
        }
        return state;
      },
      publication: () => "immediate",
      buildViewNode: (context) => {
        const current = context.current.get("chat");
        const state = context.state;
        if (!state || !state.widgets || state.widgets.length === 0) {
          return current == null ? null : { ...current, visibility: "hidden" };
        }
        const location = context.start?.location ?? context.matches[0]?.location ?? { kind: "unresolved" };
        const anchorSeq = (state.lastWidgetSeq ?? state.turnStartSeq ?? 0) + 0.05;
        return {
          key: context.key,
          kind: "loom-widget",
          id: context.id,
          target: "chat",
          anchorSeq,
          location,
          visibility: "visible",
          data: state
        };
      }
    };

    function LoomWidgetCard(props) {
      const widget = props.widget;
      const widgetId = widget.key || widget.id || "w-1";
      const [mode, setMode] = react.useState("preview");
      const [fullscreen, setFullscreen] = react.useState(false);
      const [copied, setCopied] = react.useState(false);
      const [mountedInline, setMountedInline] = react.useState(false);
      const [height, setHeight] = react.useState(widget.height || 360);
      const isDark = detectHostDarkTheme();
      const srcdoc = react.useMemo(
        () => buildWidgetSrcdoc(widget, widgetId, isDark),
        [widget.html, widgetId, isDark]
      );

      react.useEffect(() => {
        const onMsg = (ev) => {
          const d = ev?.data;
          if (!d || d.type !== "loom-widget-resize" || d.widgetId !== widgetId) return;
          const h = Number(d.height);
          if (Number.isFinite(h) && h >= 80) {
            setHeight(Math.max(120, Math.min(760, Math.ceil(h) + 4)));
          }
        };
        window.addEventListener("message", onMsg);
        return () => window.removeEventListener("message", onMsg);
      }, [widgetId]);

      // Locate the exact raw Markdown code block for this widget by HTML fingerprint,
      // hide its entire code-block wrapper (including the "代码块" header), and mount
      // the live sandboxed iframe card IN-PLACE right between the surrounding prose!
      react.useEffect(() => {
        const rawHtml = String(widget.html || "").trim();
        if (rawHtml.length < 24 || typeof document === "undefined") return;
        const headFp = rawHtml.slice(0, 64).replace(/\\s+/g, " ").trim();
        const tailFp = rawHtml.slice(-48).replace(/\\s+/g, " ").trim();
        let insertedCard = null;
        let hiddenTarget = null;
        const mountInlineOverRawCodeBlock = () => {
          if (insertedCard && insertedCard.isConnected) return;
          try {
            const pres = document.querySelectorAll("pre");
            for (const pre of pres) {
              if (pre.closest?.(".loom-widget-card, [data-loom-widget], .loom-proc-root")) continue;
              const txt = String(pre.textContent || "").replace(/\\s+/g, " ").trim();
              if (txt.length >= 24 && txt.includes(headFp) && txt.includes(tailFp)) {
                let target = pre;
                for (let up = 0; up < 3; up++) {
                  const p = target.parentElement;
                  if (
                    p &&
                    p !== document.body &&
                    p.children.length <= 3 &&
                    String(p.textContent || "").replace(/\\s+/g, " ").trim().length < txt.length + 80
                  ) {
                    target = p;
                  } else {
                    break;
                  }
                }
                if (target.getAttribute?.("data-loom-widget-raw-hidden") === widgetId) {
                  setMountedInline(true);
                  return;
                }
                const domCard = createLoomWidgetDomCard({ ...widget, id: widgetId });
                target.style.display = "none";
                target.setAttribute("data-loom-widget-raw-hidden", widgetId);
                target.parentNode?.insertBefore(domCard, target.nextSibling);
                hiddenTarget = target;
                insertedCard = domCard;
                setMountedInline(true);
                return;
              }
            }
          } catch {}
        };
        mountInlineOverRawCodeBlock();
        const t1 = setTimeout(mountInlineOverRawCodeBlock, 120);
        const t2 = setTimeout(mountInlineOverRawCodeBlock, 450);
        const t3 = setTimeout(mountInlineOverRawCodeBlock, 1200);
        return () => {
          clearTimeout(t1);
          clearTimeout(t2);
          clearTimeout(t3);
          if (insertedCard) {
            try { insertedCard.remove(); } catch {}
          }
          if (hiddenTarget) {
            try {
              hiddenTarget.style.display = "";
              hiddenTarget.removeAttribute("data-loom-widget-raw-hidden");
            } catch {}
          }
        };
      }, [widget.html, widgetId]);

      if (mountedInline) return null;

      const copyCode = () => {
        try {
          navigator.clipboard?.writeText(widget.html || "");
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {}
      };

      return jsxs("div", {
        className: "loom-widget-card",
        "data-loom-widget": widgetId,
        children: [
          jsxs("div", {
            className: "loom-widget-bar",
            children: [
              jsx("span", { className: "loom-widget-title", children: widget.title || "交互卡片" }),
              jsx("span", { className: "loom-widget-tag", children: "Loom Widget" }),
              jsxs("div", {
                className: "loom-widget-actions",
                children: [
                  jsx("button", {
                    type: "button",
                    className: "loom-widget-btn" + (mode === "preview" ? " active" : ""),
                    onClick: () => setMode("preview"),
                    children: "预览"
                  }),
                  jsx("button", {
                    type: "button",
                    className: "loom-widget-btn" + (mode === "code" ? " active" : ""),
                    onClick: () => setMode("code"),
                    children: "源码"
                  }),
                  jsx("button", {
                    type: "button",
                    className: "loom-widget-btn",
                    onClick: copyCode,
                    children: copied ? "已复制" : "复制"
                  }),
                  jsx("button", {
                    type: "button",
                    className: "loom-widget-btn",
                    onClick: () => setFullscreen(true),
                    children: "全屏"
                  })
                ]
              })
            ]
          }),
          mode === "preview"
            ? jsx("iframe", {
                className: "loom-widget-frame",
                sandbox: "allow-scripts",
                title: widget.title || "Loom Widget",
                srcDoc: srcdoc,
                style: { height: height + "px" }
              })
            : jsx("pre", {
                className: "loom-widget-code",
                children: widget.html
              }),
          fullscreen &&
            jsx("div", {
              className: "loom-widget-fs-backdrop",
              onClick: (e) => {
                if (e.target === e.currentTarget) setFullscreen(false);
              },
              children: jsxs("div", {
                className: "loom-widget-fs-dialog",
                children: [
                  jsxs("div", {
                    className: "loom-widget-bar",
                    children: [
                      jsx("span", { className: "loom-widget-title", children: widget.title || "交互卡片" }),
                      jsxs("div", {
                        className: "loom-widget-actions",
                        children: [
                          jsx("button", {
                            type: "button",
                            className: "loom-widget-btn",
                            onClick: () => setFullscreen(false),
                            children: "关闭"
                          })
                        ]
                      })
                    ]
                  }),
                  jsx("div", {
                    className: "loom-widget-fs-body",
                    children: jsx("iframe", {
                      sandbox: "allow-scripts",
                      title: widget.title || "Loom Widget Fullscreen",
                      srcDoc: srcdoc
                    })
                  })
                ]
              })
            })
        ]
      });
    }

    function LoomWidgetNodeView(props) {
      const widgets = props?.node?.data?.widgets;
      if (!Array.isArray(widgets) || widgets.length === 0) return null;
      return jsx("div", {
        className: "loom-widget-stack",
        children: widgets.map((w) => jsx(LoomWidgetCard, { widget: w }, w.key || w.id))
      });
    }

    // In-place DOM upgrader for fenced \`\`\`loom-widget / \`\`\`loom-ui code blocks
    // rendered by DeepSeek Harness Markdown: replaces the raw code block in-place
    // with a live sandboxed iframe card (预览 / 源码 / 复制 / 全屏) and auto-height.
    function detectLoomWidgetMetaFromPre(preEl) {
      if (!preEl || preEl.closest?.("[data-loom-widget], .loom-widget-card, .loom-proc-root")) {
        return null;
      }
      const codeEl = preEl.querySelector?.("code") || preEl;
      const cls = String(codeEl.className || "") + " " + String(preEl.className || "");
      const dataLang = String(
        codeEl.getAttribute?.("data-language") ||
          codeEl.getAttribute?.("data-lang") ||
          preEl.getAttribute?.("data-language") ||
          preEl.getAttribute?.("data-lang") ||
          ""
      );
      let rawInfo = "";
      let hostContainer = preEl;

      const langMatch = cls.match(/language-(loom-widget|loom-ui)/i) || dataLang.match(/^(loom-widget|loom-ui)/i);
      if (langMatch) {
        rawInfo = dataLang || langMatch[1];
      }

      // Check 1-2 ancestor wrapper levels for a code-block header showing "loom-widget" / "loom-ui"
      let cur = preEl.parentElement;
      for (let depth = 0; depth < 3 && cur && cur !== document.body; depth++) {
        if (cur.getAttribute?.("data-loom-widget-host") === "1") return null;
        const firstChild = cur.firstElementChild;
        if (firstChild && firstChild !== preEl && !firstChild.contains(preEl)) {
          const headerTxt = String(firstChild.textContent || "").trim();
          if (/^(?:loom-widget|loom-ui)\b/i.test(headerTxt)) {
            rawInfo = headerTxt;
            hostContainer = cur;
            break;
          }
        }
        cur = cur.parentElement;
      }

      if (!rawInfo) return null;
      const html = String(codeEl.textContent || "").trim();
      if (!html || html.length < 12) return null;

      // Avoid flickering mid-stream if HTML document has opened <html> but not closed </html> yet
      if (/<html[\\s>]/i.test(html) && !/<\\/html>/i.test(html)) {
        return null;
      }

      const attrs = parseWidgetAttrString(rawInfo.replace(/^(?:loom-widget|loom-ui)/i, ""));
      const parsedHeight = parseInt(attrs.height || "", 10);
      return {
        hostContainer,
        widget: {
          id: attrs.id || "dom-" + Math.random().toString(36).slice(2, 9),
          title: attrs.title || "交互卡片",
          height: Number.isFinite(parsedHeight) && parsedHeight >= 100 ? Math.min(820, parsedHeight) : 0,
          html
        }
      };
    }

    function createLoomWidgetDomCard(widget) {
      const widgetId = widget.id || "dom-w";
      const isDark = detectHostDarkTheme();
      const srcdoc = buildWidgetSrcdoc(widget, widgetId, isDark);
      const card = document.createElement("div");
      card.className = "loom-widget-card";
      card.setAttribute("data-loom-widget", widgetId);
      card.style.margin = "8px 0";

      const bar = document.createElement("div");
      bar.className = "loom-widget-bar";
      const titleEl = document.createElement("span");
      titleEl.className = "loom-widget-title";
      titleEl.textContent = widget.title || "交互卡片";
      const tagEl = document.createElement("span");
      tagEl.className = "loom-widget-tag";
      tagEl.textContent = "Loom Widget";
      const actions = document.createElement("div");
      actions.className = "loom-widget-actions";

      const btnPreview = document.createElement("button");
      btnPreview.type = "button";
      btnPreview.className = "loom-widget-btn active";
      btnPreview.textContent = "预览";
      const btnCode = document.createElement("button");
      btnCode.type = "button";
      btnCode.className = "loom-widget-btn";
      btnCode.textContent = "源码";
      const btnCopy = document.createElement("button");
      btnCopy.type = "button";
      btnCopy.className = "loom-widget-btn";
      btnCopy.textContent = "复制";
      const btnFs = document.createElement("button");
      btnFs.type = "button";
      btnFs.className = "loom-widget-btn";
      btnFs.textContent = "全屏";

      actions.appendChild(btnPreview);
      actions.appendChild(btnCode);
      actions.appendChild(btnCopy);
      actions.appendChild(btnFs);
      bar.appendChild(titleEl);
      bar.appendChild(tagEl);
      bar.appendChild(actions);

      const iframe = document.createElement("iframe");
      iframe.className = "loom-widget-frame";
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.title = widget.title || "Loom Widget";
      iframe.srcdoc = srcdoc;
      iframe.style.height = (widget.height || 360) + "px";

      const preCode = document.createElement("pre");
      preCode.className = "loom-widget-code";
      preCode.textContent = widget.html;
      preCode.style.display = "none";

      card.appendChild(bar);
      card.appendChild(iframe);
      card.appendChild(preCode);

      const onResizeMsg = (ev) => {
        const d = ev?.data;
        if (!d || d.type !== "loom-widget-resize" || d.widgetId !== widgetId) return;
        const h = Number(d.height);
        if (Number.isFinite(h) && h >= 80) {
          iframe.style.height = Math.max(120, Math.min(760, Math.ceil(h) + 4)) + "px";
        }
      };
      window.addEventListener("message", onResizeMsg);

      btnPreview.addEventListener("click", () => {
        btnPreview.classList.add("active");
        btnCode.classList.remove("active");
        iframe.style.display = "block";
        preCode.style.display = "none";
      });
      btnCode.addEventListener("click", () => {
        btnCode.classList.add("active");
        btnPreview.classList.remove("active");
        iframe.style.display = "none";
        preCode.style.display = "block";
      });
      btnCopy.addEventListener("click", () => {
        try {
          navigator.clipboard?.writeText(widget.html || "");
          btnCopy.textContent = "已复制";
          setTimeout(() => { btnCopy.textContent = "复制"; }, 1400);
        } catch {}
      });
      btnFs.addEventListener("click", () => {
        const backdrop = document.createElement("div");
        backdrop.className = "loom-widget-fs-backdrop";
        const dlg = document.createElement("div");
        dlg.className = "loom-widget-fs-dialog";
        const fbar = document.createElement("div");
        fbar.className = "loom-widget-bar";
        const ft = document.createElement("span");
        ft.className = "loom-widget-title";
        ft.textContent = widget.title || "交互卡片";
        const fa = document.createElement("div");
        fa.className = "loom-widget-actions";
        const fClose = document.createElement("button");
        fClose.type = "button";
        fClose.className = "loom-widget-btn";
        fClose.textContent = "关闭";
        fa.appendChild(fClose);
        fbar.appendChild(ft);
        fbar.appendChild(fa);
        const fbody = document.createElement("div");
        fbody.className = "loom-widget-fs-body";
        const fiframe = document.createElement("iframe");
        fiframe.setAttribute("sandbox", "allow-scripts");
        fiframe.title = (widget.title || "Loom Widget") + " Fullscreen";
        fiframe.srcdoc = srcdoc;
        fbody.appendChild(fiframe);
        dlg.appendChild(fbar);
        dlg.appendChild(fbody);
        backdrop.appendChild(dlg);
        const closeFs = () => backdrop.remove();
        fClose.addEventListener("click", closeFs);
        backdrop.addEventListener("click", (e) => { if (e.target === backdrop) closeFs(); });
        document.body.appendChild(backdrop);
      });

      return card;
    }

    function mountLoomWidgetDomUpgrader() {
      if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
      let scheduled = false;
      const scan = () => {
        scheduled = false;
        try {
          const pres = document.querySelectorAll("pre:not([data-loom-widget-upgraded])");
          for (const pre of pres) {
            const detected = detectLoomWidgetMetaFromPre(pre);
            if (!detected) continue;
            pre.setAttribute("data-loom-widget-upgraded", "1");
            const host = detected.hostContainer;
            if (host.getAttribute?.("data-loom-widget-host") === "1") continue;
            host.setAttribute("data-loom-widget-host", "1");
            const card = createLoomWidgetDomCard(detected.widget);
            host.style.display = "none";
            host.parentNode?.insertBefore(card, host.nextSibling);
          }
        } catch {}
      };
      const scheduleScan = () => {
        if (scheduled) return;
        scheduled = true;
        setTimeout(scan, 120);
      };
      const obs = new MutationObserver(scheduleScan);
      if (document.body) {
        obs.observe(document.body, { childList: true, subtree: true });
      }
      scheduleScan();
      const poll = setInterval(scan, 1500);
      return () => {
        obs.disconnect();
        clearInterval(poll);
      };
    }

    const inject = ["slots", "uiConversation"];
    function apply(ctx) {
      const style = document.createElement("style");
      style.textContent = CSS;
      document.head.appendChild(style);
      ctx.effect?.(() => () => {
        style.remove();
      }, "dsh-loom: styles");

      // Register Loom Process Node & Universal Inline Widget Renderer inside Chat
      try {
        if (ctx.uiConversation?.events?.register) {
          ctx.uiConversation.events.register(loomProcessDefinition);
          ctx.uiConversation.events.register(loomWidgetDefinition);
        }
        ctx.slots.inject("conversation.chat.node", () =>
          ctx.slots.register(
            {
              name: "conversation.chat.node",
              key: "loom-process"
            },
            LoomProcessNodeView
          )
        );
        ctx.slots.inject("conversation.chat.node", () =>
          ctx.slots.register(
            {
              name: "conversation.chat.node",
              key: "loom-widget"
            },
            LoomWidgetNodeView
          )
        );
      } catch (err) {
        console.warn("[dsh-loom] Failed to register chat nodes:", err);
      }

      // Register in DeepSeek Desktop's Main Panel & Top-Left Panel List (right below 插件 & 自动化任务)
      try {
        ctx.slots.inject("main", () =>
          ctx.slots.register(
            {
              name: "main",
              key: PANEL_ID
            },
            LoomMainPanel
          )
        );
        ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register(
            {
              name: "sidebar.panellist",
              id: PANEL_ID,
              order: 20,
              label: () => "提花织机 (Loom)"
            },
            LoomPanelIcon
          )
        );
      } catch {}

      // Also register in Sidebar Footer Action for instant modal popup over active chat turns
      ctx.slots.inject("sidebar.footer.action", () =>
        ctx.slots.register(
          {
            name: "sidebar.footer.action",
            id: "dsh-loom",
            order: 15,
            label: "提花织机 (Loom)"
          },
          LoomSidebarPanel
        )
      );
    }

    exports.name = "dsh-loom";
    exports.inject = inject;
    exports.apply = apply;
    exports.parseLoomWidgetsFromText = parseLoomWidgetsFromText;
    exports.buildWidgetSrcdoc = buildWidgetSrcdoc;
    exports.detectLoomWidgetMetaFromPre = detectLoomWidgetMetaFromPre;
    exports.loomWidgetDefinition = loomWidgetDefinition;
    exports.LoomWidgetNodeView = LoomWidgetNodeView;
    return module.exports;
  }
});
`;

compileDir(srcDir, libDir);
fs.writeFileSync(path.join(libDir, 'client.js'), CLIENT_BUNDLE, 'utf-8');
console.log('[build] Successfully built lib/index.js and lib/client.js');
