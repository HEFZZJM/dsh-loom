/**
 * DSH Loom (提花织机) - Studio HTTP & Real-Time SSE Controller (v5.0)
 *
 * Works seamlessly in TWO modes:
 * 1. Native DeepSeek Harness mode: mounted directly on `ctx.webServer.register({ kind: 'prefix', path: '/api2/loom', handler })`
 * 2. Standalone Studio mode: launched via `startStudioServer({ port: 4399 })`
 */

import { randomUUID } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PresetStore } from './preset-store.ts';
import { LoomPipelineEngine, type PipelineRunSummary } from '../engine/pipeline.ts';
import {
  TurnBlackboard,
  loadPersistedSessionBlackboard,
  resolveLoomDataDir,
  savePersistedSessionBlackboard,
} from '../engine/blackboard.ts';
import { createDefaultLLMCaller } from '../engine/operators/aux-model.ts';
import { parsePresetContent, presetToYaml, validatePreset } from '../schema.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface GateScreenshotMeta {
  id: string;
  label: string;
  bytes: number;
}

export interface GateRunRecord {
  runId: string;
  createdAt: string;
  sessionId: string;
  turnIndex: number;
  gateRound: number;
  kind: 'multimodal_visual' | 'backend_contract';
  gateTier?:
    | 'tier0_evidence_pass'
    | 'tier0_zero_write_pass'
    | 'tier0_micro_edit_pass'
    | 'tier1_peer_reasoner';
  frameworkMode?: string;
  pivotKind?: string;
  verdict: 'PASS' | 'REJECT';
  durationMs: number;
  attachedImagesCount: number;
  archetype?: string;
  probeStatus?: string;
  probeExcerpt?: string;
  auditorVerdictRaw?: string;
  feedbackInjected?: string;
  screenshots: GateScreenshotMeta[];
}

export interface CartridgeProfileDef {
  id: string;
  name: string;
  badge: string;
  description: string;
  enabledNamespaces: string[];
}

export const CARTRIDGE_PROFILES: CartridgeProfileDef[] = [
  {
    id: 'full_adaptive',
    name: '全能自适应 · Full Adaptive',
    badge: '默认全栈',
    description: '同时启用前后端全套算子与亚秒级专精卡带路由：闲聊零延迟直通，前端自动挂载流派卡带与多模态视觉门禁，后端挂载契约对等终审与日志脱水。',
    enabledNamespaces: [
      'ctx_guard',
      'router',
      'verifier',
      'log_distiller',
      'aesthetic_engine',
      'cartridge_hardware',
      'cartridge_editorial',
      'cartridge_spatial',
      'cartridge_dispatch',
      'ui_port',
      'natural_voice',
    ],
  },
  {
    id: 'frontend_atelier',
    name: '前端多模态工坊 · Multimodal Atelier',
    badge: '视觉精修',
    description: '专注前端界面与交互艺术创作：开启亚秒级流派路由、四大空间母体专精卡带与无头 Chrome 多模态看图终审，关闭后端单测门禁。',
    enabledNamespaces: [
      'ctx_guard',
      'router',
      'aesthetic_engine',
      'cartridge_hardware',
      'cartridge_editorial',
      'cartridge_spatial',
      'cartridge_dispatch',
      'natural_voice',
    ],
  },
  {
    id: 'backend_fortress',
    name: '后端契约堡垒 · Backend Fortress',
    badge: '零延迟代码',
    description: '专注多文件代码工程与排障：0ms 确定性符号定位、长报错栈可逆脱水折叠、对等推理契约证伪终审，零视觉探针开销。',
    enabledNamespaces: ['ctx_guard', 'verifier', 'log_distiller', 'natural_voice'],
  },
  {
    id: 'lean_distiller',
    name: '极简省流脱水 · Lean Distiller',
    badge: '零额外模型',
    description: '仅保留敏感凭据脱敏、0ms 仓库骨架地图与终端日志可逆脱水压缩，零辅助模型调用。',
    enabledNamespaces: ['ctx_guard', 'log_distiller'],
  },
];

export interface LoomControllerOptions {
  presetsDir?: string;
  webHtmlPath?: string;
  galleryDir?: string;
  engine?: LoomPipelineEngine;
  store?: PresetStore;
  getActiveBlackboard?: (sessionId?: string) => TurnBlackboard;
}

export interface StudioServerOptions extends LoomControllerOptions {
  port?: number;
}

