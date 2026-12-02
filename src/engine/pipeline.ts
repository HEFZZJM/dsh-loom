/**
 * DSH Loom (提花织机) - Onion Pipeline Orchestrator & Breakpoint Controller
 */

import { createHash } from 'node:crypto';
import type { FlowNode, FlowPreset, HookStage } from '../schema.ts';
import { TurnBlackboard } from './blackboard.ts';
import { executeInjectNode } from './operators/inject.ts';
import { createDefaultLLMCaller, executeAuxModelNode, type LLMCaller } from './operators/aux-model.ts';
import { executeBatchReplaceNode } from './operators/batch-replace.ts';
import {
  computeContextTelemetry,
  LoomCompressionVault,
  type ContextTelemetry,
} from './vault.ts';
import { LoomProgressCopilot } from './progress-qa.ts';

export interface NodeExecutionTrace {
  traceId: string;
  presetNamespace: string;
  presetName: string;
  nodeId: string;
  nodeName: string;
  nodeType: FlowNode['type'];
  stage: HookStage;
  status: 'executed' | 'skipped_condition' | 'paused_breakpoint' | 'aborted';
  durationMs: number;
  summary: string;
  detail: unknown;
  variablesSnapshot: Record<string, string>;
  assembledSystemPrompt: string;
}

export interface ActiveBreakpointState {
  breakpointId: string;
  presetNamespace: string;
  presetName: string;
  nodeId: string;
  nodeName: string;
  nodeType: FlowNode['type'];
  stage: HookStage;
  variables: Record<string, string>;
  assembledSystemPrompt: string;
  userInput: string;
  lastResponse: string;
}

export interface BreakpointResolution {
  action: 'resume' | 'abort';
  editedVariables?: Record<string, string>;
  editedSystemPrompt?: string;
}

export interface PipelineRunSummary {
  runId: string;
  startedAt: string;
  completedAt: string;
  aborted: boolean;
  initialUserInput: string;
  finalUserInput: string;
  initialToolOutput?: string;
  finalToolOutput?: string;
  finalSystemPrompt: string;
  initialAssistantResponse: string;
  finalAssistantResponse: string;
  traces: NodeExecutionTrace[];
  finalVariables: Record<string, string>;
  telemetry?: ContextTelemetry;
}

export class LoomPipelineEngine {
  private llmCaller: LLMCaller;
  public readonly vault: LoomCompressionVault;
  public readonly progress: LoomProgressCopilot;
  private activeBreakpoint: {
    state: ActiveBreakpointState;
    resolve: (res: BreakpointResolution) => void;
  } | null = null;
  private onStateChangeCallbacks: Array<() => void> = [];

  constructor(llmCaller?: LLMCaller, vault?: LoomCompressionVault) {
    this.llmCaller = llmCaller ?? createDefaultLLMCaller();
    this.vault = vault ?? new LoomCompressionVault();
    this.progress = new LoomProgressCopilot();
  }

  public setLLMCaller(caller: LLMCaller): void {
    this.llmCaller = caller;
  }

  public getLLMCaller(): LLMCaller {
    return this.llmCaller;
  }

  public onStateChange(cb: () => void): void {
    this.onStateChangeCallbacks.push(cb);
  }

  private notifyStateChange(): void {
    for (const cb of this.onStateChangeCallbacks) {
      try {
        cb();
      } catch {
        // ignore listener errors
      }
    }
  }

  public getActiveBreakpoint(): ActiveBreakpointState | null {
    return this.activeBreakpoint ? this.activeBreakpoint.state : null;
  }

  public resolveBreakpoint(resolution: BreakpointResolution): boolean {
    if (!this.activeBreakpoint) return false;
    const { resolve } = this.activeBreakpoint;
    this.activeBreakpoint = null;
    this.notifyStateChange();
    resolve(resolution);
    return true;
  }

