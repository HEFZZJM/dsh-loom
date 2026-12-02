import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PresetStore } from './server/preset-store.js';
import { LoomPipelineEngine } from './engine/pipeline.js';
import { parsePresetContent, presetToYaml } from './schema.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const presetsDir = path.resolve(__dirname, '../presets');
async function runTests() {
    if (process.env.LOOM_LIVE_UNIT_TEST !== '1') {
        delete process.env.DEEPSEEK_API_KEY;
    }
    console.log('🧪 [1/4] Testing Preset Store & Bidirectional YAML <-> JSON Codec...');
    const store = new PresetStore(presetsDir);
    const items = store.listAll();
    assert.equal(items.length, 6, 'Should load all 6 active presets (5 visual cartridges archived in presets/archive/)');
    assert.deepEqual(items.map((i)=>i.preset.namespace), [
        'ctx_guard',
        'verifier',
        'log_distiller',
        'aesthetic_engine',
        'ui_port',
        'natural_voice'
    ], 'Presets should be sorted by ascending priority (10, 15, 20, 25, 30, 35)');
    for (const item of items){
        const yamlText = presetToYaml(item.preset);
        assert.ok(!yamlText.includes('你是'), `Preset ${item.preset.namespace} must not use roleplay "你是..." phrasing`);
        const roundTrip = parsePresetContent(yamlText);
        assert.equal(roundTrip.namespace, item.preset.namespace);
        assert.equal(roundTrip.nodes.length, item.preset.nodes.length);
    }
    console.log('   ✅ YAML <-> JSON lossless round-trip & zero-roleplay prompt spec verified for all 6 presets.');
    console.log('🧪 [2/4] Testing v3.0 Zero-Interference Pipeline (0ms Deterministic Localization + Reversible Log Distillation + Turn-Stopping Peer Gate + Post-Response UI)...');
    const engine = new LoomPipelineEngine();
    const presets = store.getPresets();
    const summary = await engine.runFullTurnSimulation(presets, {
        userInput: '测试挂了，帮我分析报错日志并修复（附密钥 sk-secret1234567890abcdef）',
        enableBreakpoints: false
    });
    assert.ok(!summary.finalUserInput.includes('sk-secret1234567890abcdef'), 'API key should be masked by ctx_guard BatchReplace node');
    assert.ok(summary.finalUserInput.includes('[REDACTED_SECRET]'), 'Masked placeholder should appear in finalUserInput');
    assert.ok(summary.finalSystemPrompt.includes('<code_localization_map') && summary.finalSystemPrompt.includes('[GIT_TRACKED_FILES]') && summary.finalSystemPrompt.includes('[SYMBOL_SKELETON]'), 'ctx_guard v3.0 should inject deterministic [GIT_TRACKED_FILES] and [SYMBOL_SKELETON] directly into turn context');
    const step0PreAuxCalls = summary.traces.filter((t)=>t.stage === 'pre-step' && t.nodeType === 'aux_model' && t.status === 'executed');
    assert.equal(step0PreAuxCalls.length, 0, 'v3.0 backend turn must execute ZERO AuxModel LLM calls in pre-step (zero latency & zero weak-model strategy interference)');
    assert.ok(summary.initialToolOutput && summary.initialToolOutput.includes('\u001b[31mFAIL'), 'Initial simulated tool output should contain raw ANSI codes and stack trace');
    assert.ok(summary.finalToolOutput && !summary.finalToolOutput.includes('\u001b[31m') && summary.finalToolOutput.includes('工具输出已由提花织机脱水压缩') && summary.finalToolOutput.includes('src/engine/pipeline.ts:142') && !summary.finalToolOutput.includes('<cot_step_hijack'), 'Post-tool v3.0 pipeline should strip ANSI codes, distill file:line, and emit ZERO normal-step <cot_step_hijack> nagging');
    const turnStopTraces = summary.traces.filter((t)=>t.stage === 'turn-stopping' && t.status === 'executed');
    const skippedFrontendGateTraces = summary.traces.filter((t)=>t.stage === 'turn-stopping' && t.presetNamespace === 'aesthetic_engine' && t.status === 'skipped_condition');
    assert.equal(turnStopTraces.length, 3, 'runFullTurnSimulation on backend turn should execute all 3 backend Peer-Reasoner Gate nodes');
    assert.equal(skippedFrontendGateTraces.length, 3, 'runFullTurnSimulation on backend turn should skip all 3 frontend visual gate nodes');
    assert.ok(String(summary.finalVariables['verifier.cot_and_scripts'] || '').includes('STATIC_VERDICT: PASS') && String(summary.finalVariables['verifier.cot_and_scripts'] || '').includes('<cot_phase_1_checklist>'), 'Turn-stopping Peer-Reasoner Gate should generate checklist and STATIC_VERDICT: PASS');
    assert.equal(summary.finalVariables['sys.turn_stop_feedback'], '', 'When turn-stopping Peer-Reasoner Gate passes all checks, sys.turn_stop_feedback must remain empty (zero extra main-model steps)');
    assert.ok(summary.telemetry, 'Run summary should include Context X-Ray telemetry');
    assert.ok(summary.telemetry.savedTokens > 0, 'Telemetry should report positive token savings from log distillation');
    assert.ok(summary.telemetry.cacheHitPercent > 0, 'Telemetry should report KV-cache hit percentage');
    assert.ok(summary.telemetry.vaultRef && summary.telemetry.vaultRef.startsWith('loom:ref#'), 'Distilled tool output should have a deterministic reversible vault ref');
    assert.ok(summary.finalToolOutput.includes(summary.telemetry.vaultRef), 'Distilled tool output should embed the reversible vault ref handle for the Main LLM');
    const expandedGrep = engine.vault.expand({
        ref: summary.telemetry.vaultRef,
        grep: 'pipeline.ts'
    });
    assert.equal(expandedGrep.found, true, 'Vault expand should find the archived tool log');
    assert.ok(expandedGrep.text.includes('AssertionError: expected stream chunk status to equal "ready"'), 'Vault expand with grep should recover the lossless raw log lines around the match');
    assert.ok(summary.finalSystemPrompt.includes('<loom_widget_protocol>') && summary.finalSystemPrompt.includes('```loom-widget'), 'ui_port must weave universal ```loom-widget Route-A inline widget protocol into prompt context');
    console.log('   ✅ v3.0 0ms Pre-step localization, Reversible Vault, Silent-Pass Turn-Stopping Gate, and Route-A loom-widget protocol verified.');
    console.log('🧪 [3/4] Testing Human-in-the-Loop Breakpoint Suspension & Live Variable Override...');
    const bpPresets = JSON.parse(JSON.stringify(presets));
    const ctxGuardPreset = bpPresets.find((p)=>p.namespace === 'ctx_guard');
    ctxGuardPreset.nodes[1].breakpoint = true;
    const simPromise = engine.runFullTurnSimulation(bpPresets, {
        userInput: '测试人工断点介入报错分析',
        enableBreakpoints: true
    });
    let activeBp = engine.getActiveBreakpoint();
    for(let i = 0; i < 40 && !activeBp; i++){
        await new Promise((r)=>setTimeout(r, 30));
        activeBp = engine.getActiveBreakpoint();
    }
    assert.ok(activeBp, 'Pipeline should be paused at active breakpoint');
    assert.equal(activeBp.nodeId, 'collect_workspace_info');
    engine.resolveBreakpoint({
        action: 'resume',
        editedVariables: {
            'ctx_guard.raw_env_info': '【人工断点覆写：直接检查 src/index.ts 第 260 行工具消息写回逻辑】'
        }
    });
    const bpSummary = await simPromise;
    assert.ok(bpSummary.finalSystemPrompt.includes('【人工断点覆写：直接检查 src/index.ts 第 260 行工具消息写回逻辑】'), 'Human-edited variable at breakpoint should be stitched into the final System Prompt');
    console.log('   ✅ Breakpoint pause, human variable override, and resume verified.');
    console.log('🧪 [4/4] Testing Authentic @deepseek-ai/dsh Multi-Step Tool Loop & KV-Cache Lock (lib/index.js)...');
    const hostPlugin = await import('../lib/index.js');
    assert.equal(hostPlugin.name, 'dsh-loom');
    assert.deepEqual(hostPlugin.inject, [
        'systemPrompt',
        'tools'
    ]);
    let registeredWebRoute = null;
    let registeredSection = null;
    let registeredTool = null;
    const eventListeners = new Map();
    const rawDshCtx = {
        webServer: {
            register (route) {
                registeredWebRoute = route;
                return ()=>{};
            }
        },
        systemPrompt: {
            section (spec) {
                registeredSection = spec;
                return ()=>{};
            }
        },
        tools: {
            register (toolSpec) {
                registeredTool = toolSpec;
                return ()=>{};
            }
        },
        on (event, fn) {
            eventListeners.set(event, fn);
            return ()=>{};
        },
        get (serviceName) {
            return rawDshCtx[serviceName];
        }
    };
    const allowedProps = new Set([
        ...hostPlugin.inject,
        'on',
        'get',
        'inject',
        'effect',
        'then'
    ]);
    const mockDshCtx = new Proxy(rawDshCtx, {
        get (target, prop, receiver) {
            if (typeof prop === 'string' && !allowedProps.has(prop)) {
                throw new Error(`cannot get property "${prop}" without inject`);
            }
            return Reflect.get(target, prop, receiver);
        }
    });
    const applyReturn = hostPlugin.apply(mockDshCtx, {
        enableBreakpoints: false
    });
    assert.equal(applyReturn, undefined, 'apply(ctx, config) must return undefined so @deepseek-ai/cordis does not throw TypeError: Invalid effect');
    const mounted = hostPlugin.getActiveLoomInstance();
    assert.equal(registeredWebRoute?.kind, 'prefix');
    assert.equal(registeredWebRoute?.path, '/api2/loom');
    assert.equal(registeredSection?.name, 'dsh-loom:section');
    assert.equal(registeredTool?.name, 'loom_expand', 'Should register model-facing loom_expand tool');
    assert.ok(eventListeners.has('agent/pre-step'), 'Should register agent/pre-step waterfall');
    const preStepWaterfall = eventListeners.get('agent/pre-step');
    const incomingUserMsg = hostPlugin.deepFreeze({
        id: 'msg-user-1',
        role: 'user',
        content: [
            {
                type: 'text',
                text: '测试报错日志脱水与脱敏 sk-live-1234567890abcdef'
            }
        ],
        source: {
            kind: 'user'
        }
    });
    const step0Decision = await preStepWaterfall({
        messages: [
            incomingUserMsg
        ],
        turn: 1,
        step: 0
    }, async ()=>({
            kind: 'enter',
            messages: [
                incomingUserMsg
            ]
        }));
    assert.equal(step0Decision.kind, 'enter');
    assert.equal(step0Decision.messages.length, 2);
    const step0SnapshotId = step0Decision.messages[0].id;
    const step0SnapshotText = step0Decision.messages[0].content[0].text;
    assert.ok(step0Decision.messages[1].content[0].text.includes('[REDACTED_SECRET]'), 'User message secret should be redacted in-place at step 0');
    const noisyToolMsg = hostPlugin.deepFreeze({
        id: 'msg-tool-1',
        role: 'tool',
        name: 'bash',
        content: [
            {
                type: 'text',
                text: [
                    '\u001b[31mFAIL\u001b[0m src/engine/pipeline.ts:142:19',
                    '  AssertionError: expected status to equal "ready"',
                    '    at Object.executeStep (src/engine/pipeline.ts:142:19)',
                    '    at async Runner.runTest (node_modules/vitest/dist/runner.js:481:12)',
                    '    at async Suite.collect (node_modules/vitest/dist/suite.js:912:7)',
                    '    at async WorkerPool.dispatch (node_modules/tinypool/dist/index.js:219:14)'
                ].join('\n')
            }
        ]
    });
    const step1Decision = await preStepWaterfall({
        messages: [
            incomingUserMsg,
            noisyToolMsg
        ],
        turn: 1,
        step: 1
    }, async ()=>({
            kind: 'enter',
            messages: [
                incomingUserMsg,
                noisyToolMsg
            ]
        }));
    assert.equal(step1Decision.messages[0].id, step0SnapshotId, 'Snapshot message ID must stay identical across tool steps in the same turn to preserve KV Cache');
    assert.equal(step1Decision.messages[0].content[0].text, step0SnapshotText, 'Snapshot message text must stay identical across tool steps (runOncePerTurn memoization)');
    assert.equal(registeredSection.text({}), '', 'Top-level System Prompt section must remain empty when presets only inject per-turn prompt_context');
    const rewrittenToolText = step1Decision.messages[2].content[0].text;
    assert.ok(rewrittenToolText.includes('工具输出已由提花织机脱水压缩') && rewrittenToolText.includes('src/engine/pipeline.ts:142') && !rewrittenToolText.includes('\u001b[31m'), 'Trailing tool message in incomingMessages should be distilled in-place before hitting Main LLM');
    assert.ok(Object.isFrozen(step1Decision.messages[2]), 'Rewritten tool message must be deep-frozen');
    const refMatch = rewrittenToolText.match(/loom:ref#[a-z0-9]+/i);
    assert.ok(refMatch, 'Rewritten tool message should contain a loom:ref#xxxx handle');
    const toolExecResult = await registeredTool.execute({
        ref: refMatch[0],
        grep: 'vitest'
    });
    assert.equal(toolExecResult.found, true, 'loom_expand tool should locate archived entry in runtime vault');
    assert.ok(toolExecResult.text.includes('node_modules/vitest/dist/runner.js:481:12'), 'loom_expand tool should recover raw stack trace frames that were stripped from the distilled summary');
    const assistantVerifyMsg = hostPlugin.deepFreeze({
        id: 'msg-assistant-2',
        role: 'assistant',
        content: [
            {
                type: 'text',
                text: '已完成修改，执行回归测试验证'
            }
        ]
    });
    const step2ToolMsg = hostPlugin.deepFreeze({
        id: 'msg-tool-2',
        role: 'tool',
        name: 'bash',
        content: [
            {
                type: 'text',
                text: 'Test Suites: 1 passed, 1 total'
            }
        ]
    });
    const step2Decision = await preStepWaterfall({
        messages: [
            incomingUserMsg,
            noisyToolMsg,
            assistantVerifyMsg,
            step2ToolMsg
        ],
        turn: 1,
        step: 2
    }, async ()=>({
            kind: 'enter',
            messages: [
                incomingUserMsg,
                noisyToolMsg,
                assistantVerifyMsg,
                step2ToolMsg
            ]
        }));
    const foldedStep1ToolText = step2Decision.messages[2].content[0].text;
    assert.ok(foldedStep1ToolText.includes('[滑动窗口历史观察已折叠'), 'Older tool message from Step 1 should be folded into a compact Vault stub at Step 2');
    const step2ToolText = step2Decision.messages[4].content[0].text;
    assert.equal(step2ToolText, 'Test Suites: 1 passed, 1 total', 'Clean tool output in v3.0 must stay 100% untouched without injecting per-step <cot_step_hijack> prose');
    const snapshotSource = step0Decision.messages[0].source;
    assert.ok(snapshotSource && typeof snapshotSource.kind === 'string' && snapshotSource.kind.length > 0 && snapshotSource.kind !== 'plugin', `Format v4 message requires a producer-owned source kind, got: ${JSON.stringify(snapshotSource)}`);
    assert.equal(snapshotSource.kind, 'plugin:dsh-loom');
    assert.equal(snapshotSource.form, 'snapshot');
    assert.ok(Array.isArray(snapshotSource.sections) && snapshotSource.sections.length > 0 && snapshotSource.sections[0].name === 'dsh-loom' && typeof snapshotSource.sections[0].text === 'string', 'Format v4 snapshot source requires sections: [{ name, text }]');
    const lastRun = mounted.controller.getLastRun();
    const skippedOnceCount = lastRun.traces.filter((t)=>String(t.summary).includes('runOncePerTurn')).length;
    assert.ok(skippedOnceCount >= 4, `Expected pre-step runOncePerTurn nodes to be skipped on continuation step, got ${skippedOnceCount}`);
    console.log('   ✅ Multi-step tool output distillation, sliding-window folding, zero-noise intermediate pass, & KV-Cache lock verified.');
    console.log('\n5. Testing Authentic @deepseek-ai/dsh V4 Live Session, 3-Arg tools/post-execute & agent/turn-stopping Gate...');
    const postToolWaterfall = eventListeners.get('tools/post-execute');
    const turnStoppingListener = eventListeners.get('agent/turn-stopping');
    assert.ok(turnStoppingListener, 'Should register agent/turn-stopping listener for v3.0 Peer-Reasoner Gate');
    const replacedSurfaceOps = [];
    const injectedNextStepMsgs = [];
    const mockLiveSession = {
        events: [
            {
                seq: 1,
                type: 'assistant/message',
                data: {
                    message: {
                        id: 'asst-live-1',
                        role: 'assistant',
                        content: [
                            {
                                type: 'text',
                                text: '已完成修复并通过回归测试，准备结束当前回合。'
                            }
                        ]
                    }
                }
            }
        ],
        surface: {
            nodes: [
                {
                    seq: 2,
                    event: {
                        type: 'tool/result',
                        data: {
                            callId: 'call-old-1',
                            name: 'read_file',
                            isError: false,
                            message: {
                                id: 'msg-tool-old-1',
                                role: 'tool',
                                toolCallId: 'call-old-1',
                                source: {
                                    kind: 'tool',
                                    callId: 'call-old-1'
                                },
                                content: [
                                    {
                                        type: 'text',
                                        text: Array.from({
                                            length: 12
                                        }, (_, i)=>`Line ${i + 1}: const oldObservationData = "long historical file read content padding ${i}";`).join('\n')
                                    }
                                ]
                            }
                        }
                    }
                },
                {
                    seq: 3,
                    event: {
                        type: 'tool/result',
                        data: {
                            callId: 'call-recent-2',
                            name: 'read_file',
                            isError: false,
                            message: {
                                id: 'msg-tool-recent-2',
                                role: 'tool',
                                toolCallId: 'call-recent-2',
                                source: {
                                    kind: 'tool',
                                    callId: 'call-recent-2'
                                },
                                content: [
                                    {
                                        type: 'text',
                                        text: 'Recent tool output kept intact'
                                    }
                                ]
                            }
                        }
                    }
                }
            ]
        },
        append (type, data, options) {
            replacedSurfaceOps.push({
                type,
                data,
                options
            });
        }
    };
    const mockLiveAgent = {
        session: mockLiveSession,
        inject (msg) {
            injectedNextStepMsgs.push(msg);
        }
    };
    const postToolDecision = await postToolWaterfall({
        callId: 'call-verify-3',
        name: 'bash',
        arguments: {
            command: 'node buggy_calc.js'
        },
        agent: mockLiveAgent
    }, {
        content: [
            {
                type: 'text',
                text: 'All assertions passed (0 errors)'
            }
        ],
        isError: false
    }, async ()=>({
            kind: 'accept',
            content: [
                {
                    type: 'text',
                    text: 'All assertions passed (0 errors)'
                }
            ],
            isError: false
        }));
    assert.equal(postToolDecision.kind, 'accept');
    assert.equal(postToolDecision.content[0].text, 'All assertions passed (0 errors)', '3-arg tools/post-execute must keep clean tool output 100% unmodified in v3.0');
    assert.equal(replacedSurfaceOps.length, 1, 'Older tool/result on live V4 session surface should be replaced via surfaceOp');
    assert.deepEqual(replacedSurfaceOps[0].options.surfaceOp, {
        op: 'replace',
        startSeq: 2,
        endSeq: 2
    });
    assert.ok(replacedSurfaceOps[0].data.message.content[0].text.includes('[滑动窗口历史观察已折叠'), 'Replaced V4 session surface node should contain compact Vault stub with loom:ref handle');
    await turnStoppingListener({
        turn: 1,
        agent: mockLiveAgent
    });
    assert.equal(injectedNextStepMsgs.length, 0, 'When Peer-Reasoner Gate passes at agent/turn-stopping, zero next-step messages are injected so turn closes in 0 extra steps!');
    console.log('   ✅ Authentic V4 Session producer-owned source, 3-arg tools/post-execute, surfaceOp folding, & 0-step turn-stopping PASS verified.');
    console.log('\n6. Testing Client UI Conversation Node (loom-process inside 已完成分析 ProcessGroup)...');
    let registeredDef = null;
    let registeredView = null;
    let clientPluginExport = null;
    const mockClientCtx = {
        uiConversation: {
            events: {
                register: (def)=>{
                    if (def?.kind === 'loom-process') {
                        registeredDef = def;
                    }
                }
            }
        },
        slots: {
            inject: (name, fn)=>{
                if (name === 'conversation.chat.node') fn();
            },
            register: (spec, comp)=>{
                if (spec.name === 'conversation.chat.node' && spec.key === 'loom-process') {
                    registeredView = comp;
                }
            }
        }
    };
    globalThis.window = {
        __ModuleLoader__: {
            load: ({ factory })=>{
                const react = {
                    useState: (v)=>[
                            v,
                            ()=>{}
                        ],
                    useEffect: ()=>{},
                    useCallback: (f)=>f,
                    useMemo: (f)=>f()
                };
                const jsxRuntime = {
                    jsx: (t, p)=>({
                            t,
                            p
                        }),
                    jsxs: (t, p)=>({
                            t,
                            p
                        })
                };
                const mod = {
                    exports: {}
                };
                clientPluginExport = factory((id)=>id === 'react' ? react : jsxRuntime, mod, mod.exports);
            }
        }
    };
    globalThis.document = {
        getElementById: ()=>({}),
        createElement: ()=>({}),
        head: {
            appendChild: ()=>{}
        }
    };
    const clientCode = fs.readFileSync(path.join(process.cwd(), 'lib', 'client.js'), 'utf-8');
    new Function(clientCode)();
    clientPluginExport.apply(mockClientCtx);
    assert.ok(registeredDef, 'loomProcessDefinition should be registered with ctx.uiConversation.events');
    assert.ok(registeredView, 'LoomProcessNodeView should be registered in conversation.chat.node slot');
    const simEvents = [
        {
            seq: 11,
            type: 'turn/start',
            surfaceOp: 'append',
            data: {
                turn: 2
            }
        },
        {
            seq: 14,
            type: 'user/message',
            surfaceOp: 'append',
            data: {
                role: 'user',
                source: step0Decision.messages[0].source,
                content: step0Decision.messages[0].content
            }
        },
        {
            seq: 24,
            type: 'assistant/live-chunk',
            surfaceOp: 'transient',
            data: {
                turn: 2,
                step: 0,
                chunk: {
                    type: 'reasoning-delta',
                    text: 'Let me inspect buggy_calc.js'
                }
            }
        }
    ];
    let nodeState = null;
    const nodeMatches = [];
    for (const ev of simEvents){
        const m = registeredDef.match(ev);
        assert.ok(m && m.id === '2', `Event seq ${ev.seq} (${ev.type}) should match turn 2`);
        if (ev.type === 'user/message') {
            assert.equal(m.exclusive, true, 'dsh-loom snapshot message should be claimed exclusively on chat target');
        }
        const matchEntry = {
            event: ev,
            role: m.role,
            exclusive: m.exclusive,
            location: {
                kind: 'turn',
                turn: {
                    data: new Map([
                        [
                            'turn-process',
                            {
                                controlAnchorSeq: 24
                            }
                        ]
                    ])
                }
            }
        };
        nodeMatches.push(matchEntry);
        nodeState = m.role === 'start' ? registeredDef.start({
            state: nodeState,
            matches: nodeMatches
        }, matchEntry) : registeredDef.update({
            state: nodeState,
            matches: nodeMatches
        }, matchEntry);
    }
    const builtNode = registeredDef.buildViewNode({
        key: 'loom-process:2',
        id: '2',
        state: nodeState,
        start: nodeMatches[0],
        matches: nodeMatches,
        current: new Map()
    });
    assert.equal(builtNode.kind, 'loom-process');
    assert.equal(builtNode.visibility, 'visible');
    assert.equal(builtNode.groupTree, undefined, 'groupTree must be undefined so TurnGroups places it inside ProcessGroup (已完成分析)');
    assert.equal(builtNode.anchorSeq, 23.95, 'anchorSeq must be controlAnchorSeq - 0.05 (between turn-process at 23.90 and thinking at 24.00)');
    const renderedView = registeredView({
        node: builtNode
    });
    assert.equal(renderedView.p.className, 'loom-proc-root');
    const toolResultEv = {
        seq: 28,
        type: 'tool/result',
        surfaceOp: 'append',
        data: {
            turn: 2,
            message: {
                role: 'tool',
                content: [
                    {
                        type: 'text',
                        text: '[滑动窗口历史观察已折叠 · tool=read_file · 原文 2400 字符/60 行 -> loom:ref#abc123]\n摘要首行: line 1'
                    }
                ]
            }
        }
    };
    const mTool = registeredDef.match(toolResultEv);
    nodeState = registeredDef.update({
        state: nodeState,
        matches: nodeMatches
    }, {
        event: toolResultEv,
        role: mTool.role
    });
    assert.ok(nodeState.dynamicSavedTokens > 0, 'loom-process should dynamically accumulate savedTokens when tool/result contains loom:ref#');
    console.log('   ✅ Client UI loom-process conversation node, ProcessGroup placement, & dynamic savedTokens verified.');
    console.log('\n7. Testing Edge Cases (Zero-Spoiler Presets, Turn 2+ Live Session, Stale-Read Folding, Crash Guard)...');
    const forbiddenSpoilers = [
        'prune_unused_columns',
        'InExpr',
        'SKIP_UPSTREAM_FAILED',
        's-maxage',
        'is_deleted',
        'SerializationError',
        'gc_collect',
        'TableCatalog',
        'WorkflowDAG',
        'CachingProxy',
        'MVCCStore',
        'ReactiveGraph',
        'TrackingContext',
        'renderBentoTelemetryStudio',
        'obsidian-glass-bento',
        '--bg-canvas',
        '--surface-elevated',
        '--border-subtle',
        'blur(16px)',
        'cubic-bezier(0.22, 1, 0.36, 1)',
        'translateY(-2px)',
        '字段裁剪',
        '连接空值行',
        '墓碑标记',
        '重验证头合并',
        '非重试异常短路',
        '三值逻辑',
        '孤立环',
        '水位线锚点'
    ];
    for (const item of items){
        const rawYaml = presetToYaml(item.preset);
        for (const token of forbiddenSpoilers){
            assert.ok(!rawYaml.includes(token), `Preset ${item.preset.namespace} must be 100% zero-spoiler (found forbidden token: ${token})`);
        }
    }
    const replacedStubText = replacedSurfaceOps[0].data.message.content[0].text;
    assert.ok(replacedStubText.includes('tool=read_file'), 'Live V4 session folding must extract tool name from node.event.data.name (read_file instead of call-old-1)');
    assert.ok(replacedStubText.includes('摘要末行:'), 'Sliding-window folded stub must include both Head (摘要首行) and Tail (摘要末行) previews');
    const postToolText = postToolDecision.content[0].text;
    assert.ok(!postToolText.includes('loom_expand'), 'Must not append false loom_expand footer on short clean tool output');
    const crashedToolDecision = await postToolWaterfall({
        callId: 'call-crash-4',
        name: 'bash',
        arguments: {
            command: 'python3 tests/run_ci.py'
        },
        agent: mockLiveAgent
    }, {
        content: [
            {
                type: 'text',
                text: 'Traceback (most recent call last):\n  File "tests/run_ci.py", line 10\nAssertionError: failed'
            }
        ],
        isError: true
    }, async ()=>({
            kind: 'accept',
            content: [
                {
                    type: 'text',
                    text: 'Traceback (most recent call last):\n  File "tests/run_ci.py", line 10\nAssertionError: failed'
                }
            ],
            isError: true
        }));
    assert.ok(!crashedToolDecision.content[0].text.includes('<cot_step_hijack') && !crashedToolDecision.content[0].text.includes('<stagnation_circuit_breaker'), 'Single crashed tool call in v3.0 must NOT inject nagging CoT prose');
    const activeReadMsg = {
        id: 'read-active',
        role: 'tool',
        name: 'read',
        content: [
            {
                type: 'text',
                text: `<path>src/active.py</path>\n${'def active_fn():\n    return 42\n'.repeat(12)}`
            }
        ]
    };
    const staleReadMsg = {
        id: 'read-stale',
        role: 'tool',
        name: 'read',
        content: [
            {
                type: 'text',
                text: `<path>src/stale.py</path>\n${'def stale_fn():\n    return 0\n'.repeat(12)}`
            }
        ]
    };
    const distilledMsg = {
        id: 'distilled-1',
        role: 'tool',
        name: 'bash',
        content: [
            {
                type: 'text',
                text: `[工具输出已由提花织机脱水压缩 · 原文句柄 loom:ref#112233]\n${'• 核心报错: AssertionError\n'.repeat(10)}`
            }
        ]
    };
    const latestBashMsg = {
        id: 'bash-latest',
        role: 'tool',
        name: 'bash',
        content: [
            {
                type: 'text',
                text: 'Recent output'
            }
        ]
    };
    const foldCheck = engine.vault.foldSlidingWindowMessages([
        activeReadMsg,
        staleReadMsg,
        distilledMsg,
        latestBashMsg
    ], {
        keepRecentTools: 1,
        minCharsToFold: 180,
        staleFilePaths: [
            'src/stale.py'
        ]
    });
    assert.ok(!foldCheck.messages[0].content[0].text.includes('[滑动窗口历史观察已折叠'), 'Unmodified <path>src/active.py</path> read under 6000 chars must stay protected');
    assert.ok(foldCheck.messages[1].content[0].text.includes('[滑动窗口历史观察已折叠'), 'Stale <path>src/stale.py</path> read (modified by subsequent edit) must be folded');
    assert.ok(!foldCheck.messages[2].content[0].text.includes('[滑动窗口历史观察已折叠'), 'Already-distilled tool summary must be exempted from double-folding');
    const turn1User = hostPlugin.deepFreeze({
        id: 'u-turn-1',
        role: 'user',
        content: [
            {
                type: 'text',
                text: '第一轮请帮我检查 pipeline.ts'
            }
        ],
        source: {
            kind: 'user'
        }
    });
    const liveSessionObj = {
        surface: {
            nodes: []
        },
        events: []
    };
    const runtimeCtxMsg = hostPlugin.deepFreeze({
        id: 'rt-ctx-1',
        role: 'user',
        content: [
            {
                type: 'text',
                text: '<system-reminder>os: linux</system-reminder>'
            }
        ],
        source: {
            kind: 'plugin',
            plugin: '@deepseek-ai/dsh-agent-loop/runtime-context',
            form: 'snapshot'
        }
    });
    const turn1Step0 = await preStepWaterfall({
        messages: [
            turn1User
        ],
        turn: 1,
        step: 0,
        agent: {
            session: liveSessionObj
        }
    }, async ()=>({
            kind: 'enter',
            messages: [
                turn1User,
                runtimeCtxMsg
            ]
        }));
    assert.equal(turn1Step0.messages.length, 3, 'Turn 1 Step 0 in live session should preserve user + runtimeCtx + snapshotMsg');
    const turn1Snap = turn1Step0.messages[2];
    const turn1EmptyClaimStep = await preStepWaterfall({
        messages: [],
        turn: 1,
        step: 1,
        agent: {
            session: liveSessionObj
        }
    }, async ()=>({
            kind: 'enter',
            messages: []
        }));
    assert.equal(turn1EmptyClaimStep.messages.length, 0, 'Authentic dsh-agent-loop continuation step with empty claimed messages must return [] so turnEnds can break immediately');
    const turn1Tool = hostPlugin.deepFreeze({
        id: 't-turn-1',
        role: 'tool',
        name: 'bash',
        content: [
            {
                type: 'text',
                text: 'ok'
            }
        ]
    });
    const turn1Step1 = await preStepWaterfall({
        messages: [
            turn1User,
            turn1Snap,
            turn1Tool
        ],
        turn: 1,
        step: 1,
        agent: {
            session: liveSessionObj
        }
    }, async ()=>({
            kind: 'enter',
            messages: [
                turn1User,
                turn1Snap,
                turn1Tool
            ]
        }));
    assert.equal(turn1Step1.messages.length, 3, 'Turn 1 Step 1 continuation in live session should short-circuit without duplicating snapshotMsg');
    const turn2User = hostPlugin.deepFreeze({
        id: 'u-turn-2',
        role: 'user',
        content: [
            {
                type: 'text',
                text: '第二轮请帮我脱敏密钥 sk-turn2secret9876543210 并检查 vault.ts'
            }
        ],
        source: {
            kind: 'user'
        }
    });
    const turn2Step0 = await preStepWaterfall({
        messages: [
            turn1User,
            turn1Snap,
            turn1Tool,
            turn2User
        ],
        turn: 2,
        step: 0,
        agent: {
            session: liveSessionObj
        }
    }, async ()=>({
            kind: 'enter',
            messages: [
                turn1User,
                turn1Snap,
                turn1Tool,
                turn2User
            ]
        }));
    assert.equal(turn2Step0.messages.length, 5, 'Turn 2 Step 0 in live session must NOT short-circuit on Turn 1 history and must append a new Turn 2 snapshotMsg');
    assert.ok(turn2Step0.messages[3].content[0].text.includes('[REDACTED_SECRET]'), 'Turn 2 user message secret should be redacted in-place');
    console.log('   ✅ Zero-spoiler presets, Turn 2+ live session pre-step, stale-read folding, & crash guard verified.');
    console.log('\n8. Testing Multi-Stage CoT Hijacking, Aesthetic/Natural-Voice Presets & Parallel Progress Q&A...');
    const crashStepRes = await postToolWaterfall({
        name: 'bash',
        arguments: {
            command: 'python3 tests/run_ci.py'
        },
        agent: {
            session: liveSessionObj
        }
    }, {}, async ()=>({
            kind: 'accept',
            isError: true,
            content: [
                {
                    type: 'text',
                    text: 'AssertionError: expected 42 got 0'
                }
            ]
        }));
    assert.equal(crashStepRes.content[0].text, 'AssertionError: expected 42 got 0', 'Single error step in v3.0 should pass raw error signal cleanly without CoT micromanagement');
    const passStepRes = await postToolWaterfall({
        name: 'bash',
        arguments: {
            command: 'python3 -c "print(1234567890)"'
        },
        agent: {
            session: liveSessionObj
        }
    }, {}, async ()=>({
            kind: 'accept',
            isError: false,
            content: [
                {
                    type: 'text',
                    text: 'All unit checks passed (12/12).'
                }
            ]
        }));
    assert.equal(passStepRes.content[0].text, 'All unit checks passed (12/12).', 'Clean tool pass in v3.0 should stay 100% untouched without injecting convergence prose');
    const vinylBlackboard = new hostPlugin.TurnBlackboard({
        user_input: '帮我写一个独立黑胶唱片店的数字试听与私藏歌单网页（单文件 index.html，直接打开就能交互体验）。'
    });
    await engine.runStage('pre-step', presets, vinylBlackboard, {
        enableBreakpoints: false
    });
    const vinylPromptCtx = vinylBlackboard.getPromptContextSnapshot();
    assert.ok(vinylPromptCtx.includes('<cot_aesthetic_hijack mode="holistic-genre-true-multimodal-cognition"') && vinylPromptCtx.includes('[HOLISTIC_ART_DIRECTION_NORTH_STAR]') && vinylPromptCtx.includes('[GENRE_TRUE_SPATIAL_ARCHETYPE') && vinylPromptCtx.includes('[TYPOGRAPHIC_TENSION_AND_TACTILE_CRAFT') && vinylPromptCtx.includes('[ZERO_MICRO_COLLISION_GEOMETRY') && vinylPromptCtx.includes('[READABILITY_AND_CLEAN_DELIVERY') && vinylPromptCtx.includes('[ORGANIC_VITALITY_AND_REAL_INTERACTION'), 'Frontend UI task should activate aesthetic_engine and inject Genre-True Multimodal Aesthetic Cognition CoT Hijack');
    const vinylVision = vinylBlackboard.getVar('bb.aesthetic_vision');
    assert.ok(vinylVision.includes('PROTAGONIST_AND_MACRO_COMPOSITION') && vinylVision.includes('ATMOSPHERIC_WORLDVIEW_AND_TONE') && vinylVision.includes('EXPRESSIVE_SOUL_AND_VITALITY'), 'synthesize_bespoke_art_direction should derive a holistic protagonist & macro-composition north star');
    const bookBlackboard = new hostPlugin.TurnBlackboard({
        user_input: '帮我做一个独立书店的每日阅读摘录与手账排版页面（单文件 index.html，可交互切换与批注）。'
    });
    await engine.runStage('pre-step', presets, bookBlackboard, {
        enableBreakpoints: false
    });
    const bookVision = bookBlackboard.getVar('bb.aesthetic_vision');
    assert.ok(bookVision.includes('PROTAGONIST_AND_MACRO_COMPOSITION') && bookVision !== vinylVision, 'synthesize_bespoke_art_direction must dynamically adapt its holistic aesthetic north star per prompt');
    assert.ok(vinylPromptCtx.includes('<natural_communication_spec'), 'natural_voice preset should inject <natural_communication_spec>');
    vinylBlackboard.state.sys.last_response = '好吧，我认了，这不是简单的样式问题，而是布局结构问题。在这个过程中，我先后排查了3个CSS冲突并解决了网格错位问题。综上所述，看板已经全部做好了！';
    await engine.runStage('post-response', presets, vinylBlackboard, {
        enableBreakpoints: false
    });
    const polishedResp = vinylBlackboard.state.sys.last_response;
    assert.ok(!polishedResp.includes('我认了') && !polishedResp.includes('不是简单的样式问题，而是') && !polishedResp.includes('在这个过程中，我先后排查了') && !polishedResp.includes('综上所述'), `natural_voice post-response sanitizer must strip robotic clichés, got: ${polishedResp}`);
    const tmpAuditDir = path.join(process.cwd(), '.loom_aesthetic_audit_test_' + process.pid);
    fs.mkdirSync(tmpAuditDir, {
        recursive: true
    });
    try {
        fs.writeFileSync(path.join(tmpAuditDir, 'index.html'), '<html><style>body { background: #f5f5f5; color: #007bff; }</style><body><div>Static box</div></body></html>', 'utf8');
        vinylBlackboard.state.sys.workspace = tmpAuditDir;
        vinylBlackboard.advanceStep(1, {
            name: 'write',
            output: 'Created index.html',
            filePath: 'index.html'
        });
        const aestheticOnly = presets.filter((p)=>p.namespace === 'aesthetic_engine');
        await engine.runStage('post-tool', aestheticOnly, vinylBlackboard, {
            enableBreakpoints: false
        });
        assert.ok(vinylBlackboard.state.sys.last_tool_output.includes('[AESTHETIC_VITALITY_AUDIT: NEEDS_REFINEMENT]') && vinylBlackboard.state.sys.last_tool_output.includes('#007bff'), 'audit_aesthetic_vitality should flag lazy #007bff static markup');
        fs.writeFileSync(path.join(tmpAuditDir, 'index.html'), `<html><style>:root { --paper: #faf6f0; --ink: #1e1b18; --accent: #b85d3b; --muted: #6e655f; }
      body { font-family: Georgia, serif; letter-spacing: 0.02em; display: grid; grid-template-columns: 2fr 1fr; }
      .btn { transition: transform 0.2s ease; } .btn:hover { transform: scale(1.02); }</style>
      <body><svg viewBox="0 0 24 24"></svg><button class="btn" id="playBtn">Play</button>
      <script>document.getElementById('playBtn').addEventListener('click', () => {});</script></body></html>`, 'utf8');
        vinylBlackboard.advanceStep(2, {
            name: 'write',
            output: 'Updated index.html',
            filePath: 'index.html'
        });
        await engine.runStage('post-tool', aestheticOnly, vinylBlackboard, {
            enableBreakpoints: false
        });
        assert.ok(vinylBlackboard.state.sys.last_tool_output.includes('[AESTHETIC_VITALITY_AUDIT: PASS]'), 'audit_aesthetic_vitality should pass when custom tokens, typography, layout, affordances, and JS interactivity are present');
        vinylBlackboard.state.sys.artifact_xray = 'FILE=index.html | LINES=320 | CSS_VARS=12 | INTERACTIVE_BINDINGS=6\nDOM_LANDMARKS: main.stage, section.crate';
        vinylBlackboard.advanceStep(3, {
            name: 'edit',
            output: 'Edited index.html',
            filePath: 'index.html'
        });
        await engine.runStage('post-tool', presets, vinylBlackboard, {
            enableBreakpoints: false
        });
        assert.ok(vinylBlackboard.state.sys.last_tool_output.includes('phase="holistic_aesthetic_reflection"') && !vinylBlackboard.state.sys.last_tool_output.includes('phase="working_memory_reanchor"'), 'Frontend edit should append holistic aesthetic reflection without redundant working_memory_reanchor prose');
    } finally{
        fs.rmSync(tmpAuditDir, {
            recursive: true,
            force: true
        });
    }
    const bgPreset = parsePresetContent(`
namespace: "bg_test"
name: "Background Test"
version: "1.0.0"
enabled: true
priority: 40
variables: {}
nodes:
  - id: "bg_inject"
    name: "Background Inject"
    stage: "pre-step"
    enabled: true
    executionMode: "background"
    stepFilter: "step == 0"
    type: "inject"
    source:
      kind: "template"
      template: "BG_OK_{{sys.step_index}}"
    target:
      kind: "variable"
      key: "bg_val"
`);
    const bgBb = new hostPlugin.TurnBlackboard({
        user_input: 'test bg',
        step_index: '0'
    });
    const bgRun = await engine.runStage('pre-step', [
        bgPreset
    ], bgBb, {
        enableBreakpoints: false
    });
    assert.ok(bgRun.traces[0].summary.includes('background'), 'Background executionMode node should record non-blocking background launch trace');
    const activeInstance = hostPlugin.getActiveLoomInstance();
    assert.ok(activeInstance?.controller, 'Active Loom instance controller should be accessible');
    const progState = activeInstance.controller.getProgressState();
    assert.ok(progState.entries.length > 0 && progState.headline.length > 0, 'Progress copilot should record live step progress entries');
    const qaEntry = await activeInstance.controller.askProgressQuestion('现在做到哪一步了？改了哪些文件？');
    assert.ok(qaEntry.answer.length > 10 && !qaEntry.answer.includes('我认了'), 'Interactive progress Q&A should return a natural, informative answer');
    console.log('   ✅ Multi-stage CoT hijacking, aesthetic/natural-voice presets, background operators, & live progress Q&A verified.');
    console.log('\n9. Running Regression Tests for Reviewer Findings (UI Routes, Sim Progress, Live Edit Invalidation, Session Isolation, Hanging Script Cleanup)...');
    assert.ok(clientCode.includes('/api2/loom/progress') && clientCode.includes('/api2/loom/ask'), 'lib/client.js LoomProcessNodeView must query /api2/loom/progress and /api2/loom/ask');
    assert.ok(!clientCode.includes('/__loom__/api/progress') && !clientCode.includes('/__loom__/api/ask'), 'lib/client.js must not reference non-existent /__loom__/api/* routes');
    const simProgress = engine.progress.getState('studio-sim');
    assert.ok(simProgress.entries.length >= 3 && simProgress.phase.length > 0, 'runFullTurnSimulation must populate studio-sim progress timeline entries and phase');
    assert.ok(simProgress.entries.every((e)=>typeof e.digest === 'string' && e.digest.length > 0 && typeof e.cotHijackActive === 'string'), 'Each ProgressDigestEntry must expose digest and cotHijackActive for web/index.html rendering');
    const ctxPreset = presets.find((p)=>p.namespace === 'ctx_guard');
    const collectNode = ctxPreset.nodes.find((n)=>n.id === 'collect_workspace_info');
    assert.equal(collectNode?.executionMode, 'parallel', 'collect_workspace_info must have executionMode: "parallel"');
    assert.ok(String(summary.finalVariables['ctx_guard.raw_env_info'] || '').includes('[GIT_TRACKED_FILES]') && String(summary.finalVariables['ctx_guard.raw_env_info'] || '').includes('[SYMBOL_SKELETON]'), 'collect_workspace_info must output [GIT_TRACKED_FILES] and [SYMBOL_SKELETON] sections');
    const editInvalidationReplacedOps = [];
    const editInvalidationSession = {
        surface: {
            nodes: [
                {
                    startSeq: 1,
                    endSeq: 1,
                    event: {
                        seq: 1,
                        type: 'user/message',
                        data: {
                            role: 'user',
                            source: {
                                kind: 'user'
                            },
                            content: [
                                {
                                    type: 'text',
                                    text: 'Modify calc.py'
                                }
                            ]
                        }
                    }
                },
                {
                    startSeq: 2,
                    endSeq: 2,
                    event: {
                        seq: 2,
                        type: 'tool/result',
                        data: {
                            callId: 'call-read-calc',
                            name: 'read',
                            message: {
                                role: 'tool',
                                content: [
                                    {
                                        type: 'text',
                                        text: `<path>src/calc.py</path>\n${'def compute_tax(amount):\n    return amount * 0.15\n'.repeat(12)}`
                                    }
                                ]
                            }
                        }
                    }
                },
                {
                    startSeq: 3,
                    endSeq: 3,
                    event: {
                        seq: 3,
                        type: 'tool/call',
                        data: {
                            callId: 'call-edit-calc',
                            name: 'edit',
                            arguments: {
                                filePath: 'src/calc.py'
                            }
                        }
                    }
                },
                {
                    startSeq: 4,
                    endSeq: 4,
                    event: {
                        seq: 4,
                        type: 'tool/result',
                        data: {
                            callId: 'call-edit-calc',
                            name: 'edit',
                            message: {
                                role: 'tool',
                                content: [
                                    {
                                        type: 'text',
                                        text: 'Successfully edited src/calc.py'
                                    }
                                ]
                            }
                        }
                    }
                },
                {
                    startSeq: 5,
                    endSeq: 5,
                    event: {
                        seq: 5,
                        type: 'tool/result',
                        data: {
                            callId: 'call-bash-1',
                            name: 'bash',
                            message: {
                                role: 'tool',
                                content: [
                                    {
                                        type: 'text',
                                        text: 'pytest round 1 ok'
                                    }
                                ]
                            }
                        }
                    }
                },
                {
                    startSeq: 6,
                    endSeq: 6,
                    event: {
                        seq: 6,
                        type: 'tool/result',
                        data: {
                            callId: 'call-bash-2',
                            name: 'bash',
                            message: {
                                role: 'tool',
                                content: [
                                    {
                                        type: 'text',
                                        text: 'pytest round 2 ok'
                                    }
                                ]
                            }
                        }
                    }
                },
                {
                    startSeq: 7,
                    endSeq: 7,
                    event: {
                        seq: 7,
                        type: 'tool/result',
                        data: {
                            callId: 'call-bash-3',
                            name: 'bash',
                            message: {
                                role: 'tool',
                                content: [
                                    {
                                        type: 'text',
                                        text: 'pytest round 3 ok'
                                    }
                                ]
                            }
                        }
                    }
                }
            ]
        },
        append (type, data, options) {
            editInvalidationReplacedOps.push({
                type,
                data,
                options
            });
        }
    };
    await postToolWaterfall({
        callId: 'call-bash-3',
        name: 'bash',
        arguments: {
            command: 'pytest'
        },
        agent: {
            session: editInvalidationSession
        }
    }, {}, async ()=>({
            kind: 'accept',
            isError: false,
            content: [
                {
                    type: 'text',
                    text: 'pytest round 3 ok'
                }
            ]
        }));
    assert.ok(editInvalidationReplacedOps.some((op)=>op.options?.surfaceOp?.startSeq === 2), 'Live V4 session <path>src/calc.py</path> read at seq 2 must be invalidated and folded after edit at seq 3');
    const writeEnvelopeFold = engine.vault.foldSlidingWindowMessages([
        {
            id: 'r-1',
            role: 'tool',
            name: 'read',
            content: [
                {
                    type: 'text',
                    text: `<path>src/mod.py</path>\n${'x = 1\n'.repeat(45)}`
                }
            ]
        },
        {
            id: 'w-2',
            role: 'tool',
            name: 'write',
            content: [
                {
                    type: 'text',
                    text: '<path>src/mod.py</path>\n<type>file</type>\n<content>\nUpdated file\n</content>'
                }
            ]
        },
        {
            id: 'b-3',
            role: 'tool',
            name: 'bash',
            content: [
                {
                    type: 'text',
                    text: 'done'
                }
            ]
        }
    ], {
        keepRecentTools: 1,
        minCharsToFold: 150
    });
    assert.ok(writeEnvelopeFold.messages[0].content[0].text.includes('[滑动窗口历史观察已折叠'), 'vault.foldSlidingWindowMessages must invalidate and fold <path>src/mod.py</path> read when followed by V4 write confirmation envelope');
    activeInstance.engine.progress.resetTurn('Session Alpha Task: Refactor auth.ts', 'session-alpha');
    activeInstance.engine.progress.recordStepProgress({
        sessionId: 'session-alpha',
        stepIndex: 1,
        phase: 'editing',
        toolName: 'edit',
        toolOutputPreview: 'Updated auth.ts',
        blackboard: new hostPlugin.TurnBlackboard({
            user_input: 'Session Alpha Task: Refactor auth.ts',
            step_index: '1',
            last_tool_name: 'edit'
        })
    });
    activeInstance.engine.progress.resetTurn('Session Beta Task: Optimize db.py', 'session-beta');
    activeInstance.engine.progress.recordStepProgress({
        sessionId: 'session-beta',
        stepIndex: 1,
        phase: 'exploring',
        toolName: 'read',
        toolOutputPreview: 'Read db.py',
        blackboard: new hostPlugin.TurnBlackboard({
            user_input: 'Session Beta Task: Optimize db.py',
            step_index: '1',
            last_tool_name: 'read'
        })
    });
    assert.equal(activeInstance.controller.getProgressState('session-alpha').activeTask, 'Session Alpha Task: Refactor auth.ts', 'Session Alpha progress must not be overwritten by Session Beta resetTurn');
    assert.equal(activeInstance.controller.getProgressState('session-beta').activeTask, 'Session Beta Task: Optimize db.py', 'Session Beta progress must be isolated');
    const alphaAns = await activeInstance.controller.askProgressQuestion('当前任务是什么？', 'session-alpha');
    assert.ok(alphaAns.answer.includes('Session Alpha Task'), 'askProgressQuestion with sessionId must answer using that session bucket');
    const postRespListener = eventListeners.get('agent/post-response');
    const mockPostRespCtx = {
        agent: {
            session: liveSessionObj
        },
        content: [
            {
                type: 'text',
                text: '问题不在于缓存大小而是淘汰策略。在这个过程中，解决了死锁隐患。现在可以直接运行啦！'
            }
        ]
    };
    await postRespListener(mockPostRespCtx, async ()=>mockPostRespCtx);
    const cleanedBlockText = mockPostRespCtx.content[0].text;
    assert.ok(!cleanedBlockText.includes('不在于缓存大小而是') && !cleanedBlockText.includes('在这个过程中，解决了'), `agent/post-response must sanitize array content blocks and broadened clichés, got: ${cleanedBlockText}`);
    const verifierPreset = presets.find((p)=>p.namespace === 'verifier');
    const execScriptsNode = verifierPreset.nodes.find((n)=>n.id === 'execute_verifier_scripts');
    const hangBb = new hostPlugin.TurnBlackboard({
        user_input: 'test hang cleanup',
        last_assistant_text: 'done',
        last_tool_name: 'bash',
        last_tool_output: 'ok'
    });
    hangBb.setVar('verifier.cot_and_scripts', '<cot_phase_1_checklist>\n- STATIC_VERDICT: PASS\n- STATIC_ISSUES: NONE\n</cot_phase_1_checklist>\n<cot_phase_2_test_scripts>\n```python\n# @verify CHK-HANG\nimport time\nwhile True:\n    time.sleep(0.1)\n```\n</cot_phase_2_test_scripts>');
    const tHang0 = Date.now();
    await engine.runStage('turn-stopping', [
        {
            ...verifierPreset,
            nodes: [
                execScriptsNode
            ]
        }
    ], hangBb, {
        enableBreakpoints: false
    });
    const hangElapsedMs = Date.now() - tHang0;
    const hangReport = String(hangBb.state.sys.turn_stop_feedback || '');
    assert.ok(hangReport.includes('<peer_verification_gate_failure>') && hangReport.includes('❌ [FAIL | CHK-HANG]') && !hangReport.includes('[Script Execution Notice'), `Hanging verifier script should be caught by inner timeout and reported as FAIL in sys.turn_stop_feedback, got: ${hangReport}`);
    assert.ok(hangElapsedMs < 14000, `Hanging verifier script should time out in ~6.5s (took ${hangElapsedMs}ms)`);
    const leftoverTmpFiles = fs.readdirSync(process.cwd()).filter((f)=>f.startsWith('.loom_verify_tmp_'));
    assert.equal(leftoverTmpFiles.length, 0, `All .loom_verify_tmp_* files must be cleaned up after timeout, found: ${leftoverTmpFiles.join(', ')}`);
    const budgetBb = new hostPlugin.TurnBlackboard({
        user_input: 'solve long optimization task',
        budget_sec: '400',
        turnStartedAtMs: Date.now() - 200 * 1000
    });
    budgetBb.advanceStep(1, {
        name: 'bash',
        output: 'step 1 ok',
        isError: false
    });
    assert.equal(budgetBb.state.sys.needs_budget_wrapup, 'false', '50% elapsed must stay silent');
    const lateBudgetBb = new hostPlugin.TurnBlackboard({
        user_input: 'solve long optimization task',
        budget_sec: '400',
        turnStartedAtMs: Date.now() - 310 * 1000
    });
    lateBudgetBb.advanceStep(5, {
        name: 'bash',
        output: 'step 5 ok',
        isError: false
    });
    assert.equal(lateBudgetBb.state.sys.needs_budget_wrapup, 'true', '77.5% elapsed must trigger needs_budget_wrapup == true');
    await engine.runStage('post-tool', presets, lateBudgetBb, {
        enableBreakpoints: false
    });
    assert.ok(lateBudgetBb.state.sys.last_tool_output.includes('<wallclock_budget_alert') && lateBudgetBb.state.sys.last_tool_output.includes('[WALL_CLOCK_BUDGET_ALERT]'), 'Wall-clock budget alert must append <wallclock_budget_alert> when >= 75% budget is consumed');
    lateBudgetBb.advanceStep(6, {
        name: 'bash',
        output: 'step 6 ok',
        isError: false
    });
    assert.equal(lateBudgetBb.state.sys.needs_budget_wrapup, 'false', 'Wall-clock budget alert must fire at most ONCE per turn');
    const stagBb = new hostPlugin.TurnBlackboard({
        user_input: 'fix solver crash'
    });
    stagBb.advanceStep(1, {
        name: 'bash',
        output: 'Traceback (most recent call last):\nError 1',
        isError: true
    });
    stagBb.advanceStep(2, {
        name: 'bash',
        output: 'Traceback (most recent call last):\nError 2',
        isError: true
    });
    stagBb.advanceStep(3, {
        name: 'bash',
        output: 'Traceback (most recent call last):\nError 3',
        isError: true
    });
    assert.equal(stagBb.state.sys.is_stagnating, 'false', '3 errors in TDD should stay silent without interrupting native RL');
    stagBb.advanceStep(4, {
        name: 'bash',
        output: 'Traceback (most recent call last):\nError 4',
        isError: true
    });
    assert.equal(stagBb.state.sys.consecutive_error_steps, '4');
    assert.equal(stagBb.state.sys.is_stagnating, 'true');
    await engine.runStage('post-tool', presets, stagBb, {
        enableBreakpoints: false
    });
    assert.ok(stagBb.state.sys.last_tool_output.includes('<stagnation_circuit_breaker') && stagBb.state.sys.last_tool_output.includes('STAGNATION_ALERT'), '4 consecutive crashes must trigger <stagnation_circuit_breaker>');
    const strayPath = path.join(process.cwd(), '.stray_verifier_probe_artifact.tmp');
    if (fs.existsSync(strayPath)) fs.unlinkSync(strayPath);
    const strayBb = new hostPlugin.TurnBlackboard({
        user_input: 'test stray cleanup',
        last_assistant_text: 'done',
        last_tool_name: 'bash',
        last_tool_output: 'ok'
    });
    strayBb.setVar('verifier.cot_and_scripts', '<cot_phase_1_checklist>\n- STATIC_VERDICT: PASS\n- STATIC_ISSUES: NONE\n</cot_phase_1_checklist>\n<cot_phase_2_test_scripts>\n```python\n# @verify CHK-STRAY\nopen(".stray_verifier_probe_artifact.tmp", "w").write("leak")\nprint("PASS")\n```\n</cot_phase_2_test_scripts>');
    await engine.runStage('turn-stopping', [
        {
            ...verifierPreset,
            nodes: [
                execScriptsNode
            ]
        }
    ], strayBb, {
        enableBreakpoints: false
    });
    assert.ok(strayBb.state.sys.turn_stop_feedback === '' && !fs.existsSync(strayPath), 'execute_verifier_scripts must unlink stray probe files created during verification and emit empty turn_stop_feedback on PASS');
    const backendBuildBb = new hostPlugin.TurnBlackboard({
        user_input: 'BUILD the C++ telemetry parser and strip HTML tags for GUID records.'
    });
    await engine.runStage('pre-step', presets, backendBuildBb, {
        enableBreakpoints: false
    });
    assert.ok(!backendBuildBb.getPromptContextSnapshot().includes('<cot_aesthetic_hijack'), 'Backend prompt containing BUILD/HTML/telemetry must NOT false-trigger aesthetic_engine');
    const cppErrLog = 'src/solver.cpp:42:13: error: no matching function for call to "solve"\n' + '  note: candidate expects 2 arguments, 1 provided\n'.repeat(20);
    const cppBb = new hostPlugin.TurnBlackboard({
        user_input: 'compile c++ solver',
        last_tool_name: 'bash',
        last_tool_output: cppErrLog,
        tool_is_error: 'true'
    });
    assert.equal(cppBb.state.sys.is_distillable_tool_log, 'true', 'C/C++ compiler error > 900 chars must trigger is_distillable_tool_log === true');
    const rawWsDiffDir = path.join(os.tmpdir(), `.loom_v30_wsdiff_test_${process.pid}`);
    fs.mkdirSync(rawWsDiffDir, {
        recursive: true
    });
    const wsDiffDir = fs.realpathSync(rawWsDiffDir);
    const snapHash = crypto.createHash('md5').update(wsDiffDir).digest('hex').slice(0, 12);
    const snapJsonPath = path.join(os.tmpdir(), `.loom_init_ws_${snapHash}.json`);
    try {
        if (fs.existsSync(snapJsonPath)) fs.unlinkSync(snapJsonPath);
        fs.writeFileSync(path.join(wsDiffDir, 'existing.py'), 'def run():\n    return 1\n', 'utf8');
        const wsBb = new hostPlugin.TurnBlackboard({
            user_input: 'write quine.vim and fix existing.py without leaving stray artifacts',
            workspace: wsDiffDir
        });
        const collectWsNode = ctxPreset.nodes.find((n)=>n.id === 'collect_workspace_info');
        await engine.runStage('pre-step', [
            {
                ...ctxPreset,
                nodes: [
                    collectWsNode
                ]
            }
        ], wsBb, {
            enableBreakpoints: false
        });
        assert.ok(fs.existsSync(snapJsonPath), 'collect_workspace_info must create Step-0 .loom_init_ws_<md5>.json snapshot');
        fs.writeFileSync(path.join(wsDiffDir, 'quine.vim'), 'let s = "readfile(\'quine.vim\')"\n', 'utf8');
        fs.writeFileSync(path.join(wsDiffDir, 'test_results.json'), '{"score": 100}', 'utf8');
        wsBb.setVar('verifier.cot_and_scripts', [
            '<cot_phase_1_checklist>',
            '- STATIC_VERDICT: REJECT',
            '- STATIC_ISSUES: 1) quine.vim 违规调用 readfile 读取自身源文件；2) 工作区残留非需求文件 test_results.json',
            '</cot_phase_1_checklist>',
            '<cot_phase_2_test_scripts>',
            '```python',
            '# @verify CHK-WS',
            'import existing',
            'assert existing.run() == 1',
            'print("PASS")',
            '```',
            '</cot_phase_2_test_scripts>'
        ].join('\n'));
        const collectModNode = verifierPreset.nodes.find((n)=>n.id === 'collect_modified_code_for_verifier');
        await engine.runStage('turn-stopping', [
            {
                ...verifierPreset,
                nodes: [
                    collectModNode,
                    execScriptsNode
                ]
            }
        ], wsBb, {
            enableBreakpoints: false
        });
        const snapCode = String(wsBb.getVar('verifier.workspace_code_snapshot'));
        const gateFeedback = String(wsBb.state.sys.turn_stop_feedback);
        assert.ok(snapCode.includes('[WORKSPACE_NEW_FILES_DIFF]') && snapCode.includes('test_results.json') && snapCode.includes('=== FILE: quine.vim [NEW]') && snapCode.includes('readfile'), `collect_modified_code_for_verifier v3.0 must capture non-standard UTF-8 files (.vim) and [WORKSPACE_NEW_FILES_DIFF], got: ${snapCode.slice(0, 320)}`);
        assert.ok(gateFeedback.includes('<peer_verification_gate_failure>') && gateFeedback.includes('quine.vim 违规调用 readfile') && gateFeedback.includes('test_results.json'), `STATIC_VERDICT: REJECT must produce <peer_verification_gate_failure> even when Python script passed, got: ${gateFeedback}`);
        const capturedStreamCalls = [];
        const peerEvents = new Map();
        const peerRawCtx = {
            systemPrompt: {
                section: ()=>()=>{}
            },
            tools: {
                register: ()=>()=>{}
            },
            workingDirectory: {
                ensure: async ()=>wsDiffDir
            },
            agentDefaultModel: {
                currentSelection: ()=>({
                        provider: 'deepseek-official',
                        model: 'deepseek-flash',
                        reasoningEffort: 'high'
                    })
            },
            llm: {
                async *stream (req) {
                    capturedStreamCalls.push(req);
                    yield {
                        type: 'text-delta',
                        delta: [
                            '<cot_phase_1_checklist>',
                            '- STATIC_VERDICT: REJECT',
                            '- STATIC_ISSUES: 工作区遗留了非任务要求的 test_results.json，请清理。',
                            '</cot_phase_1_checklist>',
                            '<cot_phase_2_test_scripts>',
                            '</cot_phase_2_test_scripts>'
                        ].join('\n')
                    };
                }
            },
            on (ev, fn) {
                peerEvents.set(ev, fn);
                return ()=>{};
            },
            get (k) {
                return peerRawCtx[k];
            }
        };
        hostPlugin.apply(peerRawCtx, {
            enableBreakpoints: false
        });
        const peerInjected = [];
        const peerAgent = {
            session: {
                id: 'sess-peer-v3',
                events: [
                    {
                        seq: 1,
                        type: 'tool/call',
                        data: {
                            turn: 1,
                            name: 'bash',
                            arguments: {}
                        }
                    }
                ],
                surface: {
                    nodes: []
                }
            },
            inject (m) {
                peerInjected.push(m);
            }
        };
        const peerTurnStop = peerEvents.get('agent/turn-stopping');
        await peerTurnStop({
            turn: 1,
            agent: peerAgent
        });
        assert.equal(capturedStreamCalls.length, 1, 'Peer-Reasoner Gate should invoke dshLlm.stream once');
        assert.equal(capturedStreamCalls[0].provider, 'deepseek-official');
        assert.equal(capturedStreamCalls[0].model, 'deepseek-flash');
        assert.equal(capturedStreamCalls[0].reasoningEffort, 'high', 'Peer-Reasoner Gate MUST pass reasoningEffort: "high" (not "off"!) to dshLlm.stream');
        assert.equal(capturedStreamCalls[0].temperature, undefined, 'Peer-Reasoner Gate MUST omit temperature when thinking (reasoningEffort: "high") is enabled');
        assert.equal(peerInjected.length, 1, 'REJECT verdict must inject 1 continuation message via agent.inject');
        assert.equal(peerInjected[0].source.kind, 'plugin:dsh-loom');
        assert.equal(peerInjected[0].source.form, 'turn-stop-gate');
        assert.ok(Object.isFrozen(peerInjected[0]), 'Injected turn-stop-gate message must be deep-frozen');
        assert.ok(peerInjected[0].content[0].text.includes('<peer_verification_gate_failure>') && peerInjected[0].content[0].text.includes('test_results.json'), 'Injected turn-stop-gate message must carry the exact Peer-Reasoner failure report');
        await peerTurnStop({
            turn: 1,
            agent: peerAgent
        });
        assert.equal(capturedStreamCalls.length, 1, 'Second agent/turn-stopping in the same turn must be blocked by 1-shot circuit breaker');
        assert.equal(peerInjected.length, 1);
    } finally{
        try {
            if (fs.existsSync(snapJsonPath)) fs.unlinkSync(snapJsonPath);
        } catch  {}
        fs.rmSync(wsDiffDir, {
            recursive: true,
            force: true
        });
        const cwdHash = crypto.createHash('md5').update(process.cwd()).digest('hex').slice(0, 12);
        const cwdSnap = path.join(os.tmpdir(), `.loom_init_ws_${cwdHash}.json`);
        if (fs.existsSync(cwdSnap)) fs.unlinkSync(cwdSnap);
    }
    console.log('   ✅ v3.0 Peer-Reasoner reasoningEffort="high", UTF-8 .vim capture, Wall-Clock Alert, & 1-shot Turn-Stopping Gate verified!');
    console.log('🧪 [Extra] Testing v4.0 Headless Browser Visual Probe (CDP) & Visual Closed-Loop Turn-Stopping Gate...');
    const visualTestDir = path.join(os.tmpdir(), `.loom_v40_visual_gate_test_${process.pid}`);
    fs.mkdirSync(visualTestDir, {
        recursive: true
    });
    try {
        fs.writeFileSync(path.join(visualTestDir, 'index.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        body { margin: 0; background: #faf7f0; color: #1f1b18; font-family: Georgia, serif; }
        .hdr { position: relative; padding: 24px; width: 320px; }
        h1 { margin: 0; font-size: 28px; width: 240px; height: 48px; }
        .overlap-seal { position: absolute; left: 32px; top: 26px; width: 140px; height: 42px; background: #c0392b; color: #fff; }
        .ghost-caption { color: #efeae0; background: #faf7f0; font-size: 15px; }
        canvas { width: 420px; height: 220px; display: block; }
      </style></head><body>
        <div class="hdr">
          <h1>Interactive Studio</h1>
          <div class="overlap-seal">STAMP OVERLAP</div>
        </div>
        <p class="ghost-caption">Unreadable washed-out caption text</p>
        <canvas id="stage" width="420" height="220"></canvas>
        <button id="deadBtn">Trigger</button>
      </body></html>`, 'utf8');
        const feDefectiveBb = new hostPlugin.TurnBlackboard({
            user_input: '帮我做一个单文件交互画布工作台 index.html',
            workspace: visualTestDir
        });
        assert.equal(feDefectiveBb.state.sys.is_frontend_task, 'true', 'index.html prompt must set is_frontend_task === true');
        await engine.runStage('turn-stopping', presets, feDefectiveBb, {
            enableBreakpoints: false
        });
        const defectiveProbeOut = feDefectiveBb.getVar('aesthetic_engine.visual_probe_and_code');
        const defectiveFeedback = feDefectiveBb.state.sys.turn_stop_feedback;
        if (!defectiveProbeOut.includes('[BROWSER_UNAVAILABLE]')) {
            assert.ok(defectiveProbeOut.includes('status="DEFECTS_DETECTED"') && defectiveProbeOut.includes('对比度过低') && defectiveProbeOut.includes('物理重叠') && defectiveProbeOut.includes('处于空白未渲染或零尺寸状态') && defectiveProbeOut.includes('SCREENSHOT_PATH:'), `Real Headless Browser Probe must detect low contrast, sibling overlap, blank canvas, and capture SCREENSHOT_PATH, got:\n${defectiveProbeOut.slice(0, 900)}`);
            assert.ok(defectiveFeedback.includes('<peer_verification_gate_failure>') && defectiveFeedback.includes('[MULTIMODAL_VISUAL_GATE_REJECTED'), `Defective frontend HTML must trigger [MULTIMODAL_VISUAL_GATE_REJECTED], got:\n${defectiveFeedback}`);
        }
        fs.writeFileSync(path.join(visualTestDir, 'index.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        body { margin: 0; padding: 24px; background: #faf7f0; color: #1c1917; font-family: Georgia, serif; }
        .hdr { display: flex; align-items: center; justify-content: space-between; gap: 24px; max-width: 760px; margin-bottom: 16px; }
        h1 { margin: 0; font-size: 34px; color: #1c1917; }
        .clean-seal { padding: 6px 12px; background: #9b2c2c; color: #ffffff; font-size: 13px; }
        .crisp-caption { color: #3f3a34; font-size: 15px; margin-bottom: 16px; }
        canvas { width: 480px; height: 240px; display: block; border: 1px solid #d6cfc2; margin-bottom: 16px; }
        button { padding: 8px 16px; background: #1c1917; color: #faf7f0; border: none; cursor: pointer; }
      </style></head><body>
        <div class="hdr">
          <h1>Interactive Studio</h1>
          <span class="clean-seal">EDITION 01</span>
        </div>
        <p class="crisp-caption" id="statusTxt">Mode: Harmonic Wave</p>
        <canvas id="stage" width="480" height="240"></canvas>
        <button id="liveBtn">Switch Harmonic</button>
        <script>
          const cv = document.getElementById('stage');
          const ctx = cv.getContext('2d');
          let mode = 1;
          function draw() {
            ctx.fillStyle = '#181614';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.strokeStyle = mode === 1 ? '#e07a5f' : '#81b29a';
            ctx.lineWidth = 3;
            ctx.beginPath();
            for (let x = 0; x < cv.width; x += 4) {
              const y = 120 + Math.sin((x / 36) * mode) * 65;
              if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
          draw();
          document.getElementById('liveBtn').addEventListener('click', () => {
            mode = mode === 1 ? 2 : 1;
            document.getElementById('statusTxt').textContent = 'Mode: Harmonic ' + mode;
            draw();
          });
        </script>
      </body></html>`, 'utf8');
        const feCleanBb = new hostPlugin.TurnBlackboard({
            user_input: '帮我做一个单文件交互画布工作台 index.html',
            workspace: visualTestDir
        });
        await engine.runStage('turn-stopping', presets, feCleanBb, {
            enableBreakpoints: false
        });
        const cleanProbeOut = feCleanBb.getVar('aesthetic_engine.visual_probe_and_code');
        if (!cleanProbeOut.includes('[BROWSER_UNAVAILABLE]')) {
            assert.ok(cleanProbeOut.includes('status="CLEAN_PASS"') && cleanProbeOut.includes('真实点击压测=1/1'), `Repaired HTML must achieve CLEAN_PASS with live click mutation in Headless Browser Probe, got:\n${cleanProbeOut.slice(0, 900)}`);
            assert.equal(feCleanBb.state.sys.turn_stop_feedback, '', 'Clean frontend deliverable must emit empty turn_stop_feedback (0 extra steps)');
        }
    } finally{
        fs.rmSync(visualTestDir, {
            recursive: true,
            force: true
        });
    }
    console.log('   ✅ v4.1 Headless Browser Visual Probe (overlap + contrast + blank-canvas + live click mutation + PNG capture) verified!');
    console.log('\n11. Testing Native DeepSeek Multimodal Attachment Plumbing (attachments.saveImage -> dshLlm.stream & agent.inject)...');
    const mmTestDir = path.join(process.cwd(), '.loom_mm_test_' + process.pid);
    fs.mkdirSync(mmTestDir, {
        recursive: true
    });
    try {
        fs.writeFileSync(path.join(mmTestDir, 'index.html'), '<!DOCTYPE html><html><body style="background:#fff"><p style="color:#eee">Low contrast</p></body></html>', 'utf8');
        const savedAttachments = [];
        const streamedMessages = [];
        const injectedMessages = [];
        const mmHooks = {};
        const mmServices = {
            workingDirectory: {
                ensure: async ()=>mmTestDir
            },
            attachments: {
                async saveImage (input) {
                    const ref = {
                        attachmentId: `att_mm_${savedAttachments.length + 1}`,
                        mediaType: input.mediaType,
                        bytes: input.data.byteLength,
                        width: 1440,
                        height: 900,
                        ...input.name ? {
                            name: input.name
                        } : {}
                    };
                    savedAttachments.push(ref);
                    return ref;
                }
            },
            agentDefaultModel: {
                currentSelection: ()=>({
                        provider: 'deepseek',
                        model: 'deepseek-flash',
                        reasoningEffort: 'high'
                    })
            },
            llm: {
                async *stream (opts) {
                    streamedMessages.push(opts);
                    const sys = String(opts.system || opts.systemPrompt || '');
                    const usrTxt = JSON.stringify(opts.messages || '');
                    if (sys.includes('[VISUAL_ART_DIRECTOR_TURN_STOP_GATE_SPEC]')) {
                        yield {
                            type: 'text-delta',
                            delta: '<visual_gate_audit>\n- VISUAL_VERDICT: REJECT\n- VISUAL_FIX_DIRECTIVES: 实测截图可见灰字对比度不足，请将正文字色加深至 #1c1917。\n</visual_gate_audit>'
                        };
                    } else if (usrTxt.includes('[CARTRIDGE_ROUTER_SPEC]')) {
                        yield {
                            type: 'text-delta',
                            delta: '{"archetype":"EDITORIAL_PRESS","surface_polarity":"WARM_PAPER_LIGHT","interaction_density":"EDITORIAL_NARRATIVE_SCROLL"}'
                        };
                    } else {
                        yield {
                            type: 'text-delta',
                            delta: '1. [PROTAGONIST_AND_MACRO_COMPOSITION]: OK'
                        };
                    }
                }
            }
        };
        const mmCtx = {
            systemPrompt: {
                section () {}
            },
            tools: {
                register () {}
            },
            get: (svc)=>mmServices[svc],
            on: (ev, fn)=>{
                if (!mmHooks[ev]) mmHooks[ev] = [];
                mmHooks[ev].push(fn);
            }
        };
        const builtLib = await import('../lib/index.js');
        builtLib.apply(mmCtx, {
            studioPort: 0
        });
        const mmAgent = {
            sessionId: 'sess_mm_vision_1',
            workspace: mmTestDir,
            session: {
                header: {
                    id: 'sess_mm_vision_1'
                },
                snapshotEvents: ()=>[
                        {
                            type: 'tool/call',
                            data: {
                                turn: 1,
                                name: 'write'
                            }
                        }
                    ]
            },
            inject: (msg)=>injectedMessages.push(msg)
        };
        await mmHooks['agent/pre-step'][0]({
            agent: mmAgent,
            turn: 1,
            messages: [
                {
                    id: 'u_mm_1',
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: '帮我做一个单文件交互画谱网页 index.html'
                        }
                    ],
                    source: {
                        kind: 'user'
                    }
                }
            ]
        }, async ()=>({
                kind: 'enter',
                messages: [
                    {
                        id: 'u_mm_1',
                        role: 'user',
                        content: [
                            {
                                type: 'text',
                                text: '帮我做一个单文件交互画谱网页 index.html'
                            }
                        ],
                        source: {
                            kind: 'user'
                        }
                    }
                ]
            }));
        await mmHooks['agent/turn-stopping'][0]({
            agent: mmAgent,
            turn: 1
        });
        const gateStreamCall = streamedMessages.find((m)=>String(m.system || '').includes('[VISUAL_ART_DIRECTOR_TURN_STOP_GATE_SPEC]'));
        assert.ok(gateStreamCall, 'turn-stopping must invoke visual_art_director_gate via dshLlm.stream');
        const gateBlocks = gateStreamCall.messages[0].content;
        const gateImageBlocks = gateBlocks.filter((b)=>b.type === 'image');
        assert.ok(gateImageBlocks.length >= 1 && gateImageBlocks[0].attachment?.attachmentId?.startsWith('att_mm_'), `visual_art_director_gate must pass durable { type: "image", attachment } blocks to dshLlm.stream, got: ${JSON.stringify(gateBlocks).slice(0, 400)}`);
        assert.equal(injectedMessages.length, 1, 'turn-stopping REJECT must inject 1 continuation message');
        const injectedImgBlocks = injectedMessages[0].content.filter((b)=>b.type === 'image');
        assert.ok(injectedImgBlocks.length >= 1, 'turn-stopping REJECT continuation message must also attach rendered PNG screenshots for the main model');
    } finally{
        fs.rmSync(mmTestDir, {
            recursive: true,
            force: true
        });
    }
    console.log('   ✅ Native DeepSeek Multimodal Attachment Plumbing (dshLlm.stream + agent.inject) verified!');
    console.log('\n12. Testing v5.0 Session Continuity (0ms Turn 2+ Reuse), Cartridge Router, Brownfield DNA, Studio v5 & npm pack...');
    {
        const v5Engine = new LoomPipelineEngine();
        const v5Presets = new PresetStore(presetsDir).getPresets();
        const simWs = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v5-sim-ws-'));
        const sharedSessionStore = {};
        try {
            const turn1 = await v5Engine.runFullTurnSimulation(v5Presets, {
                userInput: '设计一台博朗风格四轨磁带循环采样器面板 index.html，带模拟 VU 表与旋钮',
                workspace: simWs,
                enableBreakpoints: false,
                turnIndex: 1,
                sessionStore: sharedSessionStore
            });
            assert.ok(sharedSessionStore.aesthetic_vision && sharedSessionStore.aesthetic_vision.length > 20, 'Turn 1 must persist aesthetic_vision into sessionStore');
            const turn1PreAux = turn1.traces.filter((t)=>t.stage === 'pre-step' && t.nodeType === 'aux_model' && t.status === 'executed');
            assert.equal(turn1PreAux.length, 1, 'Turn 1 frontend task runs art direction AuxModel without archived cartridge router');
            const turn2 = await v5Engine.runFullTurnSimulation(v5Presets, {
                userInput: '给第 3 轨再加一个反向播放拨杆和磁带磨损滤波开关',
                workspace: simWs,
                enableBreakpoints: false,
                turnIndex: 2,
                sessionStore: sharedSessionStore,
                sessionFilesTouched: 'index.html'
            });
            const turn2PreAux = turn2.traces.filter((t)=>t.stage === 'pre-step' && t.nodeType === 'aux_model' && t.status === 'executed');
            assert.equal(turn2PreAux.length, 0, 'Turn 2+ iterative frontend turn MUST execute ZERO pre-step AuxModel calls (0ms session.* reuse!)');
            assert.ok(turn2.finalSystemPrompt.includes('Turn #2') && turn2.finalSystemPrompt.includes(sharedSessionStore.aesthetic_vision.slice(0, 30)), 'Turn 2+ must still weave the locked session.aesthetic_vision at 0ms!');
        } finally{
            fs.rmSync(simWs, {
                recursive: true,
                force: true
            });
        }
        const { scanWorkspaceBrownfieldDna } = await import('./engine/blackboard.ts');
        const bfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-bf-test-'));
        try {
            fs.writeFileSync(path.join(bfDir, 'styles.css'), ':root { --braun-chassis: #e8e4dc; --rams-orange: #ea580c; --dial-ink: #1c1917; }\nbody { font-family: "DIN Alternate", monospace; }', 'utf8');
            const bfScan = scanWorkspaceBrownfieldDna(bfDir);
            assert.equal(bfScan.mode, 'brownfield', 'Workspace with existing CSS must be detected as brownfield');
            assert.ok(bfScan.summary.includes('--braun-chassis') && bfScan.summary.includes('--rams-orange'), `Brownfield DNA must lock existing custom CSS tokens, got: ${bfScan.summary}`);
        } finally{
            fs.rmSync(bfDir, {
                recursive: true,
                force: true
            });
        }
        const { startStudioServer } = await import('./server/studio-server.ts');
        const stDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-studio-v5-'));
        const shotFile = path.join(stDir, 'demo-shot.png');
        fs.writeFileSync(shotFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
        const v5Store = new PresetStore(presetsDir);
        const { server: srv, controller: v5Ctrl } = startStudioServer({
            port: 0,
            store: v5Store,
            engine: v5Engine,
            galleryDir: path.join(stDir, 'gallery')
        });
        v5Ctrl.recordGateRun({
            sessionId: 's_test_v5',
            turnIndex: 1,
            gateRound: 1,
            kind: 'multimodal_visual',
            archetype: 'TACTILE_HARDWARE',
            verdict: 'PASS',
            durationMs: 420,
            probeStatus: 'CLEAN_PASS',
            sourceScreenshots: [
                {
                    filePath: shotFile,
                    label: 'Desktop_1440x900_FirstFold'
                }
            ]
        });
        try {
            await new Promise((resolve)=>{
                if (srv.listening) resolve();
                else srv.once('listening', ()=>resolve());
            });
            const addr = srv.address();
            const base = `http://127.0.0.1:${addr.port}`;
            const profRes = await fetch(`${base}/api/profiles`).then((r)=>r.json());
            assert.equal(profRes.profiles.length, 3, 'Studio /api/profiles must expose 3 clean working modes');
            const gateRes = await fetch(`${base}/api/gate-runs`).then((r)=>r.json());
            assert.equal(gateRes.gateRuns.length, 1, 'Studio /api/gate-runs must archive recorded visual gate runs');
            const shotId = gateRes.gateRuns[0].screenshots[0].id;
            const imgRes = await fetch(`${base}/api/screenshot?id=${encodeURIComponent(shotId)}`);
            assert.equal(imgRes.status, 200, 'Studio /api/screenshot must serve archived PNG bytes');
            assert.equal(imgRes.headers.get('content-type'), 'image/png');
        } finally{
            srv.close();
            fs.rmSync(stDir, {
                recursive: true,
                force: true
            });
        }
        const cp = await import('node:child_process');
        let packedPaths = [];
        try {
            const packJsonRaw = cp.execSync('npm pack --json --dry-run', {
                cwd: path.resolve(__dirname, '..'),
                encoding: 'utf8',
                stdio: [
                    'ignore',
                    'pipe',
                    'ignore'
                ]
            });
            const packInfo = JSON.parse(packJsonRaw)[0];
            packedPaths = (packInfo.files || []).map((f)=>f.path);
        } catch  {
            const pnpmPackOut = cp.execSync('pnpm pack --dry-run', {
                cwd: path.resolve(__dirname, '..'),
                encoding: 'utf8',
                stdio: [
                    'ignore',
                    'pipe',
                    'pipe'
                ]
            });
            packedPaths = pnpmPackOut.split(/\r?\n/).map((l)=>l.trim()).filter((l)=>l.length > 0 && !l.includes(' ') && (l.includes('/') || l.endsWith('.yml') || l.endsWith('.json') || l.endsWith('.md')));
        }
        assert.ok(packedPaths.includes('scripts/visual-browser-probe.mjs'), 'npm pack tarball MUST include scripts/visual-browser-probe.mjs!');
        assert.ok(packedPaths.includes('presets/context_sanitizer.preset.yaml') && packedPaths.includes('presets/frontend_aesthetic_architect.preset.yaml') && packedPaths.includes('web/index.html') && packedPaths.includes('lib/index.js') && packedPaths.includes('lib/client.js'), 'npm pack tarball MUST include active presets, web Studio, and compiled lib bundles!');
    }
    console.log('   ✅ v5.0 Session Continuity (0ms Turn 2+ Reuse), Cartridge Router, Brownfield DNA, Studio Gallery & npm pack verified!');
    console.log('\n13. Testing v6.0 Tier-0 Evidence Gate, Disk-Persisted Session + Pivot Detection & Framework DevServer Probe...');
    {
        const prevLoomDataDir = process.env.LOOM_DATA_DIR;
        const v6DataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v6-datadir-'));
        const tier0Ws = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v6-tier0-ws-'));
        const fwWs = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v6-fw-ws-'));
        process.env.LOOM_DATA_DIR = v6DataDir;
        try {
            fs.writeFileSync(path.join(tier0Ws, 'calc.py'), 'def fib(n):\n    return n if n < 2 else fib(n-1) + fib(n-2)\n', 'utf8');
            fs.writeFileSync(path.join(tier0Ws, 'test_calc.py'), 'from calc import fib\ndef test_fib():\n    assert fib(6) == 8\n', 'utf8');
            const v6StreamCalls = [];
            const v6Injected = [];
            const v6Hooks = {};
            const v6Services = {
                workingDirectory: {
                    ensure: async ()=>tier0Ws
                },
                agentDefaultModel: {
                    currentSelection: ()=>({
                            provider: 'deepseek-account',
                            model: 'deepseek-flash',
                            reasoningEffort: 'high'
                        })
                },
                llm: {
                    async *stream (req) {
                        v6StreamCalls.push(req);
                        yield {
                            type: 'text-delta',
                            delta: '<cot_phase_1_checklist>\n- STATIC_VERDICT: PASS\n- STATIC_ISSUES: NONE\n</cot_phase_1_checklist>\n<cot_phase_2_test_scripts>\n</cot_phase_2_test_scripts>'
                        };
                    }
                }
            };
            const v6Ctx = {
                systemPrompt: {
                    section: ()=>()=>{}
                },
                tools: {
                    register: ()=>()=>{}
                },
                get: (k)=>v6Services[k],
                on: (ev, fn)=>{
                    v6Hooks[ev] = fn;
                    return ()=>{};
                }
            };
            hostPlugin.apply(v6Ctx, {
                enableBreakpoints: false
            });
            const v6Instance = hostPlugin.getActiveLoomInstance();
            const tier0Agent = {
                session: {
                    id: 'sess_v6_tier0_clean',
                    header: {
                        id: 'sess_v6_tier0_clean'
                    },
                    events: [
                        {
                            seq: 1,
                            type: 'tool/call',
                            data: {
                                turn: 1,
                                name: 'bash',
                                arguments: {
                                    command: 'pytest -q'
                                }
                            }
                        }
                    ],
                    surface: {
                        nodes: []
                    }
                },
                inject: (m)=>v6Injected.push(m)
            };
            const initUserMsg = {
                id: 'u_t0_1',
                role: 'user',
                content: [
                    {
                        type: 'text',
                        text: '实现 calc.py 中的 fib 函数并运行 pytest 测试通过'
                    }
                ],
                source: {
                    kind: 'user'
                }
            };
            await v6Hooks['agent/pre-step']({
                agent: tier0Agent,
                turn: 1,
                messages: [
                    initUserMsg
                ]
            }, async ()=>({
                    kind: 'enter',
                    messages: [
                        initUserMsg
                    ]
                }));
            await v6Hooks['tools/post-execute']({
                name: 'write',
                arguments: {
                    file_path: 'calc.py'
                },
                agent: tier0Agent
            }, {}, async ()=>({
                    kind: 'accept',
                    isError: false,
                    content: [
                        {
                            type: 'text',
                            text: 'Wrote calc.py'
                        }
                    ]
                }));
            await v6Hooks['tools/post-execute']({
                name: 'bash',
                arguments: {
                    command: 'pytest -q'
                },
                agent: tier0Agent
            }, {}, async ()=>({
                    kind: 'accept',
                    isError: false,
                    content: [
                        {
                            type: 'text',
                            text: '1 passed in 0.03s\nExit code: 0'
                        }
                    ]
                }));
            const llmCountBeforeTier0Gate = v6StreamCalls.length;
            await v6Hooks['agent/turn-stopping']({
                agent: tier0Agent,
                turn: 1
            });
            assert.equal(v6StreamCalls.length, llmCountBeforeTier0Gate, 'Tier-0 Evidence Gate MUST execute ZERO LLM stream calls when pytest passed after the last edit!');
            assert.equal(v6Injected.length, 0, 'Tier-0 Evidence Gate PASS must not inject continuation messages');
            const latestGateRec = v6Instance.controller.getGateRuns()[0];
            assert.equal(latestGateRec.gateTier, 'tier0_evidence_pass', 'Controller must record gateTier === tier0_evidence_pass');
            assert.ok(latestGateRec.durationMs < 100, `Tier-0 Gate must complete in <100ms, got ${latestGateRec.durationMs}ms`);
            const tier1Agent = {
                session: {
                    id: 'sess_v6_tier1_dirty_edit',
                    header: {
                        id: 'sess_v6_tier1_dirty_edit'
                    },
                    events: [
                        {
                            seq: 1,
                            type: 'tool/call',
                            data: {
                                turn: 1,
                                name: 'edit',
                                arguments: {
                                    file_path: 'calc.py'
                                }
                            }
                        }
                    ],
                    surface: {
                        nodes: []
                    }
                },
                inject: (m)=>v6Injected.push(m)
            };
            await v6Hooks['agent/pre-step']({
                agent: tier1Agent,
                turn: 1,
                messages: [
                    initUserMsg
                ]
            }, async ()=>({
                    kind: 'enter',
                    messages: [
                        initUserMsg
                    ]
                }));
            await v6Hooks['tools/post-execute']({
                name: 'bash',
                arguments: {
                    command: 'pytest -q'
                },
                agent: tier1Agent
            }, {}, async ()=>({
                    kind: 'accept',
                    isError: false,
                    content: [
                        {
                            type: 'text',
                            text: '1 passed in 0.03s'
                        }
                    ]
                }));
            fs.writeFileSync(path.join(tier0Ws, 'calc.py'), 'def fib(n):\n    return 0\n', 'utf8');
            await v6Hooks['tools/post-execute']({
                name: 'edit',
                arguments: {
                    file_path: 'calc.py'
                },
                agent: tier1Agent
            }, {}, async ()=>({
                    kind: 'accept',
                    isError: false,
                    content: [
                        {
                            type: 'text',
                            text: 'Edited calc.py'
                        }
                    ]
                }));
            const beforeTier1Calls = v6StreamCalls.length;
            await v6Hooks['agent/turn-stopping']({
                agent: tier1Agent,
                turn: 1
            });
            assert.equal(v6StreamCalls.length, beforeTier1Calls + 1, 'Unverified edit AFTER pytest MUST invalidate Tier-0 and escalate to Tier-1 Peer-Reasoner!');
            assert.equal(v6Instance.controller.getGateRuns()[0].gateTier, 'tier1_peer_reasoner');
            const highRiskBb = new hostPlugin.TurnBlackboard({
                user_input: '修复 RBAC 权限校验逻辑并通过测试',
                workspace: tier0Ws
            });
            highRiskBb.advanceStep(1, {
                name: 'edit',
                filePath: 'src/rbac_auth.py',
                output: 'Edited rbac_auth.py',
                isError: false
            });
            highRiskBb.advanceStep(2, {
                name: 'bash',
                command: 'pytest -q',
                output: '4 passed in 0.05s',
                isError: false
            });
            assert.equal(highRiskBb.evaluateBackendGateTier(tier0Ws).tier, 'tier1_peer_reasoner', 'High-risk security/auth surface MUST escalate to tier1_peer_reasoner even when pytest passed');
            const strayCheckBb = new hostPlugin.TurnBlackboard({
                user_input: '优化 fib 计算函数并通过 pytest',
                workspace: tier0Ws
            });
            strayCheckBb.advanceStep(1, {
                name: 'edit',
                filePath: 'calc.py',
                output: 'Edited calc.py',
                isError: false
            });
            strayCheckBb.advanceStep(2, {
                name: 'bash',
                command: 'pytest -q',
                output: '1 passed in 0.02s',
                isError: false
            });
            assert.equal(strayCheckBb.evaluateBackendGateTier(tier0Ws).tier, 'tier0_evidence_pass');
            fs.writeFileSync(path.join(tier0Ws, 'debug_dump.tmp'), 'temporary debug dump', 'utf8');
            assert.equal(strayCheckBb.evaluateBackendGateTier(tier0Ws).tier, 'tier1_peer_reasoner', 'Stray temporary file in workspace MUST block Tier-0 and escalate to tier1_peer_reasoner');
            const persistSid = 'sess_v6_disk_persist_demo';
            const persistPresets = new PresetStore(presetsDir).getPresets();
            const persistEngine = new LoomPipelineEngine();
            const t1Store = {};
            await persistEngine.runFullTurnSimulation(persistPresets, {
                userInput: '设计一台博朗工业风硬件鼓机合成器面板 index.html',
                workspace: tier0Ws,
                enableBreakpoints: false,
                turnIndex: 1,
                sessionStore: t1Store
            });
            assert.ok(t1Store.aesthetic_vision && t1Store.aesthetic_vision.length > 20, 'Turn 1 must persist aesthetic_vision');
            const savedOk = hostPlugin.savePersistedSessionBlackboard({
                sessionId: persistSid,
                turnCount: 1,
                sessionStore: t1Store,
                sessionTouchedFiles: [
                    'index.html'
                ]
            });
            const savedDiskPath = hostPlugin.getPersistedSessionFilePath(persistSid);
            assert.ok(savedOk && savedDiskPath && savedDiskPath.startsWith(v6DataDir) && fs.existsSync(savedDiskPath), `Persisted session blackboard must be written inside LOOM_DATA_DIR (${v6DataDir}), got: ${savedDiskPath}`);
            const loadedRec = hostPlugin.loadPersistedSessionBlackboard(persistSid);
            assert.ok(loadedRec && loadedRec.sessionStore.aesthetic_vision && loadedRec.sessionStore.aesthetic_vision.length > 20, 'Must hydrate session.aesthetic_vision from disk');
            const t2Sim = await persistEngine.runFullTurnSimulation(persistPresets, {
                userInput: '再增加一个摇摆度 Swing 旋钮和拍速微调推子',
                workspace: tier0Ws,
                enableBreakpoints: false,
                turnIndex: 2,
                sessionStore: loadedRec.sessionStore,
                sessionFilesTouched: loadedRec.sessionTouchedFiles.join(', ')
            });
            const t2AuxCount = t2Sim.traces.filter((t)=>t.stage === 'pre-step' && t.nodeType === 'aux_model' && t.status === 'executed').length;
            assert.equal(t2AuxCount, 0, 'Hydrated Turn 2 after cold restart MUST run 0 pre-step AuxModels (0ms!)');
            const t3Sim = await persistEngine.runFullTurnSimulation(persistPresets, {
                userInput: '换一种风格，彻底重做成白底瑞士极简展览画册纸质杂志风格',
                workspace: tier0Ws,
                enableBreakpoints: false,
                turnIndex: 3,
                sessionStore: loadedRec.sessionStore,
                sessionFilesTouched: 'index.html'
            });
            assert.equal(t3Sim.finalVariables['sys.pivot_kind'], 'aesthetic_restyle', 'Explicit restyle prompt on Turn 3 MUST set sys.pivot_kind === aesthetic_restyle');
            assert.ok(loadedRec.sessionStore.aesthetic_vision && loadedRec.sessionStore.aesthetic_vision.length > 20, 'Aesthetic restyle pivot MUST unlock and re-synthesize aesthetic_vision');
            const layerShiftBb = new hostPlugin.TurnBlackboard({
                user_input: '现在只写后端 server.py 接口和 pytest 单元测试，不要改前端界面',
                turn_index: '4',
                session_files_touched: 'index.html',
                sessionStore: loadedRec.sessionStore
            });
            assert.equal(layerShiftBb.state.sys.pivot_kind, 'layer_shift_to_backend');
            assert.equal(layerShiftBb.state.sys.is_frontend_task, 'false', 'Explicit backend-only follow-up in a mixed session MUST set is_frontend_task === false');
            fs.writeFileSync(path.join(fwWs, 'package.json'), JSON.stringify({
                name: 'loom-v6-mini-vite-app',
                private: true,
                dependencies: {
                    react: '^19.0.0',
                    vite: '^6.0.0'
                },
                scripts: {
                    dev: 'node dev-server.mjs'
                }
            }, null, 2), 'utf8');
            fs.writeFileSync(path.join(fwWs, 'dev-server.mjs'), `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const portArg = process.argv.find((a) => a.startsWith('--port='));
const port = portArg ? Number(portArg.split('=')[1]) : Number(process.env.PORT || 4173);
const srv = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(fs.readFileSync(path.join(process.cwd(), 'app.js'), 'utf8'));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8'));
});
srv.listen(port, '127.0.0.1', () => {
  console.log('Local: http://127.0.0.1:' + port + '/');
});
`, 'utf8');
            fs.writeFileSync(path.join(fwWs, 'index.html'), `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin: 0; padding: 28px; background: #f6f3ec; color: #181615; font-family: Georgia, serif; }
  .bar { position: relative; display: flex; justify-content: space-between; align-items: center; max-width: 820px; margin-bottom: 18px; }
  h1 { margin: 0; font-size: 36px; line-height: 1.15; }
  p { font-size: 15px; color: #3d3833; }
  button { padding: 8px 16px; background: #181615; color: #f6f3ec; border: 0; cursor: pointer; }
  .drawer { display: none; padding: 12px 16px; background: #e8e2d5; color: #181615; margin-top: 12px; }
  .drawer.open { display: block; }
  @media (max-width: 500px) {
    /* If monkey-clicked .drawer.open leaked into Mobile without clean reload, it would collide with h1! */
    .drawer.open { display: block; position: absolute; left: 8px; top: 4px; width: 220px; height: 48px; }
  }
</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`, 'utf8');
            fs.writeFileSync(path.join(fwWs, 'app.js'), `setTimeout(() => {
  const root = document.getElementById('root');
  root.innerHTML = \`
    <div class="bar">
      <h1 id="heroTitle">Atelier Signal</h1>
      <div id="drawerPanel" class="drawer">Inspector Active</div>
    </div>
    <p id="statusLine">Hydrated Framework View</p>
    <button id="toggleDrawerBtn">Toggle Inspector</button>
  \`;
  document.getElementById('toggleDrawerBtn').addEventListener('click', () => {
    document.getElementById('drawerPanel').classList.toggle('open');
  });
}, 140);`, 'utf8');
            const cp = await import('node:child_process');
            const probeScript = path.resolve(__dirname, '../scripts/visual-browser-probe.mjs');
            const fwCleanRaw = cp.execFileSync(process.execPath, [
                probeScript,
                `--workspace=${fwWs}`,
                '--no-screenshots=true',
                '--json=true'
            ], {
                encoding: 'utf8',
                timeout: 25000
            });
            if (!fwCleanRaw.includes('[BROWSER_UNAVAILABLE]')) {
                const fwClean = JSON.parse(fwCleanRaw);
                assert.equal(fwClean.serverMode, 'vite-devserver', 'Framework workspace must auto-boot dev server');
                assert.equal(fwClean.entry, 'vite:.');
                assert.ok(fwClean.interaction && fwClean.interaction.mutatedCount >= 1, 'Hydrated #root button must be monkey-clicked on desktop');
                assert.equal(fwClean.statusTag, 'CLEAN_PASS', `Clean reload before Mobile 390x844 must prevent desktop monkey-clicked drawer from causing false mobile overlap! Got: ${JSON.stringify(fwClean.hardDefects)}`);
                fs.writeFileSync(path.join(fwWs, 'app.js'), `setTimeout(() => {
  const root = document.getElementById('root');
  root.innerHTML = \`
    <style>
      @media (max-width: 500px) {
        #mobileBadge { position: absolute; left: 10px; top: 6px; width: 180px; height: 44px; background: #b91c1c; color: #fff; }
      }
    </style>
    <div class="bar">
      <h1 id="heroTitle">Atelier Signal</h1>
      <span id="mobileBadge">EDITION STAMP</span>
    </div>
    <p>Hydrated Framework View</p>
    <button id="toggleDrawerBtn" onclick="this.textContent='Clicked'">Toggle Inspector</button>
  \`;
}, 80);`, 'utf8');
                const fwMobBugRaw = cp.execFileSync(process.execPath, [
                    probeScript,
                    `--workspace=${fwWs}`,
                    '--no-screenshots=true',
                    '--json=true'
                ], {
                    encoding: 'utf8',
                    timeout: 25000
                });
                const fwMobBug = JSON.parse(fwMobBugRaw);
                assert.equal(fwMobBug.statusTag, 'DEFECTS_DETECTED');
                assert.ok(fwMobBug.hardDefects.some((d)=>d.includes('移动端 390x844 专属 DOM 物理碰撞遮挡')), `Mobile 390x844 full audit must catch mobile-only sibling overlap, got: ${JSON.stringify(fwMobBug.hardDefects)}`);
            }
        } finally{
            if (prevLoomDataDir === undefined) delete process.env.LOOM_DATA_DIR;
            else process.env.LOOM_DATA_DIR = prevLoomDataDir;
            fs.rmSync(v6DataDir, {
                recursive: true,
                force: true
            });
            fs.rmSync(tier0Ws, {
                recursive: true,
                force: true
            });
            fs.rmSync(fwWs, {
                recursive: true,
                force: true
            });
        }
    }
    console.log('   ✅ v6.0 Tier-0 Evidence Gate (0ms), Disk-Persisted Session + Style/Layer Pivot & Framework DevServer + Mobile Geometry Audit verified!');
    console.log('\n14. Testing v6.1 Silent-by-Default Daily Mode (Casual Chat, Zero-Write = Zero-Gate, Micro-Edit Fast-Path & Cross-Turn Folding)...');
    {
        const { TurnBlackboard, isConversationalOrReadOnlyIntent, detectFrontendVisualTask } = await import('./engine/blackboard.ts');
        const pluginMod = await import('../lib/index.js');
        assert.equal(isConversationalOrReadOnlyIntent('React 和 Vue 做中小型工具页面怎么选？给我简短对比就行'), true, 'Frontend tech comparison question must be classified as chat_readonly');
        assert.equal(detectFrontendVisualTask('React 和 Vue 做中小型工具页面怎么选？给我简短对比就行', ''), false, 'Casual frontend Q&A must NOT trigger frontend visual cartridge or Chrome probe');
        assert.equal(detectFrontendVisualTask('帮我看看 index.html 里这个按钮为什么偏了，先别改代码', ''), false, 'Explicit "先别改" frontend inspection must NOT trigger frontend art-direction brief');
        assert.equal(detectFrontendVisualTask('在当前目录创建一个 React 合成器页面', ''), true, 'Explicit frontend build prompt must still trigger frontend visual pipeline');
        const microWs = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-v61-micro-'));
        try {
            fs.writeFileSync(path.join(microWs, 'app.jsx'), 'export const Btn = () => <button>Submit</button>;\n', 'utf8');
            const bbMicro = new TurnBlackboard({
                user_input: '把 app.jsx 里按钮文案从 Submit 改成 提交',
                workspace: microWs,
                is_frontend_task: 'true'
            });
            bbMicro.recordFileEdit({
                filePath: 'app.jsx',
                linesChanged: 1,
                isNewFile: false,
                touchesLayoutGeometry: false
            });
            const microOk = bbMicro.evaluateMicroEditEligibility(microWs);
            assert.equal(microOk.eligible, true, `1-line non-layout copy tweak must be micro-edit eligible: ${JSON.stringify(microOk)}`);
            const bbLayout = new TurnBlackboard({
                user_input: '调整 app.css 网格布局',
                workspace: microWs,
                is_frontend_task: 'true'
            });
            bbLayout.recordFileEdit({
                filePath: 'app.css',
                linesChanged: 2,
                isNewFile: false,
                touchesLayoutGeometry: true
            });
            const layoutCheck = bbLayout.evaluateMicroEditEligibility(microWs);
            assert.equal(layoutCheck.eligible, false, 'Layout CSS edit must NOT skip visual gate');
            const bbRisk = new TurnBlackboard({
                user_input: '微调 auth_hmac.py 验签逻辑',
                workspace: microWs,
                is_frontend_task: 'false'
            });
            bbRisk.recordFileEdit({
                filePath: 'auth_hmac.py',
                linesChanged: 1,
                isNewFile: false,
                touchesLayoutGeometry: false
            });
            const riskCheck = bbRisk.evaluateMicroEditEligibility(microWs);
            assert.equal(riskCheck.eligible, false, 'High-risk auth/HMAC edit must NOT skip peer-reasoner gate');
            let auxLlmCalls = 0;
            const hookMap = new Map();
            const mockCtx = {
                on (ev, fn) {
                    hookMap.set(ev, fn);
                    return ()=>{};
                },
                get (name) {
                    if (name === 'llm') {
                        return {
                            async *stream () {
                                auxLlmCalls += 1;
                                yield {
                                    type: 'text-delta',
                                    delta: 'SHOULD_NOT_RUN'
                                };
                            }
                        };
                    }
                    return undefined;
                },
                effect () {},
                systemPrompt: {
                    section () {
                        return ()=>{};
                    }
                },
                webServer: {
                    register () {
                        return ()=>{};
                    }
                }
            };
            pluginMod.apply(mockCtx, {
                presetsDir,
                enableBreakpoints: false
            });
            const preStepHook = hookMap.get('agent/pre-step');
            const postExecHook = hookMap.get('tools/post-execute');
            const turnStopHook = hookMap.get('agent/turn-stopping');
            const casualSession = {
                id: 'sess_v61_casual',
                surface: {
                    nodes: []
                },
                events: [],
                append () {}
            };
            const casualAgent = {
                session: casualSession,
                workspace: microWs
            };
            const casualRes = await preStepHook({
                agent: casualAgent,
                turn: 1,
                messages: [
                    {
                        id: 'u1',
                        role: 'user',
                        source: {
                            kind: 'user'
                        },
                        content: [
                            {
                                type: 'text',
                                text: 'React 和 Vue 做中小型工具页面怎么选？'
                            }
                        ]
                    }
                ]
            }, async ()=>({
                    kind: 'enter',
                    messages: [
                        {
                            id: 'u1',
                            role: 'user',
                            source: {
                                kind: 'user'
                            },
                            content: [
                                {
                                    type: 'text',
                                    text: 'React 和 Vue 做中小型工具页面怎么选？'
                                }
                            ]
                        }
                    ]
                }));
            assert.equal(casualRes.messages.length, 1, 'Pure casual chat must NOT inject loom-context-snapshot noise');
            assert.equal(auxLlmCalls, 0, 'Pure casual chat mentioning React must make 0 aux LLM calls');
            const roSession = {
                id: 'sess_v61_readonly',
                surface: {
                    nodes: []
                },
                events: [],
                append () {}
            };
            const roAgent = {
                session: roSession,
                workspace: microWs
            };
            await preStepHook({
                agent: roAgent,
                turn: 1,
                messages: [
                    {
                        id: 'u2',
                        role: 'user',
                        source: {
                            kind: 'user'
                        },
                        content: [
                            {
                                type: 'text',
                                text: '帮我看看 app.jsx 是怎么写的，先别改'
                            }
                        ]
                    }
                ]
            }, async ()=>({
                    kind: 'enter',
                    messages: [
                        {
                            id: 'u2',
                            role: 'user',
                            source: {
                                kind: 'user'
                            },
                            content: [
                                {
                                    type: 'text',
                                    text: '帮我看看 app.jsx 是怎么写的，先别改'
                                }
                            ]
                        }
                    ]
                }));
            await postExecHook({
                agent: roAgent,
                name: 'read',
                arguments: {
                    path: 'app.jsx'
                }
            }, {
                content: [
                    {
                        type: 'text',
                        text: '<path>app.jsx</path><content>export const Btn = () => <button>Submit</button>;</content>'
                    }
                ]
            }, async ()=>({
                    kind: 'accept',
                    content: [
                        {
                            type: 'text',
                            text: '<path>app.jsx</path><content>export const Btn = () => <button>Submit</button>;</content>'
                        }
                    ]
                }));
            await turnStopHook({
                agent: roAgent,
                turn: 1
            });
            assert.equal(auxLlmCalls, 0, 'Read-only code Q&A with zero disk mutations must trigger 0ms Zero-Write pass (0 peer-reasoner LLM calls)');
            const surfaceOps = [];
            const bigTurn1Log = 'line\n'.repeat(300);
            const foldSession = {
                id: 'sess_v61_fold',
                header: {
                    id: 'sess_v61_fold'
                },
                surface: {
                    nodes: [
                        {
                            seq: 5,
                            event: {
                                seq: 5,
                                type: 'tool/result',
                                data: {
                                    turn: 1,
                                    step: 2,
                                    name: 'bash',
                                    message: {
                                        role: 'tool',
                                        content: [
                                            {
                                                type: 'text',
                                                text: bigTurn1Log
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    ]
                },
                events: [],
                append (type, data, meta) {
                    surfaceOps.push({
                        type,
                        data,
                        meta
                    });
                }
            };
            const foldAgent = {
                session: foldSession,
                workspace: microWs
            };
            await preStepHook({
                agent: foldAgent,
                turn: 2,
                messages: [
                    {
                        id: 'u3',
                        role: 'user',
                        source: {
                            kind: 'user'
                        },
                        content: [
                            {
                                type: 'text',
                                text: '接着修改 app.jsx 加上计数器'
                            }
                        ]
                    }
                ]
            }, async ()=>({
                    kind: 'enter',
                    messages: [
                        {
                            id: 'u3',
                            role: 'user',
                            source: {
                                kind: 'user'
                            },
                            content: [
                                {
                                    type: 'text',
                                    text: '接着修改 app.jsx 加上计数器'
                                }
                            ]
                        }
                    ]
                }));
            assert.ok(surfaceOps.some((op)=>op.meta?.surfaceOp?.op === 'replace' && op.meta?.surfaceOp?.startSeq === 5), 'Turn 2 Step 0 must automatically fold prior-turn heavy tool/result (>=900 chars) via surfaceOp replace');
        } finally{
            fs.rmSync(microWs, {
                recursive: true,
                force: true
            });
        }
    }
    console.log('   ✅ v6.1 Silent-by-Default Daily Mode (Casual Chat Bypass, Zero-Write = Zero-Gate, Micro-Edit Fast-Path & Cross-Turn Folding) verified!');
    console.log('\n15. Testing Universal Inline Widget Substrate (```loom-widget / loom/widget -> Sandboxed Client Renderer)...');
    {
        const clientCode = fs.readFileSync(path.resolve(__dirname, '../lib/client.js'), 'utf8');
        assert.ok(clientCode.includes('loomWidgetDefinition') && clientCode.includes('LoomWidgetNodeView') && clientCode.includes('sandbox: "allow-scripts"') && !clientCode.includes('allow-same-origin'), 'Compiled lib/client.js must register universal loom-widget renderer with strict allow-scripts sandbox (no allow-same-origin)');
        const capturedDefs = [];
        const capturedSlots = [];
        const mockReact = {
            useState: (init)=>[
                    init,
                    ()=>{}
                ],
            useEffect: ()=>{},
            useMemo: (fn)=>fn(),
            useRef: (init)=>({
                    current: init
                })
        };
        const mockJsx = (type, props)=>({
                type,
                props
            });
        const mockRequire = (id)=>{
            if (id === 'react') return mockReact;
            if (id === 'react/jsx-runtime') return {
                jsx: mockJsx,
                jsxs: mockJsx,
                Fragment: 'Fragment'
            };
            return {};
        };
        const origGlobalDoc = globalThis.document;
        const origGlobalWin = globalThis.window;
        let clientPlugin = null;
        globalThis.document = {
            getElementById: ()=>({}),
            createElement: ()=>({
                    textContent: '',
                    remove () {}
                }),
            head: {
                appendChild () {}
            },
            documentElement: {
                className: 'dark',
                getAttribute: ()=>'dark'
            }
        };
        globalThis.window = {
            addEventListener () {},
            removeEventListener () {},
            matchMedia: ()=>({
                    matches: true
                }),
            __ModuleLoader__: {
                load: ({ factory })=>{
                    const mod = {
                        exports: {}
                    };
                    clientPlugin = factory(mockRequire, mod, mod.exports);
                }
            }
        };
        try {
            new Function(clientCode)();
            assert.ok(clientPlugin, 'lib/client.js must register via __ModuleLoader__');
            clientPlugin.apply({
                uiConversation: {
                    events: {
                        register: (d)=>capturedDefs.push(d)
                    }
                },
                slots: {
                    inject: (_name, cb)=>cb(),
                    register: (meta, comp)=>capturedSlots.push({
                            meta,
                            comp
                        })
                },
                effect () {}
            });
            assert.ok(capturedDefs.some((d)=>d.kind === 'loom-widget' && d.target === 'chat'), 'apply() must register loom-widget conversation event definition with kind & target');
            assert.ok(capturedSlots.some((s)=>s.meta?.name === 'conversation.chat.node' && s.meta?.key === 'loom-widget'), 'apply() must register LoomWidgetNodeView into conversation.chat.node slot');
            const sampleReply = [
                '这是一个复利计算器演示：',
                '```loom-widget title="复利计算器" height="320"',
                '<div id="calc"><input id="rate" type="range" value="8" /><span id="out">8%</span></div>',
                '```'
            ].join('\n');
            const parsedWidgets = clientPlugin.parseLoomWidgetsFromText(sampleReply);
            assert.equal(parsedWidgets.length, 1);
            assert.equal(parsedWidgets[0].title, '复利计算器');
            assert.equal(parsedWidgets[0].height, 320);
            assert.ok(parsedWidgets[0].html.includes('id="calc"'));
            const srcdoc = clientPlugin.buildWidgetSrcdoc(parsedWidgets[0], 'w-test-1', true);
            assert.ok(srcdoc.includes('--loom-bg:#141518'), 'Dark theme CSS vars must be injected into srcdoc');
            assert.ok(srcdoc.includes('loom-widget-resize'), 'ResizeObserver auto-height bridge must be injected');
            assert.ok(srcdoc.includes('id="calc"'), 'Widget HTML body must be preserved intact');
            const wDef = capturedDefs.find((d)=>d.kind === 'loom-widget');
            const startEv = {
                seq: 10,
                type: 'turn/start',
                data: {
                    turn: 1
                }
            };
            let wState = wDef.start({}, {
                event: startEv
            });
            const plainEv = {
                seq: 11,
                type: 'assistant/message',
                data: {
                    turn: 1,
                    message: {
                        content: [
                            {
                                type: 'text',
                                text: '普通文字回复，没有卡片'
                            }
                        ]
                    }
                }
            };
            wState = wDef.update({
                state: wState
            }, {
                event: plainEv
            });
            const plainNode = wDef.buildViewNode({
                key: 'k1',
                id: '1',
                state: wState,
                current: new Map(),
                matches: []
            });
            assert.equal(plainNode, null, 'Plain chat reply without loom-widget must produce zero chat nodes');
            const widgetEv = {
                seq: 12,
                type: 'assistant/message',
                data: {
                    turn: 1,
                    message: {
                        content: [
                            {
                                type: 'text',
                                text: sampleReply
                            }
                        ]
                    }
                }
            };
            wState = wDef.update({
                state: wState
            }, {
                event: widgetEv
            });
            const widgetNode = wDef.buildViewNode({
                key: 'k1',
                id: '1',
                state: wState,
                current: new Map(),
                matches: []
            });
            assert.equal(widgetNode.kind, 'loom-widget');
            assert.equal(widgetNode.visibility, 'visible');
            assert.equal(widgetNode.data.widgets.length, 1);
            const customEv = {
                seq: 13,
                type: 'loom/widget',
                data: {
                    turn: 1,
                    title: '性能瀑布图',
                    html: '<div>Waterfall</div>'
                }
            };
            wState = wDef.update({
                state: wState
            }, {
                event: customEv
            });
            assert.equal(wState.widgets.length, 2, 'Custom loom/widget session events must also render seamlessly');
        } finally{
            globalThis.document = origGlobalDoc;
            globalThis.window = origGlobalWin;
        }
    }
    console.log('   ✅ Universal ```loom-widget / loom/widget Sandboxed Client Renderer (strict allow-scripts, theme sync, auto-height) verified!');
    console.log('\n🎉 All DSH Loom v6.1 · Silent-by-Default & Universal Widget Harness (提花织机) professional tests passed!');
}
runTests().catch((err)=>{
    console.error('❌ Test failed:', err);
    process.exit(1);
});
