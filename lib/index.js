import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TurnBlackboard, getPersistedSessionFilePath, isConversationalOrReadOnlyIntent, isPassingTestExecution, loadPersistedSessionBlackboard, savePersistedSessionBlackboard } from './engine/blackboard.js';
import { LoomPipelineEngine } from './engine/pipeline.js';
import { createDefaultLLMCaller, extractScreenshotAttachmentsFromText } from './engine/operators/aux-model.js';
import { computeContextTelemetry } from './engine/vault.js';
import { PresetStore } from './server/preset-store.js';
import { createLoomController, startStudioServer } from './server/studio-server.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const name = 'dsh-loom';
export const inject = [
    'systemPrompt',
    'tools'
];
export function deepFreeze(value) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        if (Array.isArray(value)) {
            for(let i = 0; i < value.length; i++){
                deepFreeze(value[i]);
            }
        } else {
            for (const key of Object.keys(value)){
                deepFreeze(value[key]);
            }
        }
    }
    return value;
}
function sanitizeBracesForDsh(text) {
    return text.replace(/\{\{/g, '{\u200b{').replace(/\}\}/g, '}\u200b}');
}
const MOUNTED = Symbol.for('dsh-web.mounted-plugins');
function mountedSet() {
    const g = globalThis;
    return g[MOUNTED] ??= new Set();
}
function mountOnce(packageName, fn) {
    return (...args)=>{
        const mounted = mountedSet();
        const hasEffect = typeof args[0]?.effect === 'function';
        if (hasEffect && mounted.has(packageName)) return;
        if (hasEffect) {
            mounted.add(packageName);
            args[0].effect(()=>()=>{
                    mounted.delete(packageName);
                });
        }
        return fn(...args);
    };
}
function safeGetService(ctx, serviceName) {
    if (!ctx) return undefined;
    if (typeof ctx.get === 'function') {
        try {
            const svc = ctx.get(serviceName);
            if (svc !== undefined) return svc;
        } catch  {}
    }
    try {
        return ctx[serviceName];
    } catch  {
        return undefined;
    }
}
function applyImpl(ctx, config = {}) {
    const presetsDir = config.presetsDir ?? path.resolve(__dirname, '../presets');
    const webHtmlPath = path.resolve(__dirname, '../web/index.html');
    const store = new PresetStore(presetsDir);
    const fallbackCaller = createDefaultLLMCaller({
        apiKey: config.auxApiKey,
        baseUrl: config.auxBaseUrl,
        resolveDynamicCredentials: async ()=>{
            try {
                const credentials = safeGetService(ctx, 'credentials');
                const settings = safeGetService(ctx, 'settings');
                if (!credentials) return undefined;
                const deepseekNs = settings?.get?.('llm-deepseek');
                const envRef = deepseekNs?.apiKeyEnv || 'DEEPSEEK_API_KEY';
                const resolved = await credentials.resolve?.(envRef);
                if (resolved?.value) {
                    return {
                        apiKey: resolved.value,
                        baseUrl: deepseekNs?.baseURL || 'https://api.deepseek.com/v1'
                    };
                }
            } catch  {}
            return undefined;
        }
    });
    const savedImageAttachmentCache = new Map();
    const admitLocalScreenshotBlock = async (filePath)=>{
        const attachmentsSvc = safeGetService(ctx, 'attachments');
        if (typeof attachmentsSvc?.saveImage !== 'function') return null;
        try {
            const st = fs.statSync(filePath);
            if (!st.isFile() || st.size <= 0 || st.size > 18 * 1024 * 1024) return null;
            const cacheKey = `${filePath}::${st.size}::${st.mtimeMs}`;
            if (savedImageAttachmentCache.has(cacheKey)) {
                return savedImageAttachmentCache.get(cacheKey);
            }
            const ext = path.extname(filePath).toLowerCase();
            const mediaType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/png';
            const bytes = fs.readFileSync(filePath);
            const ref = await attachmentsSvc.saveImage({
                data: new Uint8Array(bytes),
                mediaType,
                name: path.basename(filePath)
            });
            if (!ref?.attachmentId) return null;
            const imageBlock = {
                type: 'image',
                attachment: {
                    attachmentId: ref.attachmentId,
                    mediaType: ref.mediaType,
                    bytes: ref.bytes,
                    width: ref.width,
                    height: ref.height,
                    ...ref.name === undefined ? {} : {
                        name: ref.name
                    },
                    ...ref.originalDimensions === undefined ? {} : {
                        originalDimensions: {
                            ...ref.originalDimensions
                        }
                    }
                }
            };
            savedImageAttachmentCache.set(cacheKey, imageBlock);
            return imageBlock;
        } catch  {
            return null;
        }
    };
    const engine = new LoomPipelineEngine(async (params)=>{
        const dshLlm = safeGetService(ctx, 'llm');
        if (typeof dshLlm?.stream === 'function') {
            try {
                let provider = '';
                let model = params.modelId || '';
                const isPeerReasonerAlias = model === 'peer-reasoner' || model === 'deepseek-reasoner';
                const defaultRoute1 = safeGetService(ctx, 'agentDefaultModel')?.currentSelection?.();
                if (model.includes('/')) {
                    const parts = model.split('/');
                    provider = parts[0];
                    model = parts.slice(1).join('/');
                } else if (defaultRoute1?.provider) {
                    provider = defaultRoute1.provider;
                    if (!model || model === 'deepseek-chat' || model === 'default' || isPeerReasonerAlias) {
                        model = defaultRoute1.model || 'deepseek-flash';
                    }
                }
                if (provider) {
                    const desiredEffort = params.reasoningEffort !== undefined ? params.reasoningEffort : isPeerReasonerAlias ? defaultRoute1?.reasoningEffort || 'high' : 'off';
                    const enableThinking = Boolean(desiredEffort && desiredEffort !== 'off');
                    const multimodalBlocks = [];
                    let attachedImagesCount = 0;
                    if (Array.isArray(params.imageAttachments) && params.imageAttachments.length > 0) {
                        for (const [idx, item] of params.imageAttachments.slice(0, 4).entries()){
                            const imgBlock = await admitLocalScreenshotBlock(item.filePath);
                            if (imgBlock) {
                                multimodalBlocks.push({
                                    type: 'text',
                                    text: `[RENDERED_SCREENSHOT #${idx + 1}: ${item.label || path.basename(item.filePath)}]`
                                });
                                multimodalBlocks.push(imgBlock);
                                attachedImagesCount += 1;
                            }
                        }
                    }
                    multimodalBlocks.push({
                        type: 'text',
                        text: params.userPrompt
                    });
                    const userMsg = deepFreeze(JSON.parse(JSON.stringify({
                        id: randomUUID(),
                        role: 'user',
                        content: multimodalBlocks,
                        source: {
                            kind: 'plugin:dsh-loom'
                        }
                    })));
                    const textOnlyFallbackMsg = attachedImagesCount > 0 ? deepFreeze({
                        id: randomUUID(),
                        role: 'user',
                        content: [
                            {
                                type: 'text',
                                text: params.userPrompt
                            }
                        ],
                        source: {
                            kind: 'plugin:dsh-loom'
                        }
                    }) : userMsg;
                    const streamWithEffort = async (effortVal, targetMsg)=>{
                        let textAcc = '';
                        for await (const chunk of dshLlm.stream({
                            provider,
                            model,
                            ...params.systemPrompt ? {
                                system: params.systemPrompt,
                                systemPrompt: params.systemPrompt
                            } : {},
                            ...effortVal !== undefined ? {
                                reasoningEffort: effortVal
                            } : {},
                            ...!enableThinking && params.temperature !== undefined ? {
                                temperature: params.temperature
                            } : {},
                            maxTokens: params.maxTokens,
                            messages: [
                                targetMsg
                            ]
                        })){
                            if (chunk?.type === 'text-delta') {
                                textAcc += chunk.delta ?? chunk.text ?? '';
                            }
                        }
                        return textAcc;
                    };
                    let outputText = '';
                    try {
                        outputText = await streamWithEffort(desiredEffort, userMsg);
                    } catch (streamErr) {
                        if (String(streamErr?.code || streamErr?.message || '').includes('UNSUPPORTED_REASONING_EFFORT')) {
                            outputText = await streamWithEffort(undefined, userMsg);
                        } else if (attachedImagesCount > 0) {
                            attachedImagesCount = 0;
                            outputText = await streamWithEffort(desiredEffort, textOnlyFallbackMsg);
                        } else {
                            throw streamErr;
                        }
                    }
                    if (!outputText && attachedImagesCount > 0) {
                        attachedImagesCount = 0;
                        outputText = await streamWithEffort(desiredEffort, textOnlyFallbackMsg);
                    }
                    return {
                        text: outputText,
                        mode: 'live_llm',
                        attachedImagesCount
                    };
                }
            } catch (err) {
                const errCode = String(err?.code || err?.message || '');
                if (!/NO_ADAPTER|INVALID_CREDENTIAL|not configured/i.test(errCode) && defaultRoute?.provider) {
                    return {
                        text: '',
                        mode: 'live_llm'
                    };
                }
            }
        }
        if (typeof dshLlm?.chat === 'function') {
            const messages = [];
            if (params.systemPrompt) {
                messages.push({
                    role: 'system',
                    content: params.systemPrompt
                });
            }
            messages.push({
                role: 'user',
                content: params.userPrompt
            });
            const res = await dshLlm.chat({
                model: params.modelId,
                messages,
                temperature: params.temperature,
                maxTokens: params.maxTokens
            });
            return {
                text: res.content,
                mode: 'live_llm'
            };
        }
        return fallbackCaller(params);
    });
    let activeTurnBlackboard = new TurnBlackboard();
    const sessionStateMap = new WeakMap();
    const sessionById = new Map();
    const defaultSessionState = {
        sessionId: 'default',
        blackboard: activeTurnBlackboard,
        sessionStore: {},
        sessionTouchedFiles: new Set(),
        turnCount: 0,
        lastTurnSignature: '',
        currentTurnStepIndex: 0,
        turnStopGateCount: 0,
        cachedSnapshotMsgId: randomUUID(),
        editedFiles: new Set(),
        turnStartWorkspaceSig: '',
        hadSyntaxErrorThisTurn: false
    };
    sessionById.set('default', defaultSessionState);
    const controller = createLoomController({
        presetsDir,
        webHtmlPath,
        store,
        engine,
        getActiveBlackboard: (sessionId)=>{
            if (sessionId && sessionById.has(sessionId)) {
                return sessionById.get(sessionId).blackboard;
            }
            return activeTurnBlackboard;
        }
    });
    const flushSessionToDisk = (st)=>{
        if (!st || st === defaultSessionState) return;
        savePersistedSessionBlackboard({
            sessionId: st.sessionId,
            turnCount: st.turnCount,
            sessionStore: st.sessionStore,
            sessionTouchedFiles: st.sessionTouchedFiles
        });
    };
    const getSessionState = (agentOrSession)=>{
        const keyObj = agentOrSession?.session ?? agentOrSession;
        if (!keyObj || typeof keyObj !== 'object') {
            return defaultSessionState;
        }
        let st = sessionStateMap.get(keyObj);
        if (!st) {
            const sid = String(keyObj?.id || keyObj?.header?.id || agentOrSession?.sessionId || agentOrSession?.id || `session_${randomUUID().slice(0, 8)}`);
            if (sessionById.has(sid) && sid !== 'default') {
                st = sessionById.get(sid);
                sessionStateMap.set(keyObj, st);
                return st;
            }
            const persisted = loadPersistedSessionBlackboard(sid);
            const sessionStore = persisted ? {
                ...persisted.sessionStore
            } : {};
            const sessionTouchedFiles = new Set(persisted ? persisted.sessionTouchedFiles : []);
            st = {
                sessionId: sid,
                blackboard: new TurnBlackboard({
                    sessionStore,
                    session_files_touched: [
                        ...sessionTouchedFiles
                    ].join(', ')
                }),
                sessionStore,
                sessionTouchedFiles,
                turnCount: persisted ? persisted.turnCount : 0,
                lastTurnSignature: '',
                currentTurnStepIndex: 0,
                turnStopGateCount: 0,
                cachedSnapshotMsgId: randomUUID(),
                editedFiles: new Set(),
                turnStartWorkspaceSig: '',
                hadSyntaxErrorThisTurn: false
            };
            sessionStateMap.set(keyObj, st);
            sessionById.set(sid, st);
        }
        return st;
    };
    const ACTIVE_LOOM = Symbol.for('dsh-loom.active-instance');
    const g = globalThis;
    g[ACTIVE_LOOM] = {
        controller,
        engine,
        getStaticSystemSections: ()=>activeTurnBlackboard.getStaticSystemSections()
    };
    const disposers = [];
    let webRouteRegistered = false;
    const tryRegisterWebRoute = (ws)=>{
        if (webRouteRegistered || typeof ws?.register !== 'function') return;
        try {
            const disposeRoute = ws.register({
                kind: 'prefix',
                path: '/api2/loom',
                handler: (req, res)=>{
                    const active = g[ACTIVE_LOOM]?.controller ?? controller;
                    return active.handler(req, res);
                }
            });
            if (typeof disposeRoute === 'function') {
                disposers.push(disposeRoute);
            }
            webRouteRegistered = true;
        } catch  {}
    };
    tryRegisterWebRoute(safeGetService(ctx, 'webServer'));
    if (!webRouteRegistered && typeof ctx?.inject === 'function') {
        try {
            ctx.inject([
                'webServer'
            ], (webCtx)=>{
                tryRegisterWebRoute(safeGetService(webCtx, 'webServer'));
            });
        } catch  {}
    }
    const systemPrompt = safeGetService(ctx, 'systemPrompt');
    if (typeof systemPrompt?.section === 'function') {
        try {
            const disposeSection = systemPrompt.section({
                name: 'dsh-loom:section',
                order: 450,
                text: ()=>{
                    const staticSection = g[ACTIVE_LOOM]?.getStaticSystemSections?.() ?? activeTurnBlackboard.getStaticSystemSections();
                    return sanitizeBracesForDsh(staticSection);
                }
            });
            if (typeof disposeSection === 'function') {
                disposers.push(disposeSection);
            }
        } catch  {}
    }
    const loomExpandToolDef = {
        name: 'loom_expand',
        description: 'Expand or search the lossless original tool output archived by DSH Loom under a `loom:ref#xxxx` handle. Call this tool whenever a compressed tool output summary is not detailed enough and you need to inspect specific line ranges or grep for keywords in the raw terminal/file log.',
        parameters: {
            ref: {
                type: 'string',
                required: true,
                description: 'The reversible compression handle, e.g. "loom:ref#a3f2" or "a3f2".'
            },
            grep: {
                type: 'string',
                description: 'Optional regex or keyword to filter lines in the original output (returns matching lines with +-2 lines of context).'
            },
            startLine: {
                type: 'integer',
                description: 'Optional 1-based start line number when slicing a line range (default: 1).'
            },
            endLine: {
                type: 'integer',
                description: 'Optional 1-based end line number when slicing a line range (default: startLine + 79).'
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    found: {
                        type: 'boolean',
                        required: true
                    },
                    text: {
                        type: 'string',
                        required: true
                    },
                    ref: {
                        type: 'string',
                        required: true
                    },
                    totalLines: {
                        type: 'integer',
                        required: true
                    },
                    returnedLines: {
                        type: 'integer',
                        required: true
                    }
                }
            },
            render: (_args, value)=>[
                    {
                        type: 'text',
                        text: value.text
                    }
                ]
        },
        async execute (args) {
            const activeEngine = g[ACTIVE_LOOM]?.engine ?? engine;
            const res = activeEngine.vault.expand(args);
            return {
                found: res.found,
                text: res.text,
                ref: res.ref,
                totalLines: res.totalLines,
                returnedLines: res.returnedLines
            };
        },
        presentCall: (args)=>({
                card: 'generic',
                title: `展开脱水原文 (${args.ref}${args.grep ? ` · grep: ${args.grep}` : ''})`,
                kind: 'read',
                rawInput: args
            })
    };
    let toolRegistered = false;
    const tryRegisterTool = (toolsService)=>{
        if (toolRegistered || typeof toolsService?.register !== 'function') return;
        try {
            const disposeTool = toolsService.register(loomExpandToolDef);
            if (typeof disposeTool === 'function') {
                disposers.push(disposeTool);
            }
            toolRegistered = true;
        } catch  {}
    };
    tryRegisterTool(safeGetService(ctx, 'tools'));
    if (!toolRegistered && typeof ctx?.inject === 'function') {
        try {
            ctx.inject([
                'tools'
            ], (toolsCtx)=>{
                tryRegisterTool(safeGetService(toolsCtx, 'tools'));
            });
        } catch  {}
    }
    if (typeof ctx?.effect === 'function') {
        ctx.effect(()=>()=>{
                for (const dispose of disposers.splice(0)){
                    try {
                        dispose();
                    } catch  {}
                }
            });
    }
    const resolveSessionWorkspace = async (agent, signal)=>{
        const workingDirSvc = safeGetService(ctx, 'workingDirectory');
        if (agent && typeof workingDirSvc?.ensure === 'function') {
            try {
                const ensured = await workingDirSvc.ensure(agent, signal);
                if (typeof ensured === 'string' && ensured.trim().length > 0) {
                    return ensured;
                }
            } catch  {}
        }
        if (typeof agent?.workspace === 'string' && agent.workspace.trim().length > 0) {
            return agent.workspace.trim();
        }
        return process.cwd();
    };
    const extractLatestSessionAssistantText = (session, extraToolArgs)=>{
        const parts = [];
        const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : Array.isArray(session?.events) ? session.events : [];
        for(let i = events.length - 1; i >= 0; i--){
            const ev = events[i];
            if (ev?.type === 'tool/call' && ev?.data?.arguments !== undefined) {
                parts.push(typeof ev.data.arguments === 'string' ? ev.data.arguments : JSON.stringify(ev.data.arguments));
            }
            if (ev?.type === 'assistant/message' && Array.isArray(ev?.data?.message?.content)) {
                for (const block of ev.data.message.content){
                    if (block?.type === 'text' && typeof block?.text === 'string') parts.push(block.text);
                    const tcInput = block?.input ?? block?.args ?? block?.arguments;
                    if (block?.type === 'tool-call' && tcInput !== undefined) {
                        parts.push(typeof tcInput === 'string' ? tcInput : JSON.stringify(tcInput));
                    }
                }
                break;
            }
        }
        if (extraToolArgs !== undefined) {
            parts.push(typeof extraToolArgs === 'string' ? extraToolArgs : JSON.stringify(extraToolArgs));
        }
        return parts.filter(Boolean).join('\n');
    };
    const normalizeFilePathKey = (p)=>p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const filePathMatches = (a, b)=>{
        if (!a || !b) return false;
        if (a === b) return true;
        return a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
    };
    const extractReadPathFromPreview = (txt)=>{
        const trimmed = txt.trimStart();
        if (!trimmed.startsWith('<path>')) return null;
        if (/^<path>[^\n]*<\/path>\s*<type>file<\/type>\s*<content>\s*(?:Created|Updated) file\s*<\/content>/i.test(trimmed)) {
            return null;
        }
        const m = trimmed.match(/^<path>([^<\r\n]+)(?:<\/path>)?/i);
        return m && m[1] ? normalizeFilePathKey(m[1]) : null;
    };
    const extractWriteEnvelopePathFromPreview = (txt)=>{
        const trimmed = txt.trimStart();
        const m = trimmed.match(/^<path>([^<\r\n]+)<\/path>\s*<type>file<\/type>\s*<content>\s*(?:Created|Updated) file\s*<\/content>/i);
        return m && m[1] ? normalizeFilePathKey(m[1]) : null;
    };
    const foldLiveSessionToolResults = (session, extraStaleFiles, priorTurnThreshold)=>{
        let foldedTokensSaved = 0;
        let foldedCharsSaved = 0;
        let foldedCount = 0;
        try {
            const rawNodes = session?.surface?.nodes ? [
                ...session.surface.nodes
            ] : [];
            if (rawNodes.length === 0 || typeof session?.append !== 'function') {
                return {
                    foldedTokensSaved,
                    foldedCharsSaved,
                    foldedCount
                };
            }
            const resolvedNodes = rawNodes.map((entry)=>{
                if (typeof entry === 'number' && typeof session?.eventAt === 'function') {
                    const ev = session.eventAt(entry);
                    return ev ? {
                        seq: entry,
                        event: ev
                    } : null;
                }
                if (entry && typeof entry === 'object' && entry.event) {
                    const seq = Number(entry.seq ?? entry.startSeq ?? entry.event?.seq ?? 0);
                    return {
                        ...entry,
                        seq
                    };
                }
                return null;
            }).filter(Boolean);
            const getPreviewText = (n)=>{
                const msg = n?.event?.data?.message;
                if (Array.isArray(msg?.content)) {
                    const b0 = msg.content[0];
                    if (typeof b0?.text === 'string') return b0.text;
                    if (b0?.type === 'tool-result' && Array.isArray(b0.content)) {
                        return b0.content.map((s)=>s?.text || '').join('\n');
                    }
                }
                return '';
            };
            const extractEditArgPath = (evData)=>{
                const tName = String(evData?.name || '').toLowerCase();
                if (![
                    'edit',
                    'write',
                    'replace_file_content',
                    'write_to_file'
                ].includes(tName)) {
                    return null;
                }
                let args = evData?.arguments ?? evData?.args ?? {};
                if (typeof args === 'string') {
                    try {
                        args = JSON.parse(args);
                    } catch  {
                        args = {};
                    }
                }
                const fp = args?.file_path || args?.path || args?.filePath || args?.targetFile;
                return typeof fp === 'string' && fp.trim() ? normalizeFilePathKey(fp) : null;
            };
            const readNodeSeqs = [];
            const editNodeSeqs = [];
            for (const n of resolvedNodes){
                const nSeq = Number(n.seq ?? 0);
                if (n?.event?.type === 'tool/call') {
                    const ep = extractEditArgPath(n.event.data);
                    if (ep) editNodeSeqs.push({
                        seq: nSeq,
                        file: ep
                    });
                    continue;
                }
                if (n?.event?.type !== 'tool/result') continue;
                const ep = extractEditArgPath(n.event.data);
                if (ep) editNodeSeqs.push({
                    seq: nSeq,
                    file: ep
                });
                const preview = getPreviewText(n);
                const p = extractReadPathFromPreview(preview);
                if (p) {
                    readNodeSeqs.push({
                        seq: nSeq,
                        file: p
                    });
                }
                const wp = extractWriteEnvelopePathFromPreview(preview);
                if (wp) {
                    editNodeSeqs.push({
                        seq: nSeq,
                        file: wp
                    });
                }
            }
            const allEvents = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : Array.isArray(session?.events) ? session.events : [];
            for (const ev of allEvents){
                if (ev?.type === 'tool/call' || ev?.type === 'tool/result') {
                    const ep = extractEditArgPath(ev?.data);
                    if (ep) {
                        editNodeSeqs.push({
                            seq: Number(ev.seq ?? 0),
                            file: ep
                        });
                    }
                }
            }
            const extraStaleList = extraStaleFiles ? [
                ...extraStaleFiles
            ].map((f)=>normalizeFilePathKey(f)).filter(Boolean) : [];
            const isAuthenticLiveV4Session = Boolean(session?.header);
            const isReadNodeSuperseded = (nodeSeq, previewText)=>{
                const readPath = extractReadPathFromPreview(previewText);
                if (!readPath) return false;
                if (readNodeSeqs.some((r)=>r.seq > nodeSeq && filePathMatches(readPath, r.file))) {
                    return true;
                }
                if (editNodeSeqs.some((e)=>e.seq > nodeSeq && filePathMatches(readPath, e.file))) {
                    return true;
                }
                if (extraStaleList.some((ef)=>filePathMatches(readPath, ef))) {
                    return true;
                }
                return false;
            };
            const toolNodes = resolvedNodes.filter((n)=>{
                if (n?.event?.type !== 'tool/result') return false;
                const msg = n?.event?.data?.message;
                if (Array.isArray(msg?.content) && msg.content.some((b)=>b?.type === 'image' || b?.type === 'tool-result' && Array.isArray(b.content) && b.content.some((sub)=>sub?.type === 'image'))) {
                    return false;
                }
                const previewText = getPreviewText(n);
                if (previewText.includes('<subagent_verification_report')) {
                    return false;
                }
                const nodeTurn = typeof n?.event?.data?.turn === 'number' ? n.event.data.turn : undefined;
                const isFromPriorTurn = typeof priorTurnThreshold === 'number' && typeof nodeTurn === 'number' && nodeTurn < priorTurnThreshold;
                if (!isFromPriorTurn && previewText.trimStart().startsWith('<path>') && previewText.length < 6000 && !isReadNodeSuperseded(Number(n.seq ?? 0), previewText)) {
                    return false;
                }
                return true;
            });
            const keepRecentTools = 1;
            if (toolNodes.length <= keepRecentTools && typeof priorTurnThreshold !== 'number') {
                return {
                    foldedTokensSaved,
                    foldedCharsSaved,
                    foldedCount
                };
            }
            const latestStep = toolNodes[toolNodes.length - 1]?.event?.data?.step;
            const nodesToFold = typeof priorTurnThreshold === 'number' ? toolNodes.filter((n)=>{
                const t = n?.event?.data?.turn;
                if (typeof t === 'number' && t < priorTurnThreshold) return true;
                return typeof latestStep === 'number' && typeof n?.event?.data?.step === 'number' && n.event.data.step < latestStep - 1;
            }) : typeof latestStep === 'number' ? toolNodes.filter((n)=>typeof n?.event?.data?.step === 'number' && n.event.data.step < latestStep - 1) : toolNodes.slice(0, toolNodes.length - keepRecentTools);
            for (const node of nodesToFold){
                const msg = node?.event?.data?.message;
                if (!msg) continue;
                const v4ToolName = String(node?.event?.data?.name || msg?.name || msg?.toolName || msg?.source?.callId || 'tool');
                const msgForFold = msg.name ? msg : {
                    ...msg,
                    name: v4ToolName
                };
                const previewText = getPreviewText(node);
                const supersededSet = new Set();
                const readPath = extractReadPathFromPreview(previewText);
                const nodeTurnVal = node?.event?.data?.turn;
                const isPriorTurnNode = typeof priorTurnThreshold === 'number' && typeof nodeTurnVal === 'number' && nodeTurnVal < priorTurnThreshold;
                if (readPath && (isPriorTurnNode || isReadNodeSuperseded(Number(node.seq ?? 0), previewText))) {
                    supersededSet.add(readPath);
                }
                const minChars = isPriorTurnNode ? 900 : isAuthenticLiveV4Session ? supersededSet.size > 0 ? 2400 : 4096 : supersededSet.size > 0 ? 260 : 850;
                const foldRes = engine.vault.foldSlidingWindowMessages([
                    msgForFold
                ], {
                    keepRecentTools: 0,
                    minCharsToFold: minChars,
                    staleFilePaths: supersededSet
                });
                if (foldRes.foldedCount > 0) {
                    const foldedMsg = {
                        ...msg,
                        content: foldRes.messages[0].content
                    };
                    session.append('tool/result', {
                        ...node.event.data,
                        message: deepFreeze(JSON.parse(JSON.stringify(foldedMsg)))
                    }, {
                        surfaceOp: {
                            op: 'replace',
                            startSeq: node.seq,
                            endSeq: node.seq
                        },
                        sourceEventSeqs: [
                            node.seq
                        ]
                    });
                    foldedTokensSaved += foldRes.foldedTokensSaved;
                    foldedCharsSaved += foldRes.foldedCharsSaved;
                    foldedCount += foldRes.foldedCount;
                }
            }
        } catch  {}
        return {
            foldedTokensSaved,
            foldedCharsSaved,
            foldedCount
        };
    };
    if (typeof ctx?.on === 'function') {
        ctx.on('agent/pre-step', async (payload, next)=>{
            if (typeof next === 'function' && Array.isArray(payload?.messages)) {
                const decision = await next();
                if (!decision || decision.kind !== 'enter') {
                    return decision;
                }
                const sessionState = getSessionState(payload?.agent);
                const hasLiveSession = Boolean(payload?.agent?.session);
                const incomingMessages = Array.isArray(decision.messages) ? [
                    ...decision.messages
                ] : [
                    ...payload.messages
                ];
                const isLoomSnapshotMsg = (msg)=>msg?.source?.kind === 'plugin:dsh-loom' || Array.isArray(msg?.content) && msg.content.some((b)=>typeof b?.text === 'string' && b.text.includes('[DSH Loom · 提花织机 Active Context]'));
                let lastGenuineUserIdx = -1;
                for(let i = 0; i < incomingMessages.length; i++){
                    const msg = incomingMessages[i];
                    if (isLoomSnapshotMsg(msg)) continue;
                    const isPluginSnapshot = typeof msg?.source?.kind === 'string' && msg.source.kind !== 'user';
                    const isToolWrapper = msg?.role === 'tool' || msg?.source?.kind === 'tool' || Array.isArray(msg?.content) && msg.content.some((b)=>b?.type === 'tool-result');
                    if (msg?.role === 'user' && !isToolWrapper && !isPluginSnapshot) {
                        lastGenuineUserIdx = i;
                    }
                }
                const userTexts = [];
                let lastUserMsgId = '';
                let latestToolIdx = -1;
                let rawToolOutput = '';
                let rawToolName = '';
                let lastAssistantText = '';
                let hasExistingSnapshotInMessages = false;
                let hasAssistantAfterUser = false;
                const scanStartIdx = lastGenuineUserIdx !== -1 ? lastGenuineUserIdx : 0;
                for(let i = scanStartIdx; i < incomingMessages.length; i++){
                    const msg = incomingMessages[i];
                    if (isLoomSnapshotMsg(msg)) {
                        hasExistingSnapshotInMessages = true;
                        continue;
                    }
                    if (i === lastGenuineUserIdx && msg?.role === 'user' && Array.isArray(msg.content)) {
                        lastUserMsgId = String(msg.id || i);
                        for (const block of msg.content){
                            if (block?.type === 'text' && typeof block.text === 'string') {
                                userTexts.push(block.text);
                            }
                        }
                    } else if (msg?.role === 'assistant') {
                        hasAssistantAfterUser = true;
                        if (typeof msg.content === 'string') {
                            lastAssistantText = msg.content;
                        } else if (Array.isArray(msg.content)) {
                            lastAssistantText = msg.content.map((b)=>b?.type === 'text' && typeof b?.text === 'string' ? b.text : '').filter(Boolean).join('\n');
                        }
                    } else if (msg?.role === 'tool' || msg?.source?.kind === 'tool') {
                        latestToolIdx = i;
                        rawToolName = String(msg.name || msg.toolName || msg?.source?.callId || 'tool');
                        if (typeof msg.content === 'string') {
                            rawToolOutput = msg.content;
                        } else if (Array.isArray(msg.content)) {
                            rawToolOutput = msg.content.map((b)=>{
                                if (typeof b?.text === 'string') return b.text;
                                if (typeof b?.content === 'string') return b.content;
                                if (b?.type === 'tool-result' && Array.isArray(b.content)) {
                                    return b.content.map((s)=>typeof s?.text === 'string' ? s.text : '').join('\n');
                                }
                                return '';
                            }).filter(Boolean).join('\n');
                        }
                    }
                }
                if (hasLiveSession && (lastGenuineUserIdx === -1 || hasExistingSnapshotInMessages || latestToolIdx !== -1 || hasAssistantAfterUser)) {
                    return decision;
                }
                const workspace = await resolveSessionWorkspace(payload?.agent, payload?.signal);
                const rawUserInput = userTexts.join('\n').trim();
                const isPureCasualChatNoRepoRef = latestToolIdx === -1 && rawUserInput.length > 0 && isConversationalOrReadOnlyIntent(rawUserInput) && !/(?:\.(?:html?|jsx|tsx|vue|svelte|css|scss|py|ts|js|mjs|cjs|go|rs|sql|json|yaml|yml|md|sh|zsh)\b|当前目录|工作区|这个项目|代码|文件|仓库|函数|模块|报错|异常|日志|\b(?:repo|repository|workspace|file|codebase|function|class|error|bug|stacktrace|git\s+(?:log|status|diff|show|blame)|src\/|lib\/|presets\/)\b)/i.test(rawUserInput) && !/sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}/.test(rawUserInput);
                if (isPureCasualChatNoRepoRef) {
                    sessionState.editedFiles.clear();
                    sessionState.hadSyntaxErrorThisTurn = false;
                    sessionState.turnStartWorkspaceSig = sessionState.blackboard.computeWorkspaceStateSignature(workspace);
                    return decision;
                }
                const turnSig = `${lastUserMsgId}::${rawUserInput}`;
                const isNewTurn = turnSig !== sessionState.lastTurnSignature || latestToolIdx === -1;
                if (isNewTurn) {
                    const isStatelessDefault = sessionState === defaultSessionState;
                    if (isStatelessDefault && (!payload?.turn || payload.turn === 1)) {
                        sessionState.sessionStore = {};
                        sessionState.sessionTouchedFiles.clear();
                        sessionState.turnCount = 1;
                    } else {
                        sessionState.turnCount = typeof payload?.turn === 'number' && payload.turn > sessionState.turnCount ? payload.turn : sessionState.turnCount + 1;
                    }
                    if (sessionState.blackboard?.state?.sys?.files_touched) {
                        for (const f of sessionState.blackboard.state.sys.files_touched.split(',')){
                            const clean = f.trim();
                            if (clean) sessionState.sessionTouchedFiles.add(clean);
                        }
                    }
                    sessionState.lastTurnSignature = turnSig;
                    sessionState.currentTurnStepIndex = 0;
                    sessionState.turnStopGateCount = 0;
                    sessionState.cachedSnapshotMsgId = randomUUID();
                    sessionState.editedFiles.clear();
                    sessionState.hadSyntaxErrorThisTurn = false;
                    sessionState.blackboard = new TurnBlackboard({
                        user_input: rawUserInput,
                        last_assistant_text: lastAssistantText,
                        step_index: '0',
                        turn_index: String(sessionState.turnCount),
                        session_files_touched: [
                            ...sessionState.sessionTouchedFiles
                        ].join(', '),
                        workspace,
                        sessionStore: sessionState.sessionStore
                    });
                    sessionState.turnStartWorkspaceSig = sessionState.blackboard.computeWorkspaceStateSignature(workspace);
                    engine.progress.resetTurn(rawUserInput, sessionState.sessionId);
                } else {
                    sessionState.currentTurnStepIndex += 1;
                    sessionState.blackboard.state.sys.workspace = workspace;
                    sessionState.blackboard.advanceStep(sessionState.currentTurnStepIndex, {
                        name: rawToolName,
                        output: rawToolOutput,
                        assistantText: lastAssistantText
                    });
                }
                activeTurnBlackboard = sessionState.blackboard;
                controller.setRunningState(true);
                const presets = store.getPresets();
                const combinedTraces = [];
                if (latestToolIdx !== -1 && rawToolOutput.length > 0) {
                    const toolStageRes = await engine.runStage('post-tool', presets, sessionState.blackboard, {
                        enableBreakpoints: config.enableBreakpoints ?? false
                    });
                    combinedTraces.push(...toolStageRes.traces);
                }
                const preStageRes = await engine.runStage('pre-step', presets, sessionState.blackboard, {
                    enableBreakpoints: config.enableBreakpoints ?? false
                });
                combinedTraces.push(...preStageRes.traces);
                flushSessionToDisk(sessionState);
                engine.progress.recordStepProgress({
                    sessionId: sessionState.sessionId,
                    stepIndex: sessionState.currentTurnStepIndex,
                    phase: sessionState.blackboard.state.sys.phase,
                    toolName: rawToolName || 'pre-step',
                    toolOutputPreview: rawToolOutput,
                    blackboard: sessionState.blackboard,
                    llmCaller: engine.getLLMCaller()
                });
                const transformedUserInput = sessionState.blackboard.state.sys.user_input;
                const transformedToolOutput = sessionState.blackboard.state.sys.last_tool_output;
                const promptContextSnapshot = sessionState.blackboard.getPromptContextSnapshot();
                const assembledContext = sessionState.blackboard.getAssembledSystemPrompt();
                const slidingFold = engine.vault.foldSlidingWindowMessages(incomingMessages, {
                    keepRecentTools: 1,
                    minCharsToFold: 180,
                    staleFilePaths: sessionState.editedFiles
                });
                const liveFold = hasLiveSession ? foldLiveSessionToolResults(payload.agent.session, sessionState.editedFiles, isNewTurn && sessionState.turnCount >= 2 ? sessionState.turnCount : undefined) : {
                    foldedTokensSaved: 0,
                    foldedCharsSaved: 0,
                    foldedCount: 0
                };
                const updatedMessages = slidingFold.messages.map((msg, idx)=>{
                    if (idx === lastGenuineUserIdx && msg?.role === 'user' && msg?.source?.kind === 'user' && transformedUserInput !== rawUserInput) {
                        return deepFreeze({
                            ...msg,
                            content: [
                                {
                                    type: 'text',
                                    text: transformedUserInput
                                }
                            ]
                        });
                    }
                    if (idx === latestToolIdx && msg?.role === 'tool' && transformedToolOutput !== rawToolOutput) {
                        const updatedContent = Array.isArray(msg.content) ? [
                            {
                                type: 'text',
                                text: transformedToolOutput
                            }
                        ] : transformedToolOutput;
                        return deepFreeze({
                            ...msg,
                            content: updatedContent
                        });
                    }
                    return deepFreeze(msg);
                });
                const vaultEntry = sessionState.blackboard.state.sys.last_tool_ref ? engine.vault.get(sessionState.blackboard.state.sys.last_tool_ref) : undefined;
                const telemetry = computeContextTelemetry({
                    staticSystemPrompt: sessionState.blackboard.getStaticSystemSections(),
                    promptContextSnapshot,
                    initialUserInput: rawUserInput,
                    finalUserInput: transformedUserInput,
                    initialToolOutput: rawToolOutput || undefined,
                    finalToolOutput: vaultEntry?.distilledText || transformedToolOutput || undefined,
                    vaultRef: sessionState.blackboard.state.sys.last_tool_ref || undefined,
                    stepIndex: sessionState.currentTurnStepIndex,
                    windowFoldedTokens: slidingFold.foldedTokensSaved + liveFold.foldedTokensSaved,
                    windowFoldedChars: slidingFold.foldedCharsSaved + liveFold.foldedCharsSaved,
                    windowFoldedCount: slidingFold.foldedCount + liveFold.foldedCount
                });
                if (promptContextSnapshot.trim().length > 0) {
                    const rawSnapshotMsg = JSON.parse(JSON.stringify({
                        id: sessionState.cachedSnapshotMsgId,
                        role: 'user',
                        content: [
                            {
                                type: 'text',
                                text: `<system-reminder>\n[DSH Loom · 提花织机 Active Context]\n${promptContextSnapshot}\n</system-reminder>`
                            }
                        ],
                        source: {
                            kind: 'plugin:dsh-loom',
                            form: 'snapshot',
                            turn: typeof payload.turn === 'number' ? payload.turn : 1,
                            sections: [
                                {
                                    name: 'dsh-loom',
                                    text: promptContextSnapshot
                                }
                            ],
                            loomSummary: {
                                stepIndex: sessionState.currentTurnStepIndex,
                                turnIndex: sessionState.turnCount,
                                archetype: sessionState.blackboard.state.session.archetype || '',
                                pivotKind: sessionState.blackboard.state.sys.pivot_kind || '',
                                persistedSession: Boolean(getPersistedSessionFilePath(sessionState.sessionId)),
                                traces: combinedTraces.map((t)=>({
                                        presetName: t.presetName,
                                        nodeName: t.nodeName,
                                        nodeType: t.nodeType,
                                        stage: t.stage,
                                        status: t.status,
                                        durationMs: t.durationMs,
                                        summary: t.summary
                                    })),
                                telemetry,
                                progress: engine.progress.getState(sessionState.sessionId)
                            }
                        }
                    }));
                    const snapshotMsg = deepFreeze(rawSnapshotMsg);
                    if (hasLiveSession) {
                        updatedMessages.push(snapshotMsg);
                    } else {
                        updatedMessages.unshift(snapshotMsg);
                    }
                }
                const nowIso = new Date().toISOString();
                controller.recordExternalRun({
                    runId: `dsh_turn_${Date.now()}_step_${sessionState.currentTurnStepIndex}`,
                    startedAt: nowIso,
                    completedAt: nowIso,
                    aborted: false,
                    initialUserInput: rawUserInput,
                    finalUserInput: transformedUserInput,
                    initialToolOutput: rawToolOutput || undefined,
                    finalToolOutput: transformedToolOutput || undefined,
                    finalSystemPrompt: assembledContext,
                    finalAssistantResponse: `（已在 DeepSeek Harness 第 ${sessionState.currentTurnStepIndex} 步完成织入，主模型正在生成...）`,
                    initialAssistantResponse: '',
                    finalVariables: sessionState.blackboard.getFlatVariables(),
                    traces: combinedTraces,
                    telemetry
                });
                if (process.env.LOOM_TRACE_LOG) {
                    try {
                        const auxRan = preStageRes.traces.filter((t)=>t.nodeType === 'aux_model' && t.status === 'executed');
                        fs.appendFileSync(process.env.LOOM_TRACE_LOG, JSON.stringify({
                            ts: nowIso,
                            event: 'pre-step',
                            sessionId: sessionState.sessionId,
                            turnIndex: sessionState.turnCount,
                            stepIndex: sessionState.currentTurnStepIndex,
                            workspaceMode: sessionState.blackboard.state.sys.workspace_mode,
                            isFrontendTask: sessionState.blackboard.state.sys.is_frontend_task,
                            archetype: sessionState.blackboard.state.session.archetype || '',
                            pivotKind: sessionState.blackboard.state.sys.pivot_kind || '',
                            aestheticVisionChars: (sessionState.blackboard.state.session.aesthetic_vision || '').length,
                            preAuxExecutedCount: auxRan.length,
                            preAuxTotalMs: auxRan.reduce((acc, t)=>acc + (t.durationMs || 0), 0),
                            preAuxNodes: auxRan.map((t)=>({
                                    id: `${t.presetNamespace}:${t.nodeId}`,
                                    ms: t.durationMs
                                })),
                            foldedCount: slidingFold.foldedCount + liveFold.foldedCount,
                            foldedTokensSaved: slidingFold.foldedTokensSaved + liveFold.foldedTokensSaved,
                            savedTokens: telemetry.savedTokens,
                            savedPercent: telemetry.savedPercent,
                            cacheHitPercent: telemetry.cacheHitPercent
                        }) + '\n', 'utf8');
                    } catch  {}
                }
                return {
                    ...decision,
                    messages: updatedMessages
                };
            }
            if (payload && typeof payload === 'object') {
                const userText = typeof payload.userInput === 'string' ? payload.userInput : '';
                activeTurnBlackboard = new TurnBlackboard({
                    user_input: userText,
                    workspace: typeof payload.workspace === 'string' ? payload.workspace : process.cwd()
                });
                defaultSessionState.blackboard = activeTurnBlackboard;
                const presets = store.getPresets();
                await engine.runStage('pre-step', presets, activeTurnBlackboard, {
                    enableBreakpoints: config.enableBreakpoints ?? true
                });
                payload.userInput = activeTurnBlackboard.state.sys.user_input;
                payload.loomSystemPrompt = activeTurnBlackboard.getAssembledSystemPrompt();
            }
        });
        ctx.on('tools/post-execute', async (execOrToolCtx, result, next)=>{
            if (typeof next === 'function') {
                const decision = await next();
                if (!decision || decision.kind !== 'accept') {
                    return decision;
                }
                const sessionState = getSessionState(execOrToolCtx?.agent);
                const rawToolName = String(execOrToolCtx?.name || execOrToolCtx?.toolName || execOrToolCtx?.tool?.name || execOrToolCtx?.call?.name || 'tool');
                const lowerToolName = rawToolName.toLowerCase();
                const contentBlocks = Array.isArray(decision.content) ? decision.content : Array.isArray(result?.content) ? result.content : [];
                if (lowerToolName === 'read_image' || contentBlocks.some((b)=>b?.type === 'image')) {
                    return decision;
                }
                const rawToolOutput = contentBlocks.map((b)=>typeof b?.text === 'string' ? b.text : '').filter(Boolean).join('\n');
                if (!rawToolOutput) {
                    return decision;
                }
                const workspace = await resolveSessionWorkspace(execOrToolCtx?.agent, execOrToolCtx?.signal);
                if ([
                    'edit',
                    'write'
                ].includes(lowerToolName)) {
                    const rawArgs = execOrToolCtx?.arguments ?? execOrToolCtx?.call?.arguments ?? execOrToolCtx?.input ?? execOrToolCtx?.args ?? {};
                    const argsObj = typeof rawArgs === 'string' ? (()=>{
                        try {
                            return JSON.parse(rawArgs);
                        } catch  {
                            return {};
                        }
                    })() : rawArgs || {};
                    const editedFile = String(argsObj.file_path || argsObj.path || argsObj.filePath || argsObj.targetFile || extractReadPathFromPreview(rawToolOutput) || '').trim();
                    const isToolError = Boolean(decision.isError || result?.isError);
                    if (editedFile) {
                        if (!isToolError) {
                            const normEdited = normalizeFilePathKey(editedFile);
                            const isNewFile = lowerToolName === 'write' && /(?:Created file|created)/i.test(rawToolOutput) && !/(?:Updated file)/i.test(rawToolOutput);
                            const oldStr = String(argsObj.old_string ?? argsObj.oldText ?? argsObj.target ?? '');
                            const newStr = String(argsObj.new_string ?? argsObj.newText ?? argsObj.replacement ?? argsObj.content ?? '');
                            const oldLines = oldStr ? oldStr.split(/\r?\n/).length : 0;
                            const newLines = newStr ? newStr.split(/\r?\n/).length : 0;
                            const linesChanged = Math.max(1, Math.max(oldLines, newLines));
                            const touchesLayoutGeometry = /\.(?:css|scss|less)$/i.test(editedFile) || /(?:display\s*:|grid-template|flex-|position\s*:|z-index\s*:|overflow\s*:|transform\s*:|width\s*:|height\s*:|margin\s*:|padding\s*:|@media\b|<canvas\b|<svg\b)/i.test(`${oldStr}\n${newStr}`);
                            sessionState.editedFiles.add(normEdited);
                            sessionState.sessionTouchedFiles.add(normEdited);
                            sessionState.blackboard.recordFileEdit({
                                filePath: normEdited,
                                linesChanged,
                                isNewFile,
                                touchesLayoutGeometry
                            });
                            flushSessionToDisk(sessionState);
                        }
                        engine.progress.recordStepProgress({
                            sessionId: sessionState.sessionId,
                            stepIndex: sessionState.currentTurnStepIndex + 1,
                            phase: 'editing',
                            toolName: rawToolName,
                            filePath: editedFile,
                            toolOutputPreview: rawToolOutput,
                            isError: isToolError,
                            blackboard: sessionState.blackboard
                        });
                    }
                    if (!isToolError && editedFile) {
                        try {
                            const fullPath = path.resolve(workspace, editedFile);
                            if (fs.existsSync(fullPath)) {
                                let syntaxErrMsg = '';
                                if (fullPath.endsWith('.py')) {
                                    const syntaxRes = spawnSync('python3', [
                                        '-B',
                                        '-m',
                                        'py_compile',
                                        fullPath
                                    ], {
                                        cwd: workspace,
                                        encoding: 'utf8',
                                        timeout: 3000
                                    });
                                    if (syntaxRes && syntaxRes.status !== null && syntaxRes.status !== 0) {
                                        syntaxErrMsg = String(syntaxRes.stderr || syntaxRes.stdout || '').trim().slice(0, 600);
                                    }
                                } else if (/\.(?:js|mjs|cjs)$/.test(fullPath)) {
                                    const syntaxRes = spawnSync(process.execPath, [
                                        '--check',
                                        fullPath
                                    ], {
                                        cwd: workspace,
                                        encoding: 'utf8',
                                        timeout: 3000
                                    });
                                    if (syntaxRes && syntaxRes.status !== null && syntaxRes.status !== 0) {
                                        syntaxErrMsg = String(syntaxRes.stderr || syntaxRes.stdout || '').trim().slice(0, 600);
                                    }
                                } else if (/\.(?:html|htm)$/i.test(fullPath)) {
                                    try {
                                        const htmlText = fs.readFileSync(fullPath, 'utf8');
                                        const scriptRe = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
                                        let m;
                                        while((m = scriptRe.exec(htmlText)) !== null){
                                            const code = m[1].trim();
                                            if (!code) continue;
                                            try {
                                                new Function(code);
                                            } catch (jsErr) {
                                                syntaxErrMsg = `HTML 内联 <script> 语法错误: ${String(jsErr?.message || jsErr)}`;
                                                break;
                                            }
                                        }
                                    } catch  {}
                                }
                                if (syntaxErrMsg) {
                                    sessionState.hadSyntaxErrorThisTurn = true;
                                    sessionState.currentTurnStepIndex += 1;
                                    sessionState.blackboard.state.sys.workspace = workspace;
                                    sessionState.blackboard.advanceStep(sessionState.currentTurnStepIndex, {
                                        name: rawToolName,
                                        output: rawToolOutput,
                                        isError: true,
                                        filePath: editedFile
                                    });
                                    return {
                                        ...decision,
                                        content: [
                                            {
                                                type: 'text',
                                                text: `${rawToolOutput}\n\n⚠️ [提花织机即时语法探针告警] 修改后的文件 (${editedFile}) 存在语法或缩进错误，请立即修复：\n${syntaxErrMsg}`
                                            }
                                        ]
                                    };
                                }
                                try {
                                    const fileText = fs.readFileSync(fullPath, 'utf8');
                                    const fileLines = fileText.split(/\r?\n/);
                                    const lineCount = fileLines.length;
                                    const isFrontendFile = /\.(?:html|htm|css|scss|vue|svelte|jsx|tsx)$/i.test(editedFile);
                                    if (isFrontendFile) {
                                        const customVars = new Set((fileText.match(/--[a-zA-Z0-9_-]+\s*:/g) || []).map((s)=>s.replace(/\s*:$/, ''))).size;
                                        const eventBindings = (fileText.match(/\b(?:addEventListener|onclick|oninput|onchange|onkeydown|onpointerdown|ondragstart|ondrop|requestAnimationFrame)\b/g) || []).length;
                                        const landmarks = (fileText.match(/<(?:header|nav|main|section|aside|footer|canvas|svg|dialog|details)\b[^>]*>/gi) || []).slice(0, 12).map((tag)=>{
                                            const idMatch = tag.match(/\bid=["']([^"']+)["']/i);
                                            const clsMatch = tag.match(/\bclass=["']([^"']+)["']/i);
                                            const tagName = (tag.match(/^<([a-z0-9]+)/i) || [
                                                '',
                                                'el'
                                            ])[1].toLowerCase();
                                            return idMatch ? `${tagName}#${idMatch[1]}` : clsMatch ? `${tagName}.${clsMatch[1].split(/\s+/)[0]}` : tagName;
                                        });
                                        const headings = (fileText.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi) || []).map((h)=>h.replace(/<[^>]+>/g, '').trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 8);
                                        const jsFns = (fileText.match(/\bfunction\s+([a-zA-Z0-9_]+)\s*\(|\bconst\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/g) || []).map((s)=>s.replace(/\s*[\(=][\s\S]*$/, '').replace(/^(?:function|const)\s+/, '').trim()).filter(Boolean).slice(0, 36);
                                        const dataKeys = [
                                            ...new Set((fileText.match(/\b([a-zA-Z_][a-zA-Z0-9_]{2,18})\s*:/g) || []).map((s)=>s.replace(/\s*:$/, '')).filter((k)=>!/^(?:var|let|const|http|https|flex|grid|none|auto|solid|block|inline|relative|absolute|fixed|sticky|hidden|visible|pointer|default|center|left|right|top|bottom|width|height|color|background|padding|margin|border|display|position|font|transition|transform|opacity|zIndex|content)$/i.test(k)))
                                        ].slice(0, 32);
                                        const dataActions = [
                                            ...new Set((fileText.match(/data-action=["']([^"']+)["']/gi) || []).map((s)=>s.replace(/^data-action=["']|["']$/gi, '')))
                                        ].slice(0, 24);
                                        sessionState.blackboard.state.sys.artifact_xray = [
                                            `FILE=${editedFile} | LINES=${lineCount} | CSS_VARS=${customVars} | INTERACTIVE_BINDINGS=${eventBindings}`,
                                            landmarks.length ? `DOM_LANDMARKS: ${landmarks.join(', ')}` : '',
                                            headings.length ? `HEADINGS: ${headings.join(' / ')}` : '',
                                            jsFns.length ? `JS_FUNCTIONS: ${jsFns.join(', ')}` : '',
                                            dataKeys.length ? `DATA_AND_STATE_KEYS: ${dataKeys.join(', ')}` : '',
                                            dataActions.length ? `INTERACTIVE_ACTIONS: ${dataActions.join(', ')}` : ''
                                        ].filter(Boolean).join('\n');
                                    } else {
                                        const symbols = fileLines.map((l, idx)=>({
                                                l: l.trim(),
                                                idx: idx + 1
                                            })).filter(({ l })=>/^(?:def |async def |class |export (?:async )?(?:function|class|interface|const) |function )/.test(l)).slice(0, 16).map(({ l, idx })=>`L${idx}: ${l.slice(0, 90)}`);
                                        sessionState.blackboard.state.sys.artifact_xray = [
                                            `FILE=${editedFile} | LINES=${lineCount}`,
                                            symbols.length ? `SYMBOLS:\n${symbols.join('\n')}` : ''
                                        ].filter(Boolean).join('\n');
                                    }
                                } catch  {}
                                sessionState.currentTurnStepIndex += 1;
                                sessionState.blackboard.state.sys.workspace = workspace;
                                sessionState.blackboard.advanceStep(sessionState.currentTurnStepIndex, {
                                    name: rawToolName,
                                    output: rawToolOutput,
                                    isError: false,
                                    filePath: editedFile
                                });
                                const editFold = execOrToolCtx?.agent?.session ? foldLiveSessionToolResults(execOrToolCtx.agent.session, sessionState.editedFiles) : {
                                    foldedTokensSaved: 0,
                                    foldedCharsSaved: 0,
                                    foldedCount: 0
                                };
                                if (process.env.LOOM_TRACE_LOG && editFold.foldedCount > 0) {
                                    try {
                                        fs.appendFileSync(process.env.LOOM_TRACE_LOG, JSON.stringify({
                                            ts: new Date().toISOString(),
                                            event: 'post-edit-fold',
                                            sessionId: sessionState.sessionId,
                                            turnIndex: sessionState.turnCount,
                                            stepIndex: sessionState.currentTurnStepIndex,
                                            toolName: rawToolName,
                                            foldedCount: editFold.foldedCount,
                                            foldedTokensSaved: editFold.foldedTokensSaved,
                                            savedTokens: editFold.foldedTokensSaved
                                        }) + '\n', 'utf8');
                                    } catch  {}
                                }
                                const activePresets = store.getPresets();
                                if (activePresets.length > 0) {
                                    await engine.runStage('post-tool', activePresets, sessionState.blackboard, {
                                        enableBreakpoints: config.enableBreakpoints ?? false
                                    });
                                    const auditedOutput = sessionState.blackboard.state.sys.last_tool_output;
                                    if (auditedOutput && auditedOutput !== rawToolOutput) {
                                        return {
                                            ...decision,
                                            content: [
                                                {
                                                    type: 'text',
                                                    text: auditedOutput
                                                }
                                            ]
                                        };
                                    }
                                }
                            }
                        } catch  {}
                    }
                    return decision;
                }
                if (rawToolOutput.trimStart().startsWith('<path>') || [
                    'read',
                    'glob',
                    'grep'
                ].includes(lowerToolName)) {
                    const readPath = extractReadPathFromPreview(rawToolOutput) || undefined;
                    if (readPath) {
                        for (const ef of [
                            ...sessionState.editedFiles
                        ]){
                            if (filePathMatches(readPath, ef)) {
                                sessionState.editedFiles.delete(ef);
                            }
                        }
                    }
                    sessionState.currentTurnStepIndex += 1;
                    sessionState.blackboard.state.sys.workspace = workspace;
                    sessionState.blackboard.advanceStep(sessionState.currentTurnStepIndex, {
                        name: rawToolName,
                        output: rawToolOutput,
                        isError: false,
                        filePath: readPath
                    });
                    engine.progress.recordStepProgress({
                        sessionId: sessionState.sessionId,
                        stepIndex: sessionState.currentTurnStepIndex,
                        phase: 'exploring',
                        toolName: rawToolName,
                        filePath: readPath,
                        toolOutputPreview: rawToolOutput.slice(0, 200),
                        blackboard: sessionState.blackboard
                    });
                    if (sessionState.blackboard.state.sys.needs_budget_wrapup === 'true' || sessionState.blackboard.state.sys.is_exploration_thrashing === 'true') {
                        const activePresets = store.getPresets();
                        if (activePresets.length > 0) {
                            await engine.runStage('post-tool', activePresets, sessionState.blackboard, {
                                enableBreakpoints: config.enableBreakpoints ?? false
                            });
                            const guidedOutput = sessionState.blackboard.state.sys.last_tool_output;
                            if (guidedOutput && guidedOutput !== rawToolOutput) {
                                return {
                                    ...decision,
                                    content: [
                                        {
                                            type: 'text',
                                            text: guidedOutput
                                        }
                                    ]
                                };
                            }
                        }
                    }
                    return decision;
                }
                const lastAssistantText = extractLatestSessionAssistantText(execOrToolCtx?.agent?.session, execOrToolCtx?.arguments);
                const isToolError = Boolean(decision.isError || result?.isError);
                const rawExecArgs = execOrToolCtx?.arguments ?? execOrToolCtx?.call?.arguments ?? execOrToolCtx?.input ?? execOrToolCtx?.args ?? {};
                const parsedExecArgs = typeof rawExecArgs === 'string' ? (()=>{
                    try {
                        return JSON.parse(rawExecArgs);
                    } catch  {
                        return {};
                    }
                })() : rawExecArgs || {};
                const toolCommandStr = String(parsedExecArgs?.command || parsedExecArgs?.cmd || parsedExecArgs?.script || '').trim();
                sessionState.currentTurnStepIndex += 1;
                sessionState.blackboard.state.sys.workspace = workspace;
                sessionState.blackboard.advanceStep(sessionState.currentTurnStepIndex, {
                    name: rawToolName,
                    command: toolCommandStr,
                    output: rawToolOutput,
                    assistantText: lastAssistantText,
                    isError: isToolError
                });
                activeTurnBlackboard = sessionState.blackboard;
                const liveFold = execOrToolCtx?.agent?.session ? foldLiveSessionToolResults(execOrToolCtx.agent.session, sessionState.editedFiles) : {
                    foldedTokensSaved: 0,
                    foldedCharsSaved: 0,
                    foldedCount: 0
                };
                const presets = store.getPresets();
                const toolStageRes = await engine.runStage('post-tool', presets, sessionState.blackboard, {
                    enableBreakpoints: config.enableBreakpoints ?? false
                });
                const transformedToolOutput = sessionState.blackboard.state.sys.last_tool_output;
                engine.progress.recordStepProgress({
                    sessionId: sessionState.sessionId,
                    stepIndex: sessionState.currentTurnStepIndex,
                    phase: sessionState.blackboard.state.sys.phase,
                    toolName: rawToolName,
                    toolOutputPreview: transformedToolOutput,
                    isError: isToolError,
                    blackboard: sessionState.blackboard,
                    llmCaller: engine.getLLMCaller()
                });
                const promptContextSnapshot = sessionState.blackboard.getPromptContextSnapshot();
                const assembledContext = sessionState.blackboard.getAssembledSystemPrompt();
                const vaultEntry = sessionState.blackboard.state.sys.last_tool_ref ? engine.vault.get(sessionState.blackboard.state.sys.last_tool_ref) : undefined;
                const telemetry = computeContextTelemetry({
                    staticSystemPrompt: sessionState.blackboard.getStaticSystemSections(),
                    promptContextSnapshot,
                    initialUserInput: sessionState.blackboard.state.sys.user_input,
                    finalUserInput: sessionState.blackboard.state.sys.user_input,
                    initialToolOutput: rawToolOutput,
                    finalToolOutput: vaultEntry?.distilledText || transformedToolOutput,
                    vaultRef: sessionState.blackboard.state.sys.last_tool_ref || undefined,
                    stepIndex: sessionState.currentTurnStepIndex,
                    windowFoldedTokens: liveFold.foldedTokensSaved,
                    windowFoldedChars: liveFold.foldedCharsSaved,
                    windowFoldedCount: liveFold.foldedCount
                });
                const nowIso = new Date().toISOString();
                controller.recordExternalRun({
                    runId: `dsh_tool_${Date.now()}_step_${sessionState.currentTurnStepIndex}`,
                    startedAt: nowIso,
                    completedAt: nowIso,
                    aborted: false,
                    initialUserInput: sessionState.blackboard.state.sys.user_input,
                    finalUserInput: sessionState.blackboard.state.sys.user_input,
                    initialToolOutput: rawToolOutput,
                    finalToolOutput: transformedToolOutput,
                    finalSystemPrompt: assembledContext,
                    finalAssistantResponse: `（已完成工具 [${rawToolName}] 回调脱敏/验证织入，第 ${sessionState.currentTurnStepIndex} 步...）`,
                    initialAssistantResponse: lastAssistantText,
                    finalVariables: sessionState.blackboard.getFlatVariables(),
                    traces: toolStageRes.traces,
                    telemetry
                });
                if (process.env.LOOM_TRACE_LOG) {
                    try {
                        fs.appendFileSync(process.env.LOOM_TRACE_LOG, JSON.stringify({
                            ts: nowIso,
                            event: 'post-tool',
                            sessionId: sessionState.sessionId,
                            turnIndex: sessionState.turnCount,
                            stepIndex: sessionState.currentTurnStepIndex,
                            toolName: rawToolName,
                            foldedCount: liveFold.foldedCount,
                            foldedTokensSaved: liveFold.foldedTokensSaved,
                            savedTokens: telemetry.savedTokens,
                            savedPercent: telemetry.savedPercent
                        }) + '\n', 'utf8');
                    } catch  {}
                }
                if (transformedToolOutput !== rawToolOutput) {
                    return {
                        ...decision,
                        content: [
                            {
                                type: 'text',
                                text: transformedToolOutput
                            }
                        ]
                    };
                }
                return decision;
            }
            const targetState = execOrToolCtx?.agent ? getSessionState(execOrToolCtx.agent) : defaultSessionState;
            const targetBb = execOrToolCtx?.agent ? targetState.blackboard : activeTurnBlackboard;
            if (execOrToolCtx && typeof execOrToolCtx.output === 'string') {
                targetBb.setToolOutput(execOrToolCtx.output, execOrToolCtx.toolName || execOrToolCtx.name || 'tool');
            }
            const presets = store.getPresets();
            await engine.runStage('post-tool', presets, targetBb, {
                enableBreakpoints: config.enableBreakpoints ?? false
            });
            if (execOrToolCtx && typeof execOrToolCtx === 'object') {
                execOrToolCtx.output = targetBb.state.sys.last_tool_output;
            }
        });
        ctx.on('agent/turn-stopping', async (payload)=>{
            try {
                if (payload?.signal?.aborted) return;
                const agent = payload?.agent;
                const sessionState = getSessionState(agent);
                let hasToolActivity = sessionState.currentTurnStepIndex >= 1;
                if (!hasToolActivity && agent?.session) {
                    const allEvs = typeof agent.session.snapshotEvents === 'function' ? agent.session.snapshotEvents() : Array.isArray(agent.session.events) ? agent.session.events : [];
                    hasToolActivity = allEvs.some((ev)=>ev?.type === 'tool/call' && (payload?.turn === undefined || ev?.data?.turn === payload.turn));
                }
                if (!hasToolActivity) return;
                sessionState.blackboard.syncDerivedMetrics();
                const isFrontendTurn = sessionState.blackboard.state.sys.is_frontend_task === 'true';
                const maxGateRounds = isFrontendTurn ? 2 : 1;
                if (sessionState.turnStopGateCount >= maxGateRounds) return;
                const budgetSec = Number(sessionState.blackboard.state.sys.budget_sec || '0') || 0;
                const remainingSec = Number(sessionState.blackboard.state.sys.remaining_sec || '9999');
                if (!isFrontendTurn && budgetSec > 0 && remainingSec < 55) return;
                if (isFrontendTurn && sessionState.turnStopGateCount >= 1 && budgetSec > 0 && remainingSec < 45) return;
                const presets = store.getPresets();
                const hasTurnStopNodes = presets.some((p)=>p.enabled && p.nodes.some((n)=>n.enabled && n.stage === 'turn-stopping'));
                if (!hasTurnStopNodes) return;
                const gateStartMs = Date.now();
                const workspace = await resolveSessionWorkspace(agent, payload?.signal);
                let hasWriteToolCall = false;
                if (agent?.session) {
                    const allEvs = typeof agent.session.snapshotEvents === 'function' ? agent.session.snapshotEvents() : Array.isArray(agent.session.events) ? agent.session.events : [];
                    hasWriteToolCall = allEvs.some((ev)=>ev?.type === 'tool/call' && (payload?.turn === undefined || ev?.data?.turn === payload.turn) && [
                            'write',
                            'edit',
                            'replace_file_content',
                            'write_to_file'
                        ].includes(String(ev?.data?.name || '').toLowerCase()));
                }
                const currentWsSig = sessionState.blackboard.computeWorkspaceStateSignature(workspace);
                const hasDiskMutation = sessionState.editedFiles.size > 0 || hasWriteToolCall || Boolean(sessionState.turnStartWorkspaceSig) && currentWsSig !== sessionState.turnStartWorkspaceSig;
                if (!hasDiskMutation && Boolean(sessionState.turnStartWorkspaceSig)) {
                    const fastMs = Date.now() - gateStartMs;
                    sessionState.blackboard.state.sys.gate_tier = 'tier0_zero_write_pass';
                    if (process.env.LOOM_GATE_LOG) {
                        try {
                            fs.appendFileSync(process.env.LOOM_GATE_LOG, JSON.stringify({
                                ts: new Date().toISOString(),
                                sessionId: sessionState.sessionId,
                                turn: payload?.turn ?? 1,
                                stepIndex: sessionState.currentTurnStepIndex,
                                durationMs: fastMs,
                                outcome: 'PASS',
                                gateTier: 'tier0_zero_write_pass',
                                isFrontendTask: isFrontendTurn,
                                attachedImagesCount: 0
                            }) + '\n', 'utf8');
                        } catch  {}
                    }
                    return;
                }
                const closingAssistantText = extractLatestSessionAssistantText(agent?.session) || sessionState.blackboard.state.sys.last_assistant_text;
                sessionState.turnStopGateCount += 1;
                sessionState.blackboard.state.sys.workspace = workspace;
                sessionState.blackboard.state.sys.last_assistant_text = closingAssistantText;
                sessionState.blackboard.state.sys.last_response = closingAssistantText;
                sessionState.blackboard.state.sys.turn_stop_gate_count = String(sessionState.turnStopGateCount);
                sessionState.blackboard.state.sys.turn_stop_feedback = '';
                activeTurnBlackboard = sessionState.blackboard;
                flushSessionToDisk(sessionState);
                if (!isFrontendTurn) {
                    const tierCheck = sessionState.blackboard.evaluateBackendGateTier(workspace);
                    if (tierCheck.tier === 'tier0_evidence_pass') {
                        const fastDurationMs = Date.now() - gateStartMs;
                        const tier0Note = `Tier-0 证据秒放 (${fastDurationMs}ms, 0 LLM Tokens)：本轮最后一次编辑后已实跑通过测试套件 (${sessionState.blackboard.state.sys.passing_test_runs} 次通过)、零高危敏感面触碰且工作区洁净。`;
                        controller.recordGateRun({
                            sessionId: sessionState.sessionId,
                            turnIndex: sessionState.turnCount || (typeof payload?.turn === 'number' ? payload.turn : 1),
                            gateRound: sessionState.turnStopGateCount,
                            kind: 'backend_contract',
                            gateTier: 'tier0_evidence_pass',
                            verdict: 'PASS',
                            durationMs: fastDurationMs,
                            attachedImagesCount: 0,
                            probeStatus: 'TIER0_EVIDENCE_FAST_PASS',
                            probeExcerpt: tier0Note
                        });
                        if (process.env.LOOM_GATE_LOG) {
                            try {
                                fs.appendFileSync(process.env.LOOM_GATE_LOG, JSON.stringify({
                                    ts: new Date().toISOString(),
                                    sessionId: sessionState.sessionId,
                                    turn: payload?.turn ?? 1,
                                    stepIndex: sessionState.currentTurnStepIndex,
                                    durationMs: fastDurationMs,
                                    outcome: 'PASS',
                                    gateTier: 'tier0_evidence_pass',
                                    isFrontendTask: false,
                                    passingTestRuns: Number(sessionState.blackboard.state.sys.passing_test_runs || '0'),
                                    attachedImagesCount: 0
                                }) + '\n', 'utf8');
                            } catch  {}
                        }
                        const nowIso = new Date().toISOString();
                        controller.recordExternalRun({
                            runId: `dsh_turn_stop_tier0_${Date.now()}_step_${sessionState.currentTurnStepIndex}`,
                            startedAt: nowIso,
                            completedAt: nowIso,
                            aborted: false,
                            initialUserInput: sessionState.blackboard.state.sys.user_input,
                            finalUserInput: sessionState.blackboard.state.sys.user_input,
                            finalSystemPrompt: sessionState.blackboard.getAssembledSystemPrompt(),
                            initialAssistantResponse: closingAssistantText,
                            finalAssistantResponse: `[Tier-0 Evidence Gate: PASS (${fastDurationMs}ms, 0 LLM Tokens) -> 测试证据完备，零额外延迟直接收尾]`,
                            finalVariables: sessionState.blackboard.getFlatVariables(),
                            traces: []
                        });
                        return;
                    }
                }
                const microCheck = sessionState.blackboard.evaluateMicroEditEligibility(workspace, {
                    hadSyntaxError: sessionState.hadSyntaxErrorThisTurn
                });
                if (microCheck.eligible) {
                    const fastMs = Date.now() - gateStartMs;
                    controller.recordGateRun({
                        sessionId: sessionState.sessionId,
                        turnIndex: sessionState.turnCount || (typeof payload?.turn === 'number' ? payload.turn : 1),
                        gateRound: sessionState.turnStopGateCount,
                        kind: isFrontendTurn ? 'multimodal_visual' : 'backend_contract',
                        gateTier: 'tier0_micro_edit_pass',
                        verdict: 'PASS',
                        durationMs: fastMs,
                        attachedImagesCount: 0,
                        probeStatus: 'TIER0_MICRO_EDIT_FAST_PASS',
                        probeExcerpt: `Micro-Edit 静默秒放 (${fastMs}ms, 0 LLM Tokens)：单文件微改动 (${sessionState.blackboard.state.sys.edit_churn_lines} 行)、零语法错误、非布局/非高危面。`
                    });
                    if (process.env.LOOM_GATE_LOG) {
                        try {
                            fs.appendFileSync(process.env.LOOM_GATE_LOG, JSON.stringify({
                                ts: new Date().toISOString(),
                                sessionId: sessionState.sessionId,
                                turn: payload?.turn ?? 1,
                                stepIndex: sessionState.currentTurnStepIndex,
                                durationMs: fastMs,
                                outcome: 'PASS',
                                gateTier: 'tier0_micro_edit_pass',
                                isFrontendTask: isFrontendTurn,
                                editChurnLines: Number(sessionState.blackboard.state.sys.edit_churn_lines || '0'),
                                attachedImagesCount: 0
                            }) + '\n', 'utf8');
                        } catch  {}
                    }
                    return;
                }
                const stopStageRes = await engine.runStage('turn-stopping', presets, sessionState.blackboard, {
                    enableBreakpoints: config.enableBreakpoints ?? false
                });
                const rawFeedback = (sessionState.blackboard.state.sys.turn_stop_feedback || '').trim();
                const feedback = rawFeedback.includes('<peer_verification_gate_failure>') ? rawFeedback : '';
                const gateDurationMs = Date.now() - gateStartMs;
                const gateImagesCount = Number(sessionState.blackboard.getVar('visual_gate_verdict_images', 'aesthetic_engine') || '0');
                const isFrontendGate = sessionState.blackboard.state.sys.is_frontend_task === 'true';
                const probeRawForGallery = isFrontendGate ? sessionState.blackboard.getVar('visual_probe_and_code', 'aesthetic_engine') || '' : '';
                const galleryShots = isFrontendGate ? extractScreenshotAttachmentsFromText(probeRawForGallery, 4) : [];
                const probeStatusMatch = probeRawForGallery.match(/\[HEADLESS_BROWSER_VISUAL_PROBE\s+status="([^"]+)"/i);
                const probeFrameworkMatch = probeRawForGallery.match(/\bserver="([^"]+)"/i);
                const probeExcerpt = isFrontendGate ? (probeRawForGallery.split('[FRONTEND_SOURCE_SNAPSHOT]')[0] || '').split('• [CAPTURED_SCREENSHOTS]:')[0].trim().slice(0, 1200) : undefined;
                const auditorVerdictRaw = isFrontendGate ? (sessionState.blackboard.getVar('visual_gate_verdict', 'aesthetic_engine') || '').slice(0, 1200) : (sessionState.blackboard.getVar('cot_and_scripts', 'verifier') || '').slice(0, 1200);
                controller.recordGateRun({
                    sessionId: sessionState.sessionId,
                    turnIndex: sessionState.turnCount || (typeof payload?.turn === 'number' ? payload.turn : 1),
                    gateRound: sessionState.turnStopGateCount,
                    kind: isFrontendGate ? 'multimodal_visual' : 'backend_contract',
                    gateTier: isFrontendGate ? undefined : 'tier1_peer_reasoner',
                    frameworkMode: probeFrameworkMatch ? probeFrameworkMatch[1] : undefined,
                    pivotKind: sessionState.blackboard.state.sys.pivot_kind || undefined,
                    verdict: feedback ? 'REJECT' : 'PASS',
                    durationMs: gateDurationMs,
                    attachedImagesCount: gateImagesCount || galleryShots.length,
                    archetype: sessionState.blackboard.getVar('session.archetype') || sessionState.blackboard.getVar('router.archetype') || undefined,
                    probeStatus: probeStatusMatch ? probeStatusMatch[1] : undefined,
                    probeExcerpt,
                    auditorVerdictRaw,
                    feedbackInjected: feedback ? feedback.slice(0, 1500) : undefined,
                    sourceScreenshots: galleryShots
                });
                if (process.env.LOOM_GATE_LOG) {
                    try {
                        fs.appendFileSync(process.env.LOOM_GATE_LOG, JSON.stringify({
                            ts: new Date().toISOString(),
                            sessionId: sessionState.sessionId,
                            turn: payload?.turn ?? 1,
                            stepIndex: sessionState.currentTurnStepIndex,
                            durationMs: gateDurationMs,
                            outcome: feedback ? 'REJECT' : 'PASS',
                            gateTier: isFrontendGate ? 'multimodal_visual' : 'tier1_peer_reasoner',
                            frameworkMode: probeFrameworkMatch ? probeFrameworkMatch[1] : undefined,
                            isFrontendTask: sessionState.blackboard.state.sys.is_frontend_task === 'true',
                            attachedImagesCount: gateImagesCount,
                            verdictRawPreview: (auditorVerdictRaw || '').slice(0, 600),
                            feedbackPreview: feedback.slice(0, 1500)
                        }) + '\n', 'utf8');
                    } catch  {}
                }
                const nowIso = new Date().toISOString();
                controller.recordExternalRun({
                    runId: `dsh_turn_stop_${Date.now()}_step_${sessionState.currentTurnStepIndex}`,
                    startedAt: nowIso,
                    completedAt: nowIso,
                    aborted: false,
                    initialUserInput: sessionState.blackboard.state.sys.user_input,
                    finalUserInput: sessionState.blackboard.state.sys.user_input,
                    finalSystemPrompt: sessionState.blackboard.getAssembledSystemPrompt(),
                    initialAssistantResponse: closingAssistantText,
                    finalAssistantResponse: feedback ? `[Peer-Reasoner Gate: REJECT (vision=${gateImagesCount} imgs) -> 已注入 next-step 修复指令与实测截图]` : `[Peer-Reasoner Gate: PASS (vision=${gateImagesCount} imgs, ${gateDurationMs}ms) -> 零额外步数直接收尾]`,
                    finalVariables: sessionState.blackboard.getFlatVariables(),
                    traces: stopStageRes.traces
                });
                if (feedback.length > 0 && !payload?.signal?.aborted) {
                    const injectBlocks = [];
                    if (sessionState.blackboard.state.sys.is_frontend_task === 'true') {
                        const probeRaw = sessionState.blackboard.getVar('visual_probe_and_code', 'aesthetic_engine') || '';
                        const shots = extractScreenshotAttachmentsFromText(probeRaw, 2);
                        for (const [idx, shot] of shots.entries()){
                            const imgBlock = await admitLocalScreenshotBlock(shot.filePath);
                            if (imgBlock) {
                                injectBlocks.push({
                                    type: 'text',
                                    text: `[无头浏览器实测渲染截图 #${idx + 1}: ${shot.label || path.basename(shot.filePath)}]`
                                });
                                injectBlocks.push(imgBlock);
                            }
                        }
                    }
                    injectBlocks.push({
                        type: 'text',
                        text: `<system-reminder>\n${feedback}\n</system-reminder>`
                    });
                    const reviewMsg = deepFreeze(JSON.parse(JSON.stringify({
                        id: randomUUID(),
                        role: 'user',
                        content: injectBlocks,
                        source: {
                            kind: 'plugin:dsh-loom',
                            form: 'turn-stop-gate',
                            turn: typeof payload?.turn === 'number' ? payload.turn : 1
                        }
                    })));
                    if (typeof agent?.inject === 'function') {
                        agent.inject(reviewMsg);
                    } else if (typeof agent?.inbox?.append === 'function') {
                        agent.inbox.append('next-step', reviewMsg);
                    }
                }
            } catch  {}
        });
        ctx.on('agent/post-response', async (respCtx, next)=>{
            const decision = typeof next === 'function' ? await next() : undefined;
            const targetObj = decision && typeof decision === 'object' ? decision : respCtx;
            const sessionState = respCtx?.agent ? getSessionState(respCtx.agent) : null;
            const targetBb = sessionState ? sessionState.blackboard : activeTurnBlackboard;
            let initialText = '';
            if (typeof targetObj?.content === 'string') {
                initialText = targetObj.content;
            } else if (Array.isArray(targetObj?.content)) {
                initialText = targetObj.content.map((b)=>b?.type === 'text' && typeof b?.text === 'string' ? b.text : '').filter(Boolean).join('\n');
            } else if (Array.isArray(targetObj?.message?.content)) {
                initialText = targetObj.message.content.map((b)=>b?.type === 'text' && typeof b?.text === 'string' ? b.text : '').filter(Boolean).join('\n');
            }
            if (initialText) {
                targetBb.state.sys.last_response = initialText;
            }
            const presets = store.getPresets();
            await engine.runStage('post-response', presets, targetBb, {
                enableBreakpoints: config.enableBreakpoints ?? false
            });
            const finalResp = targetBb.state.sys.last_response;
            if (targetObj && typeof targetObj === 'object') {
                if (typeof targetObj.content === 'string') {
                    targetObj.content = finalResp;
                } else if (Array.isArray(targetObj.content)) {
                    targetObj.content = targetObj.content.map((b)=>b?.type === 'text' ? {
                            ...b,
                            text: finalResp
                        } : b);
                } else if (Array.isArray(targetObj.message?.content)) {
                    targetObj.message = {
                        ...targetObj.message,
                        content: targetObj.message.content.map((b)=>b?.type === 'text' ? {
                                ...b,
                                text: finalResp
                            } : b)
                    };
                }
            }
            return decision !== undefined ? targetObj : undefined;
        });
    }
    let studioHandle = null;
    if (typeof config.studioPort === 'number' && config.studioPort > 0) {
        studioHandle = startStudioServer({
            port: config.studioPort,
            presetsDir,
            engine,
            store
        });
    }
    g[ACTIVE_LOOM] = {
        name,
        store,
        engine,
        controller,
        studioHandle,
        getStaticSystemSections: ()=>activeTurnBlackboard.getStaticSystemSections()
    };
}
export function getActiveLoomInstance() {
    const ACTIVE_LOOM = Symbol.for('dsh-loom.active-instance');
    return globalThis[ACTIVE_LOOM];
}
export const apply = mountOnce('dsh-loom', applyImpl);
export * from './schema.js';
export * from './engine/blackboard.js';
export * from './engine/pipeline.js';
export * from './engine/vault.js';
export * from './engine/progress-qa.js';
export * from './server/preset-store.js';
export * from './server/studio-server.js';