  /**
   * Execute a single lifecycle stage ('pre-step', 'post-tool', 'post-response')
   * across all enabled presets following the Priority Onion Model:
   * - 'pre-step': ascending priority (P1 -> P2 -> P3)
   * - 'post-tool' & 'post-response': descending priority (P3 -> P2 -> P1)
   */
  public async runStage(
    stage: HookStage,
    presets: FlowPreset[],
    blackboard: TurnBlackboard,
    options?: {
      enableBreakpoints?: boolean;
      traces?: NodeExecutionTrace[];
    }
  ): Promise<{ traces: NodeExecutionTrace[]; aborted: boolean }> {
    const traces = options?.traces ?? [];
    const enableBreakpoints = options?.enableBreakpoints ?? true;

    const enabledPresets = presets.filter((p) => p.enabled);
    const orderedPresets = [...enabledPresets].sort((a, b) =>
      stage === 'pre-step' ? a.priority - b.priority : b.priority - a.priority
    );

    // Ensure preset static variables and session-scoped defaults are initialized once
    for (const preset of orderedPresets) {
      if (!blackboard.state.namespaces[preset.namespace]) {
        blackboard.initPresetVariables(preset.namespace, preset.variables, preset.sessionVariables);
      } else if (preset.sessionVariables) {
        blackboard.initPresetVariables(preset.namespace, undefined, preset.sessionVariables);
      }
    }

    const rawBeforePostTool =
      stage === 'post-tool' ? blackboard.state.sys.last_tool_output : '';
    let shortestDistilledTool = rawBeforePostTool;
    if (stage === 'post-tool') {
      blackboard.lockPostToolMetrics(true);
      if (rawBeforePostTool.length > 0) {
        const shortId = createHash('sha256')
          .update(rawBeforePostTool)
          .digest('hex')
          .slice(0, 6);
        blackboard.state.sys.last_tool_ref = `loom:ref#${shortId}`;
      }
    }

    // Track pre-launched concurrent AuxModel promises in pre-step so independent AuxModel nodes
    // across presets (e.g. ctx_guard:distill_env_context and log_distiller:route_turn_intent) run in parallel.
    const inflightAuxPromises = new Map<
      string,
      Promise<{ res: Awaited<ReturnType<typeof executeAuxModelNode>>; durationMs: number }>
    >();

    try {
      for (let pIdx = 0; pIdx < orderedPresets.length; pIdx++) {
        const preset = orderedPresets[pIdx];
        const stageNodes = preset.nodes.filter((n) => n.enabled && n.stage === stage);

        for (let nIdx = 0; nIdx < stageNodes.length; nIdx++) {
          const node = stageNodes[nIdx];
          const start = Date.now();
          const nodeKey = `${preset.namespace}:${node.id}`;
          const traceId = `${nodeKey}:${Date.now()}`;

          // 0. Check runOncePerTurn memoization guard (preserves KV Prompt Cache across multi-step tool loops)
          if (node.runOncePerTurn && blackboard.state.executedOnceNodes.has(nodeKey)) {
            traces.push({
              traceId,
              presetNamespace: preset.namespace,
              presetName: preset.name,
              nodeId: node.id,
              nodeName: node.name,
              nodeType: node.type,
              stage,
              status: 'skipped_condition',
              durationMs: Date.now() - start,
              summary: `已在当前回合首步执行并锁定缓存 (runOncePerTurn)`,
              detail: { runOncePerTurn: true, stepIndex: blackboard.state.sys.step_index },
              variablesSnapshot: blackboard.getFlatVariables(),
              assembledSystemPrompt: blackboard.getAssembledSystemPrompt(),
            });
            this.notifyStateChange();
            continue;
          }

          // 1. Evaluate optional condition & stepFilter (skip re-evaluation if already pre-launched in parallel lookahead)
          const alreadyPrelaunched = node.type === 'aux_model' && inflightAuxPromises.has(nodeKey);
          const condOk = alreadyPrelaunched || blackboard.evaluateCondition(node.condition, preset.namespace);
          const stepFilterOk = alreadyPrelaunched || blackboard.evaluateStepFilter(node.stepFilter, preset.namespace);
          if (!condOk || !stepFilterOk) {
            traces.push({
              traceId,
              presetNamespace: preset.namespace,
              presetName: preset.name,
              nodeId: node.id,
              nodeName: node.name,
              nodeType: node.type,
              stage,
              status: 'skipped_condition',
              durationMs: Date.now() - start,
              summary: !condOk
                ? `Condition false: ${node.condition}`
                : `StepFilter false: ${node.stepFilter}`,
              detail: {
                condition: node.condition,
                stepFilter: node.stepFilter,
                executionMode: node.executionMode || 'sync',
                cotHijackPhase: node.cotHijackPhase,
              },
              variablesSnapshot: blackboard.getFlatVariables(),
              assembledSystemPrompt: blackboard.getAssembledSystemPrompt(),
            });
            this.notifyStateChange();
            continue;
          }

          // 2. Execute operator (supports 'sync', 'parallel' lookahead, and non-blocking 'background' sidecar mode)
          let summary = '';
          let detail: unknown = {};
          let durationMs = 0;
          const execMode = node.executionMode || 'sync';

          if (execMode === 'background' && !(enableBreakpoints && node.breakpoint)) {
            if (node.runOncePerTurn) {
              blackboard.state.executedOnceNodes.add(nodeKey);
            }
            const launchAsync = async () => {
              try {
                if (node.type === 'aux_model') {
                  await executeAuxModelNode(node, preset.namespace, blackboard, this.llmCaller);
                } else if (node.type === 'inject') {
                  await executeInjectNode(node, preset.namespace, blackboard);
                } else if (node.type === 'batch_replace') {
                  executeBatchReplaceNode(node, preset.namespace, blackboard);
                }
                this.notifyStateChange();
              } catch {
                // Background sidecar errors must never crash the main agent pipeline
              }
            };
            void launchAsync();
            summary = `已启动非阻塞并行后台算子 [background${node.cotHijackPhase ? ` · ${node.cotHijackPhase}` : ''}]`;
            detail = {
              executionMode: 'background',
              cotHijackPhase: node.cotHijackPhase,
              stepIndex: blackboard.state.sys.step_index,
              phase: blackboard.state.sys.phase,
            };
            durationMs = Date.now() - start;
          } else if (node.type === 'inject') {
            const res = await executeInjectNode(node, preset.namespace, blackboard);
            summary = `Injected into ${res.targetDescription} (${res.injectedContent.length} chars)${
              node.cotHijackPhase ? ` [CoT:${node.cotHijackPhase}]` : ''
            }`;
            detail = {
              ...res,
              executionMode: execMode,
              cotHijackPhase: node.cotHijackPhase,
            };
            durationMs = Date.now() - start;
          } else if (node.type === 'aux_model') {
            // If in pre-step or parallel mode and no breakpoint is active, pre-launch downstream independent aux_model nodes
            if ((stage === 'pre-step' || execMode === 'parallel') && !(enableBreakpoints && node.breakpoint)) {
              const rawKeys = [
                ...node.branches.map((b) => b.outputKey),
                ...(node.outputFormat?.expectedKeys || []),
              ];
              const currentProducedKeys = new Set(
                rawKeys.flatMap((k) => [
                  k,
                  `${preset.namespace}.${k}`,
                  ...(node.persistSessionVars ? [`session.${k}`] : []),
                ])
              );
              for (let fpIdx = pIdx; fpIdx < orderedPresets.length; fpIdx++) {
                const fPreset = orderedPresets[fpIdx];
                const fNodes = fPreset.nodes.filter((fn) => fn.enabled && fn.stage === stage);
                for (let fnIdx = fpIdx === pIdx ? nIdx + 1 : 0; fnIdx < fNodes.length; fnIdx++) {
                  const fNode = fNodes[fnIdx];
                  if (fNode.type !== 'aux_model') continue;
                  if (fNode.executionMode === 'background') continue;
                  if (stage !== 'pre-step' && fNode.executionMode !== 'parallel') continue;
                  const fKey = `${fPreset.namespace}:${fNode.id}`;
                  if (inflightAuxPromises.has(fKey)) continue;
                  if (enableBreakpoints && fNode.breakpoint) continue;
                  if (fNode.runOncePerTurn && blackboard.state.executedOnceNodes.has(fKey)) continue;
                  if (!blackboard.evaluateCondition(fNode.condition, fPreset.namespace)) continue;
                  if (!blackboard.evaluateStepFilter(fNode.stepFilter, fPreset.namespace)) continue;
                  const fTemplates = [
                    fNode.systemPrompt || '',
                    ...fNode.branches.map((b) => `${b.systemPrompt || ''}\n${b.promptTemplate}`),
                  ].join('\n');
                  const dependsOnCurrent = [...currentProducedKeys].some((k) =>
                    fTemplates.includes(k)
                  );
                  if (!dependsOnCurrent) {
                    const fStart = Date.now();
                    inflightAuxPromises.set(
                      fKey,
                      executeAuxModelNode(fNode, fPreset.namespace, blackboard, this.llmCaller).then(
                        (res) => ({ res, durationMs: Date.now() - fStart })
                      )
                    );
                  }
                }
              }
            }

            const existingPromise = inflightAuxPromises.get(nodeKey);
            let res: Awaited<ReturnType<typeof executeAuxModelNode>>;
            if (existingPromise) {
              const awaited = await existingPromise;
              res = awaited.res;
              durationMs = awaited.durationMs;
            } else {
              res = await executeAuxModelNode(node, preset.namespace, blackboard, this.llmCaller);
              durationMs = Date.now() - start;
            }
            const keys = res.branches.map((b) => `{{${b.outputKey}}}`).join(', ');
            const isLive = res.branches.some((b) => b.mode === 'live_llm');
            const modeLabel = isLive ? '真实模型' : '离线解析';
            summary = `Ran ${res.branches.length} AuxModel branch(es) [${modeLabel}${
              execMode === 'parallel' ? ' · 并行' : ''
            }${node.cotHijackPhase ? ` · CoT:${node.cotHijackPhase}` : ''}] -> ${keys}`;
            detail = {
              ...res,
              executionMode: execMode,
              cotHijackPhase: node.cotHijackPhase,
            };
          } else if (node.type === 'batch_replace') {
            const res = executeBatchReplaceNode(node, preset.namespace, blackboard);
            const totalHits = res.appliedRules.reduce((acc, r) => acc + r.matchCount, 0);
            summary = `BatchReplace on [${res.scope}]: ${totalHits} replacement(s) across ${
              res.appliedRules.length
            } rule(s)${node.cotHijackPhase ? ` [CoT:${node.cotHijackPhase}]` : ''}`;
            detail = {
              ...res,
              executionMode: execMode,
              cotHijackPhase: node.cotHijackPhase,
            };
            durationMs = Date.now() - start;
          }

          if (node.runOncePerTurn) {
            blackboard.state.executedOnceNodes.add(nodeKey);
          }

          // 3. Check if human-in-the-loop breakpoint is active on this node
          if (enableBreakpoints && node.breakpoint) {
            const bpState: ActiveBreakpointState = {
              breakpointId: traceId,
              presetNamespace: preset.namespace,
              presetName: preset.name,
              nodeId: node.id,
              nodeName: node.name,
              nodeType: node.type,
              stage,
              variables: blackboard.getFlatVariables(),
              assembledSystemPrompt: blackboard.getAssembledSystemPrompt(),
              userInput: blackboard.state.sys.user_input,
              lastResponse: blackboard.state.sys.last_response,
            };

            const resolution = await new Promise<BreakpointResolution>((resolve) => {
              this.activeBreakpoint = { state: bpState, resolve };
              this.notifyStateChange();
            });

            if (resolution.editedVariables) {
              blackboard.applyVariableEdits(resolution.editedVariables);
            }
            if (resolution.editedSystemPrompt !== undefined) {
              blackboard.state.fragments = [
                {
                  name: 'human_edited_system_prompt',
                  namespace: 'global',
                  order: 50,
                  kind: 'prompt_context',
                  content: resolution.editedSystemPrompt,
                },
              ];
            }

            if (resolution.action === 'abort') {
              traces.push({
                traceId,
                presetNamespace: preset.namespace,
                presetName: preset.name,
                nodeId: node.id,
                nodeName: node.name,
                nodeType: node.type,
                stage,
                status: 'aborted',
                durationMs: Date.now() - start,
                summary: `${summary} [Aborted at Breakpoint by Human]`,
                detail,
                variablesSnapshot: blackboard.getFlatVariables(),
                assembledSystemPrompt: blackboard.getAssembledSystemPrompt(),
              });
              this.notifyStateChange();
              return { traces, aborted: true };
            }
          }

          traces.push({
            traceId,
            presetNamespace: preset.namespace,
            presetName: preset.name,
            nodeId: node.id,
            nodeName: node.name,
            nodeType: node.type,
            stage,
            status: 'executed',
            durationMs,
            summary,
            detail,
            variablesSnapshot: blackboard.getFlatVariables(),
            assembledSystemPrompt: blackboard.getAssembledSystemPrompt(),
          });
          if (
            stage === 'post-tool' &&
            blackboard.state.sys.last_tool_output.length > 0 &&
            blackboard.state.sys.last_tool_output.length < shortestDistilledTool.length
          ) {
            shortestDistilledTool = blackboard.state.sys.last_tool_output;
          }
          this.notifyStateChange();
        }
      }
    } finally {
      if (stage === 'post-tool') {
        blackboard.lockPostToolMetrics(false);
      }
    }

    // Archive reversible compression in LoomCompressionVault when post-tool genuinely compressed the raw tool output
    if (
      stage === 'post-tool' &&
      rawBeforePostTool.length > 0 &&
      shortestDistilledTool.length < rawBeforePostTool.length
    ) {
      const distilledForVault = shortestDistilledTool;
      const entry = this.vault.store({
        toolName: blackboard.state.sys.last_tool_name || 'tool',
        rawText: rawBeforePostTool,
        distilledText: distilledForVault,
      });
      blackboard.state.sys.last_tool_ref = entry.ref;
      const hasSubagentReport = blackboard.state.sys.last_tool_output.includes(
        '<subagent_verification_report'
      );
      const charsSaved = rawBeforePostTool.length - shortestDistilledTool.length;
      if (
        !hasSubagentReport &&
        charsSaved >= 120 &&
        !blackboard.state.sys.last_tool_output.includes(entry.ref)
      ) {
        const footer = `\n[📦 原文句柄: ${entry.ref} · 节省 ${entry.savedPercent}% (${entry.rawLines} 行 → 摘要) · 如需查看完整堆栈或按关键词检索，请调用工具 loom_expand(ref="${entry.ref}")]`;
        blackboard.setToolOutput(blackboard.state.sys.last_tool_output + footer);
      }
    }

    return { traces, aborted: false };
  }