export function createLoomController(options?: LoomControllerOptions) {
  const presetsDir = options?.presetsDir ?? path.resolve(__dirname, '../../presets');
  const webHtmlPath = options?.webHtmlPath ?? path.resolve(__dirname, '../../web/index.html');
  const galleryDir = options?.galleryDir ?? path.join(resolveLoomDataDir(), 'studio-gallery');

  const store = options?.store ?? new PresetStore(presetsDir);
  const engine = options?.engine ?? new LoomPipelineEngine();

  let lastRunSummary: PipelineRunSummary | null = null;
  let isRunningPipeline = false;
  const fallbackBlackboard = new TurnBlackboard();
  const sseClients = new Set<http.ServerResponse>();
  const gateRuns: GateRunRecord[] = [];
  const screenshotPaths = new Map<string, string>();
  const simSessions = new Map<
    string,
    { turnIndex: number; sessionStore: Record<string, string>; touchedFiles: Set<string> }
  >();

  const detectActiveProfileId = (): string | null => {
    const all = store.listAll();
    const enabledSet = new Set(all.filter((i) => i.preset.enabled).map((i) => i.preset.namespace));
    const knownSet = new Set(all.map((i) => i.preset.namespace));
    for (const prof of CARTRIDGE_PROFILES) {
      const expected = prof.enabledNamespaces.filter((ns) => knownSet.has(ns));
      if (expected.length === enabledSet.size && expected.every((ns) => enabledSet.has(ns))) {
        return prof.id;
      }
    }
    return null;
  };

  const resolveActiveBlackboard = (sessionId?: string): TurnBlackboard => {
    if (typeof options?.getActiveBlackboard === 'function') {
      return options.getActiveBlackboard(sessionId);
    }
    if (lastRunSummary?.finalVariables) {
      fallbackBlackboard.applyVariableEdits(lastRunSummary.finalVariables);
    }
    return fallbackBlackboard;
  };

  const broadcastState = () => {
    const payload = JSON.stringify({
      type: 'state_update',
      isRunning: isRunningPipeline,
      activeBreakpoint: engine.getActiveBreakpoint(),
      lastRun: lastRunSummary,
      vaultEntries: engine.vault.listAll(),
      progress: engine.progress.getState(),
      gateRuns: gateRuns.slice(0, 12),
      activeProfileId: detectActiveProfileId(),
    });
    for (const client of sseClients) {
      try {
        client.write(`data: ${payload}\n\n`);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  engine.onStateChange(() => {
    broadcastState();
  });

  const recordExternalRun = (summary: PipelineRunSummary) => {
    lastRunSummary = summary;
    isRunningPipeline = false;
    broadcastState();
  };

  const recordGateRun = (input: {
    sessionId: string;
    turnIndex?: number;
    gateRound: number;
    kind: 'multimodal_visual' | 'backend_contract';
    gateTier?:
    | 'tier0_evidence_pass'
    | 'tier0_zero_write_pass'
    | 'tier0_micro_edit_pass'
    | 'tier1_peer_reasoner';
    frameworkMode?: string;
    pivotKind?: string;
    verdict: 'PASS' | 'REJECT';
    durationMs: number;
    attachedImagesCount?: number;
    archetype?: string;
    probeStatus?: string;
    probeExcerpt?: string;
    auditorVerdictRaw?: string;
    feedbackInjected?: string;
    sourceScreenshots?: Array<{ filePath: string; label?: string }>;
  }): GateRunRecord => {
    const archivedShots: GateScreenshotMeta[] = [];
    if (Array.isArray(input.sourceScreenshots) && input.sourceScreenshots.length > 0) {
      try {
        fs.mkdirSync(galleryDir, { recursive: true });
      } catch {
        // ignore mkdir error
      }
      for (const src of input.sourceScreenshots.slice(0, 6)) {
        try {
          if (!src?.filePath || !fs.existsSync(src.filePath)) continue;
          const st = fs.statSync(src.filePath);
          if (!st.isFile() || st.size === 0) continue;
          const id = `shot_${Date.now()}_${randomUUID().slice(0, 8)}`;
          const ext = path.extname(src.filePath) || '.png';
          const destPath = path.join(galleryDir, `${id}${ext}`);
          fs.copyFileSync(src.filePath, destPath);
          screenshotPaths.set(id, destPath);
          archivedShots.push({
            id,
            label: src.label || path.basename(src.filePath),
            bytes: st.size,
          });
        } catch {
          // ignore single screenshot copy error
        }
      }
    }

    const rec: GateRunRecord = {
      runId: `gate_${Date.now()}_${randomUUID().slice(0, 6)}`,
      createdAt: new Date().toISOString(),
      sessionId: input.sessionId || 'default',
      turnIndex: input.turnIndex ?? 1,
      gateRound: input.gateRound,
      kind: input.kind,
      gateTier: input.gateTier,
      frameworkMode: input.frameworkMode,
      pivotKind: input.pivotKind,
      verdict: input.verdict,
      durationMs: input.durationMs,
      attachedImagesCount: input.attachedImagesCount ?? archivedShots.length,
      archetype: input.archetype,
      probeStatus: input.probeStatus,
      probeExcerpt: input.probeExcerpt,
      auditorVerdictRaw: input.auditorVerdictRaw,
      feedbackInjected: input.feedbackInjected,
      screenshots: archivedShots,
    };
    gateRuns.unshift(rec);
    if (gateRuns.length > 30) {
      const dropped = gateRuns.splice(30);
      for (const old of dropped) {
        for (const s of old.screenshots) {
          const p = screenshotPaths.get(s.id);
          screenshotPaths.delete(s.id);
          if (p) {
            try {
              fs.rmSync(p, { force: true });
            } catch {
              // ignore cleanup failure
            }
          }
        }
      }
    }
    broadcastState();
    return rec;
  };

  const setRunningState = (running: boolean) => {
    isRunningPipeline = running;
    broadcastState();
  };

  const askProgressQuestion = async (question: string, sessionId?: string) => {
    const bb = resolveActiveBlackboard(sessionId);
    const qaEntry = await engine.progress.askQuestion(question, bb, engine.getLLMCaller(), sessionId);
    broadcastState();
    return qaEntry;
  };

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const rawPath = url.pathname;
    let routePath = rawPath;
    if (routePath.startsWith('/api2/loom')) {
      routePath = routePath.slice('/api2/loom'.length) || '/';
    } else if (routePath.startsWith('/api')) {
      routePath = routePath.slice('/api'.length) || '/';
    }

    try {
      // 1. Serve Studio UI (works for `/`, `/index.html`, `/api2/loom/studio`, `/api2/loom/`)
      if (
        req.method === 'GET' &&
        (routePath === '/' || routePath === '/studio' || routePath === '/index.html')
      ) {
        if (fs.existsSync(webHtmlPath)) {
          const html = fs.readFileSync(webHtmlPath, 'utf-8');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`web/index.html not found at ${webHtmlPath}`);
        }
        return;
      }

      // 2. SSE Stream for real-time Breakpoint & Trace monitoring
      if (req.method === 'GET' && routePath === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        sseClients.add(res);
        res.write(
          `data: ${JSON.stringify({
            type: 'state_update',
            isRunning: isRunningPipeline,
            activeBreakpoint: engine.getActiveBreakpoint(),
            lastRun: lastRunSummary,
            progress: engine.progress.getState(),
            gateRuns: gateRuns.slice(0, 12),
            activeProfileId: detectActiveProfileId(),
          })}\n\n`
        );
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      // 3. List all presets
      if (req.method === 'GET' && routePath === '/presets') {
        const items = store.listAll();
        sendJson(res, 200, { items, activeProfileId: detectActiveProfileId() });
        return;
      }

      // 4. Save / update a preset (from visual editor OR raw YAML)
      if (req.method === 'POST' && routePath === '/presets') {
        const body = await readJsonBody<{ preset?: unknown; yaml?: string }>(req);
        const saved = store.savePreset(body);
        broadcastState();
        sendJson(res, 200, { saved, items: store.listAll(), activeProfileId: detectActiveProfileId() });
        return;
      }

      // 5. Delete a preset
      if (req.method === 'DELETE' && routePath.startsWith('/presets/')) {
        const ns = decodeURIComponent(routePath.slice('/presets/'.length));
        const deleted = store.deletePreset(ns);
        broadcastState();
        sendJson(res, 200, { deleted, items: store.listAll(), activeProfileId: detectActiveProfileId() });
        return;
      }

      // 5b. One-Click Cartridge Profiles (`/profiles` & `/profiles/apply`)
      if (req.method === 'GET' && routePath === '/profiles') {
        sendJson(res, 200, {
          profiles: CARTRIDGE_PROFILES,
          activeProfileId: detectActiveProfileId(),
        });
        return;
      }
      if (req.method === 'POST' && routePath === '/profiles/apply') {
        const body = await readJsonBody<{ profileId?: string }>(req);
        const prof = CARTRIDGE_PROFILES.find((p) => p.id === body.profileId);
        if (!prof) {
          sendJson(res, 400, { error: `Unknown profileId: ${String(body.profileId)}` });
          return;
        }
        const enableSet = new Set(prof.enabledNamespaces);
        for (const item of store.listAll()) {
          const shouldEnable = enableSet.has(item.preset.namespace);
          if (item.preset.enabled !== shouldEnable) {
            store.savePreset({ preset: { ...item.preset, enabled: shouldEnable } });
          }
        }
        broadcastState();
        sendJson(res, 200, {
          ok: true,
          applied: prof.id,
          activeProfileId: detectActiveProfileId(),
          items: store.listAll(),
        });
        return;
      }

      // 5c. Multimodal Visual & Contract Gate Gallery (`/gate-runs` & `/screenshot?id=...`)
      if (req.method === 'GET' && routePath === '/gate-runs') {
        sendJson(res, 200, { gateRuns });
        return;
      }
      if (req.method === 'GET' && routePath === '/screenshot') {
        const shotId = url.searchParams.get('id') || '';
        const filePath = screenshotPaths.get(shotId);
        if (!filePath || !fs.existsSync(filePath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Screenshot not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const mime =
          ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.webp'
              ? 'image/webp'
              : 'image/png';
        const buf = fs.readFileSync(filePath);
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(buf);
        return;
      }

      // 6. Convert between YAML and JSON in memory (for instant bidirectional UI tab switching)
      if (req.method === 'POST' && routePath === '/codec') {
        const body = await readJsonBody<{ preset?: unknown; yaml?: string }>(req);
        if (typeof body.yaml === 'string') {
          const preset = parsePresetContent(body.yaml);
          sendJson(res, 200, { preset, yaml: presetToYaml(preset) });
        } else if (body.preset) {
          const preset = validatePreset(body.preset);
          sendJson(res, 200, { preset, yaml: presetToYaml(preset) });
        } else {
          sendJson(res, 400, { error: 'Missing preset or yaml' });
        }
        return;
      }

      // 7. Get current runtime state
      if (req.method === 'GET' && routePath === '/state') {
        const allPresets = store.getPresets();
        const sessionId = url.searchParams.get('sessionId') || undefined;
        sendJson(res, 200, {
          isRunning: isRunningPipeline,
          activeBreakpoint: engine.getActiveBreakpoint(),
          lastRun: lastRunSummary,
          vaultEntries: engine.vault.listAll(),
          progress: engine.progress.getState(sessionId),
          gateRuns: gateRuns.slice(0, 12),
          activeProfileId: detectActiveProfileId(),
          enabledPresetCount: allPresets.filter((p) => p.enabled).length,
          totalPresetCount: allPresets.length,
        });
        return;
      }

      // 7a. Parallel Progress Narrator & Interactive Work-in-Progress Q&A
      if (req.method === 'GET' && routePath === '/progress') {
        const sessionId = url.searchParams.get('sessionId') || undefined;
        sendJson(res, 200, { progress: engine.progress.getState(sessionId) });
        return;
      }
      if (req.method === 'POST' && (routePath === '/ask' || routePath === '/progress/ask')) {
        const body = await readJsonBody<{ question?: string; sessionId?: string }>(req);
        const qaEntry = await askProgressQuestion(
          body.question || '现在做到哪一步了？',
          body.sessionId
        );
        sendJson(res, 200, {
          ok: true,
          qaEntry,
          progress: engine.progress.getState(body.sessionId),
        });
        return;
      }

      // 7b. Reversible Compression Vault inspection & expansion (`loom_expand`)
      if (req.method === 'GET' && routePath === '/vault') {
        sendJson(res, 200, { entries: engine.vault.listAll() });
        return;
      }
      if (req.method === 'POST' && routePath === '/vault/expand') {
        const body = await readJsonBody<{
          ref: string;
          grep?: string;
          startLine?: number;
          endLine?: number;
        }>(req);
        const result = engine.vault.expand({
          ref: body.ref || '',
          grep: body.grep,
          startLine: body.startLine,
          endLine: body.endLine,
        });
        broadcastState();
        sendJson(res, 200, { result, entries: engine.vault.listAll() });
        return;
      }

      // 8. Resolve active human-in-the-loop breakpoint
      if (req.method === 'POST' && routePath === '/breakpoint/resolve') {
        const body = await readJsonBody<{
          action: 'resume' | 'abort';
          editedVariables?: Record<string, string>;
          editedSystemPrompt?: string;
        }>(req);
        const ok = engine.resolveBreakpoint({
          action: body.action || 'resume',
          editedVariables: body.editedVariables,
          editedSystemPrompt: body.editedSystemPrompt,
        });
        sendJson(res, 200, { resolved: ok });
        return;
      }

      // 9. Configure LLM API key / endpoint for AuxModel
      if (req.method === 'POST' && routePath === '/config/llm') {
        const body = await readJsonBody<{ apiKey?: string; baseUrl?: string }>(req);
        engine.setLLMCaller(createDefaultLLMCaller(body));
        sendJson(res, 200, { ok: true });
        return;
      }

      // 10. Trigger Dry-Run / Pipeline Simulation (supports optional multi-turn sessionId)
      if (req.method === 'POST' && routePath === '/simulate') {
        const body = await readJsonBody<{
          userInput: string;
          simulatedToolOutput?: string;
          simulatedToolName?: string;
          enableBreakpoints?: boolean;
          sessionId?: string;
          resetSession?: boolean;
        }>(req);

        setRunningState(true);

        try {
          let turnIndex = 1;
          let sessionStore: Record<string, string> | undefined;
          let sessionFilesTouched = '';
          if (body.sessionId) {
            if (body.resetSession) {
              simSessions.set(body.sessionId, {
                turnIndex: 1,
                sessionStore: {},
                touchedFiles: new Set<string>(),
              });
            } else if (!simSessions.has(body.sessionId)) {
              const diskRec = loadPersistedSessionBlackboard(body.sessionId);
              simSessions.set(body.sessionId, {
                turnIndex: diskRec ? Math.max(1, diskRec.turnCount + 1) : 1,
                sessionStore: diskRec ? { ...diskRec.sessionStore } : {},
                touchedFiles: new Set<string>(diskRec?.sessionTouchedFiles || []),
              });
            } else {
              const s = simSessions.get(body.sessionId)!;
              s.turnIndex += 1;
            }
            const s = simSessions.get(body.sessionId)!;
            turnIndex = s.turnIndex;
            sessionStore = s.sessionStore;
            sessionFilesTouched = [...s.touchedFiles].join(', ');
          }

          const presets = store.getPresets();
          const summary = await engine.runFullTurnSimulation(presets, {
            userInput:
              body.userInput ||
              '测试挂了，帮我看看报错日志并修复（附密钥 sk-live-9876543210abcdef）',
            simulatedToolOutput: body.simulatedToolOutput,
            simulatedToolName: body.simulatedToolName,
            enableBreakpoints: body.enableBreakpoints ?? true,
            turnIndex,
            sessionStore,
            sessionFilesTouched,
          });
          if (body.sessionId && sessionStore) {
            savePersistedSessionBlackboard({
              sessionId: body.sessionId,
              turnCount: turnIndex,
              sessionStore,
              sessionTouchedFiles: simSessions.get(body.sessionId)?.touchedFiles || [],
            });
          }
          recordExternalRun(summary);
          sendJson(res, 200, { summary, turnIndex, sessionStore });
        } catch (err) {
          setRunningState(false);
          throw err;
        }
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${req.method} ${rawPath}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: message });
    }
  };

  return {
    handler,
    store,
    engine,
    recordExternalRun,
    recordGateRun,
    getGateRuns: () => gateRuns,
    setRunningState,
    askProgressQuestion,
    getProgressState: (sessionId?: string) => engine.progress.getState(sessionId),
    getLastRun: () => lastRunSummary,
  };
}

export function startStudioServer(options?: StudioServerOptions) {
  const port = options?.port ?? 4399;
  const controller = createLoomController(options);
  const server = http.createServer(controller.handler);
  server.listen(port);
  return {
    server,
    port,
    store: controller.store,
    engine: controller.engine,
    controller,
  };
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? (JSON.parse(raw) as T) : ({} as T));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}