  /**
   * Run a full end-to-end turn (pre-step -> sliding-window fold + post-tool -> Main LLM -> post-response)
   * Used by Studio Dry-Run Simulator and full turn testing.
   */
  public async runFullTurnSimulation(
    presets: FlowPreset[],
    input: {
      userInput: string;
      workspace?: string;
      enableBreakpoints?: boolean;
      simulatedToolName?: string;
      simulatedToolOutput?: string;
      simulatedAssistantText?: string;
      simulatedMainResponse?: string;
      turnIndex?: number;
      sessionStore?: Record<string, string>;
      sessionFilesTouched?: string;
    }
  ): Promise<PipelineRunSummary> {
    const runId = `run_${Date.now()}`;
    const startedAt = new Date().toISOString();
    const blackboard = new TurnBlackboard({
      user_input: input.userInput,
      step_index: '0',
      turn_index: String(input.turnIndex ?? 1),
      session_files_touched: input.sessionFilesTouched ?? '',
      workspace: input.workspace ?? process.cwd(),
      sessionStore: input.sessionStore,
    });
    const traces: NodeExecutionTrace[] = [];
    this.progress.resetTurn(input.userInput, 'studio-sim');

    // 1. Run pre-step Onion Inward (P1 -> P2 -> P3) at Step 0
    const preRes = await this.runStage('pre-step', presets, blackboard, {
      enableBreakpoints: input.enableBreakpoints ?? true,
      traces,
    });
    this.progress.recordStepProgress({
      sessionId: 'studio-sim',
      stepIndex: 0,
      phase: 'init',
      toolName: 'pre-step',
      blackboard,
      llmCaller: this.llmCaller,
    });

    if (preRes.aborted) {
      return {
        runId,
        startedAt,
        completedAt: new Date().toISOString(),
        aborted: true,
        initialUserInput: input.userInput,
        finalUserInput: blackboard.state.sys.user_input,
        finalSystemPrompt: blackboard.getAssembledSystemPrompt(),
        initialAssistantResponse: '',
        finalAssistantResponse: '[Turn Aborted at Breakpoint]',
        traces,
        finalVariables: blackboard.getFlatVariables(),
      };
    }

    // 2. If presets contain enabled `post-tool` nodes or `simulatedToolOutput` is provided,
    //    run Sliding-Window Observation Folding on prior steps + `post-tool` distillation & verification!
    const hasPostToolNodes = presets.some(
      (p) => p.enabled && p.nodes.some((n) => n.enabled && n.stage === 'post-tool')
    );
    const defaultNoisyToolLog = [
      `\u001b[32m> dsh-workspace@1.0.0 test\u001b[0m`,
      `\u001b[90m[progress] ████████████████░░░░ 82% compiling modules...\u001b[0m`,
      `\u001b[31mFAIL\u001b[0m src/engine/pipeline.ts:142:19`,
      `  \u001b[31mAssertionError: expected stream chunk status to equal "ready" but got undefined\u001b[0m`,
      `    at Object.executeStep (src/engine/pipeline.ts:142:19)`,
      `    at processTicksAndRejections (node:internal/process/task_queues:105:5)`,
      `    at async Runner.runTest (node_modules/.pnpm/vitest@2.1.0/node_modules/vitest/dist/chunks/runner.js:481:12)`,
      `    at async Suite.collect (node_modules/.pnpm/vitest@2.1.0/node_modules/vitest/dist/chunks/suite.js:912:7)`,
      `    at async WorkerPool.dispatch (node_modules/.pnpm/tinypool@1.0.1/node_modules/tinypool/dist/index.js:219:14)`,
      `    at async MessagePort.<anonymous> (node_modules/.pnpm/tinypool@1.0.1/node_modules/tinypool/dist/worker.js:88:9)`,
      `    at async Socket.onData (node_modules/.pnpm/vite@5.4.2/node_modules/vite/dist/node/chunks/dep-cNe07EU9.js:39120:11)`,
      `    at async HmrServer.broadcast (node_modules/.pnpm/vite@5.4.2/node_modules/vite/dist/node/chunks/dep-cNe07EU9.js:41002:5)`,
      `\u001b[90mTest Files  1 failed | 14 passed (15)\u001b[0m`,
    ].join('\n');

    const initialToolOutput =
      input.simulatedToolOutput !== undefined
        ? input.simulatedToolOutput
        : hasPostToolNodes
          ? defaultNoisyToolLog
          : '';

    let windowFoldedTokens = 0;
    let windowFoldedChars = 0;
    let windowFoldedCount = 0;

    if (initialToolOutput.length > 0) {
      // Simulate prior step tool observations in the turn and fold them via Sliding-Window Observation Masking
      const simulatedHistoryMessages = [
        {
          id: 'sim-tool-step-1',
          role: 'tool',
          name: 'read_file',
          content: [
            {
              type: 'text',
              text: [
                '// src/engine/pipeline.ts (lines 1-95)',
                'export class LoomPipelineEngine {',
                '  private activeBreakpoint: ActiveBreakpointState | null = null;',
                '  public readonly vault: LoomCompressionVault = new LoomCompressionVault();',
                '  // ... 45 lines of historical file inspection from step 1 ...',
                '  public async runStage(stage: HookStage, presets: FlowPreset[], blackboard: TurnBlackboard) {',
                '    const enabledPresets = presets.filter((p) => p.enabled);',
                '    return { traces: [], aborted: false };',
                '  }',
                '}',
              ].join('\n'),
            },
          ],
        },
        {
          id: 'sim-tool-step-2',
          role: 'tool',
          name: input.simulatedToolName || 'bash',
          content: [{ type: 'text', text: initialToolOutput }],
        },
      ];

      const foldRes = this.vault.foldSlidingWindowMessages(simulatedHistoryMessages, {
        keepRecentTools: 1,
        minCharsToFold: 180,
      });
      windowFoldedTokens = foldRes.foldedTokensSaved;
      windowFoldedChars = foldRes.foldedCharsSaved;
      windowFoldedCount = foldRes.foldedCount;

      this.progress.recordStepProgress({
        sessionId: 'studio-sim',
        stepIndex: 1,
        phase: 'exploring',
        toolName: 'read_file',
        filePath: 'src/engine/pipeline.ts',
        blackboard,
      });

      blackboard.advanceStep(2, {
        name: input.simulatedToolName || 'bash',
        output: initialToolOutput,
        assistantText:
          input.simulatedAssistantText ??
          '已完成核心修复并触发测试工具，请求副 Agent 执行契约自检 <<LOOM_VERIFY>>',
      });

      const toolRes = await this.runStage('post-tool', presets, blackboard, {
        enableBreakpoints: input.enableBreakpoints ?? true,
        traces,
      });
      this.progress.recordStepProgress({
        sessionId: 'studio-sim',
        stepIndex: 2,
        phase: blackboard.state.sys.phase,
        toolName: input.simulatedToolName || 'bash',
        toolOutputPreview: blackboard.state.sys.last_tool_output,
        blackboard,
        llmCaller: this.llmCaller,
      });

      if (toolRes.aborted) {
        return {
          runId,
          startedAt,
          completedAt: new Date().toISOString(),
          aborted: true,
          initialUserInput: input.userInput,
          finalUserInput: blackboard.state.sys.user_input,
          initialToolOutput,
          finalToolOutput: blackboard.state.sys.last_tool_output,
          finalSystemPrompt: blackboard.getAssembledSystemPrompt(),
          initialAssistantResponse: '',
          finalAssistantResponse: '[Turn Aborted at Breakpoint]',
          traces,
          finalVariables: blackboard.getFlatVariables(),
        };
      }
    }

    // 3. Simulate or call Main LLM using assembled system prompt + transformed user input + distilled tool log
    const assembledSys = blackboard.getAssembledSystemPrompt();
    const initialMainReply =
      input.simulatedMainResponse ??
      (await this.generateMainModelReply(assembledSys, blackboard.state.sys.user_input, blackboard));

    blackboard.state.sys.last_response = initialMainReply;
    blackboard.state.sys.last_assistant_text = initialMainReply;

    // 3.5. Run turn-stopping Peer-Reasoner Adversarial Gate before final post-response if enabled
    const hasTurnStoppingNodes = presets.some(
      (p) => p.enabled && p.nodes.some((n) => n.enabled && n.stage === 'turn-stopping')
    );
    if (hasTurnStoppingNodes) {
      const stopRes = await this.runStage('turn-stopping', presets, blackboard, {
        enableBreakpoints: input.enableBreakpoints ?? true,
        traces,
      });
      if (stopRes.aborted) {
        return {
          runId,
          startedAt,
          completedAt: new Date().toISOString(),
          aborted: true,
          initialUserInput: input.userInput,
          finalUserInput: blackboard.state.sys.user_input,
          initialToolOutput,
          finalToolOutput: blackboard.state.sys.last_tool_output,
          finalSystemPrompt: blackboard.getAssembledSystemPrompt(),
          initialAssistantResponse: initialMainReply,
          finalAssistantResponse: '[Turn Aborted at Breakpoint]',
          traces,
          finalVariables: blackboard.getFlatVariables(),
        };
      }
    }

    // 4. Run post-response Onion Outward (P3 -> P2 -> P1)
    const postRes = await this.runStage('post-response', presets, blackboard, {
      enableBreakpoints: input.enableBreakpoints ?? true,
      traces,
    });
    this.progress.recordStepProgress({
      sessionId: 'studio-sim',
      stepIndex: 3,
      phase: 'converged',
      toolName: 'post-response',
      toolOutputPreview: blackboard.state.sys.last_response,
      blackboard,
    });

    const vaultEntry = blackboard.state.sys.last_tool_ref
      ? this.vault.get(blackboard.state.sys.last_tool_ref)
      : undefined;
    const telemetry = computeContextTelemetry({
      staticSystemPrompt: blackboard.getStaticSystemSections(),
      promptContextSnapshot: blackboard.getPromptContextSnapshot(),
      initialUserInput: input.userInput,
      finalUserInput: blackboard.state.sys.user_input,
      initialToolOutput: initialToolOutput || undefined,
      finalToolOutput:
        vaultEntry?.distilledText || blackboard.state.sys.last_tool_output || undefined,
      vaultRef: blackboard.state.sys.last_tool_ref || undefined,
      stepIndex: Number(blackboard.state.sys.step_index || '0'),
      windowFoldedTokens,
      windowFoldedChars,
      windowFoldedCount,
    });

    return {
      runId,
      startedAt,
      completedAt: new Date().toISOString(),
      aborted: postRes.aborted,
      initialUserInput: input.userInput,
      finalUserInput: blackboard.state.sys.user_input,
      initialToolOutput,
      finalToolOutput: blackboard.state.sys.last_tool_output,
      finalSystemPrompt: blackboard.getAssembledSystemPrompt(),
      initialAssistantResponse: initialMainReply,
      finalAssistantResponse: blackboard.state.sys.last_response,
      traces,
      finalVariables: blackboard.getFlatVariables(),
      telemetry,
    };
  }

  private async generateMainModelReply(
    assembledSysPrompt: string,
    userInput: string,
    blackboard: TurnBlackboard
  ): Promise<string> {
    const hasUiProtocol = assembledSysPrompt.includes('<ui-widget');
    const distilledLog = blackboard.state.sys.last_tool_output;
    const focusStrategy = blackboard.getVar('log_distiller.focus_strategy');

    const parts: string[] = [];
    parts.push(`### 🧶 主模型诊断与执行结果`);
    parts.push(`已接收脱敏后的请求：「${userInput}」。`);

    if (focusStrategy) {
      parts.push(`- **首步意图路由策略**：${focusStrategy}`);
    }

    if (distilledLog) {
      parts.push(
        `- **基于脱水后的工具输出诊断**：\n` +
          `  已跳过冗余的 \`node_modules\` 内部栈与 ANSI 控制符，直接锁定报错位置并根据摘要完成修复验证。`
      );
    }

    if (hasUiProtocol) {
      parts.push(
        `\n已按槽位协议嵌入实时参数调节卡片：\n\n` +
          `<ui-widget id="loom_tuner_01" spec="日志脱水阈值 (compress_threshold) 与副模型采样温度实时调节" />`
      );
    }

    return parts.join('\n\n');
  }
}
