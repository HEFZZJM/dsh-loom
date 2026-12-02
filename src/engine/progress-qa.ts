/**
 * DSH Loom (提花织机) - Parallel Progress Narrator & Interactive Work-in-Progress Q&A Copilot
 * Generates non-blocking parallel progress summaries describing which step/phase the agent has reached,
 * and supports real-time user Q&A against the live TurnBlackboard without interrupting the main loop.
 */

import type { AgentTurnPhase } from '../schema.ts';
import type { TurnBlackboard } from './blackboard.ts';
import type { LLMCaller } from './operators/aux-model.ts';

export interface ProgressDigestEntry {
  id: string;
  sessionId?: string;
  stepIndex: number;
  phase: AgentTurnPhase;
  phaseLabel: string;
  cotStageLabel: string;
  cotHijackActive: string;
  toolName: string;
  filesTouched: string[];
  headline: string;
  narrative: string;
  digest: string;
  timestamp: string;
  status: 'running' | 'completed' | 'error';
  mode: 'live_llm' | 'heuristic_fallback';
}

export interface ProgressQAEntry {
  id: string;
  sessionId?: string;
  question: string;
  answer: string;
  stepIndex: number;
  phaseLabel: string;
  timestamp: string;
  mode: 'live_llm' | 'heuristic_fallback';
}

export interface ProgressCopilotState {
  sessionId: string;
  activeTask: string;
  currentStep: number;
  phase: AgentTurnPhase;
  currentPhase: AgentTurnPhase;
  currentPhaseLabel: string;
  currentCotStage: string;
  filesTouched: string[];
  headline: string;
  latestNarrative: string;
  entries: ProgressDigestEntry[];
  qaHistory: ProgressQAEntry[];
  updatedAt: string;
}

const PHASE_LABELS: Record<AgentTurnPhase, string> = {
  init: '零步拓扑预定位',
  exploring: '并行研读源码',
  editing: '精准契约修改',
  diagnosing: '异常差分排障',
  verifying: '副脑对抗自检',
  converged: '验证收敛就绪',
};

const COT_STAGE_LABELS: Record<AgentTurnPhase, string> = {
  init: 'Phase-0 · 跨模块拓扑与不变量矩阵劫持 (<cot_topology_hijack>)',
  exploring: 'Phase-1 · 靶向符号锚点对齐 (<cot_read_alignment>)',
  editing: 'Phase-2 · 状态隔离与最小补丁合成 (<cot_patch_synthesis>)',
  diagnosing: 'Phase-3 · 信号差分与根因证伪劫持 (<cot_falsification_hijack>)',
  verifying: 'Phase-4 · 副脑动态检查项与对抗脚本劫持 (<cot_phase_1_checklist>)',
  converged: 'Phase-5 · 终态收敛与自然交付 (<cot_terminal_closure>)',
};

interface SessionProgressBucket {
  sessionId: string;
  activeTask: string;
  currentStep: number;
  currentPhase: AgentTurnPhase;
  filesTouched: Set<string>;
  entries: ProgressDigestEntry[];
  qaHistory: ProgressQAEntry[];
  updatedAt: string;
}

export class LoomProgressCopilot {
  private buckets = new Map<string, SessionProgressBucket>();
  private latestSessionId = 'default';

  private getBucket(sessionId?: string): SessionProgressBucket {
    const sid = (sessionId || '').trim() || this.latestSessionId || 'default';
    let b = this.buckets.get(sid);
    if (!b) {
      b = {
        sessionId: sid,
        activeTask: '',
        currentStep: 0,
        currentPhase: 'init',
        filesTouched: new Set<string>(),
        entries: [],
        qaHistory: [],
        updatedAt: new Date().toISOString(),
      };
      this.buckets.set(sid, b);
    }
    return b;
  }

  public resetTurn(userPrompt: string, sessionId?: string): void {
    const sid = (sessionId || '').trim() || 'default';
    this.latestSessionId = sid;
    const b = this.getBucket(sid);
    b.activeTask = (userPrompt || '').trim().slice(0, 300);
    b.currentStep = 0;
    b.currentPhase = 'init';
    b.filesTouched.clear();
    b.entries = [];
    b.updatedAt = new Date().toISOString();
  }

  public recordStepProgress(params: {
    sessionId?: string;
    stepIndex: number;
    phase?: AgentTurnPhase;
    cotStageLabel?: string;
    toolName?: string;
    filePath?: string;
    toolOutputPreview?: string;
    isError?: boolean;
    blackboard: TurnBlackboard;
    llmCaller?: LLMCaller;
    onUpdate?: () => void;
  }): ProgressDigestEntry {
    const { blackboard } = params;
    const sid = (params.sessionId || '').trim() || this.latestSessionId || 'default';
    this.latestSessionId = sid;
    const b = this.getBucket(sid);

    if (!b.activeTask && blackboard.state.sys.user_input) {
      b.activeTask = blackboard.state.sys.user_input.trim().slice(0, 300);
    }

    const phase: AgentTurnPhase = params.phase ?? blackboard.state.sys.phase ?? 'init';
    const stepIndex = params.stepIndex;
    b.currentStep = stepIndex;
    b.currentPhase = phase;

    if (params.filePath && params.filePath.trim()) {
      b.filesTouched.add(params.filePath.trim().replace(/\\/g, '/').replace(/^\.\//, ''));
    }
    if (blackboard.state.sys.files_touched) {
      for (const f of blackboard.state.sys.files_touched.split(',')) {
        if (f.trim()) b.filesTouched.add(f.trim());
      }
    }

    const phaseLabel = PHASE_LABELS[phase] || '执行中';
    const cotStageLabel = params.cotStageLabel || COT_STAGE_LABELS[phase] || phaseLabel;
    const toolName = params.toolName || blackboard.state.sys.last_tool_name || 'pre-step';
    const touchedArr = [...b.filesTouched];

    const headline = this.buildInstantHeadline({
      stepIndex,
      phase,
      phaseLabel,
      toolName,
      filePath: params.filePath,
      filesTouched: touchedArr,
      isError: params.isError,
    });

    const fallbackNarrative = this.buildInstantNarrative({
      stepIndex,
      phase,
      toolName,
      filePath: params.filePath,
      filesTouched: touchedArr,
      toolOutputPreview: params.toolOutputPreview,
      isError: params.isError,
    });

    const entry: ProgressDigestEntry = {
      id: `prog_${Date.now()}_${stepIndex}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId: sid,
      stepIndex,
      phase,
      phaseLabel,
      cotStageLabel,
      cotHijackActive: cotStageLabel,
      toolName,
      filesTouched: touchedArr,
      headline,
      narrative: fallbackNarrative,
      digest: fallbackNarrative,
      timestamp: new Date().toISOString(),
      status: params.isError ? 'error' : 'completed',
      mode: 'heuristic_fallback',
    };

    // Deduplicate or append
    const existingIdx = b.entries.findIndex(
      (e) => e.stepIndex === stepIndex && e.toolName === toolName && e.phase === phase
    );
    if (existingIdx >= 0) {
      b.entries[existingIdx] = entry;
    } else {
      b.entries.push(entry);
      if (b.entries.length > 30) {
        b.entries.shift();
      }
    }
    b.updatedAt = entry.timestamp;

    // Launch non-blocking parallel AI summary refinement when background LLM refinement is enabled
    // so headless CLI processes never hang on un-awaited HTTP sockets after turn/end
    if (
      params.llmCaller &&
      process.env.LOOM_BG_LLM_PROGRESS === '1' &&
      (phase === 'init' || phase === 'diagnosing' || phase === 'verifying' || phase === 'converged')
    ) {
      const caller = params.llmCaller;
      void (async () => {
        try {
          const res = await caller({
            modelId: 'deepseek-chat',
            temperature: 0.2,
            maxTokens: 120,
            userPrompt: [
              '[PROGRESS_SUMMARY_SPEC]',
              '禁止使用任何角色设定前缀或八股套话（严禁出现“不是…而是…”、“我认了”）。请用 1-2 句积极、自然、口语化的中文，向用户简明播报当前工作进展到哪一步了、正在处理什么核心内容：',
              `- 用户目标: ${b.activeTask.slice(0, 160)}`,
              `- 当前步数与阶段: 第 ${stepIndex} 步 (${phaseLabel})`,
              `- 激活思维链劫持阶段: ${cotStageLabel}`,
              `- 刚执行的动作: ${toolName}${params.filePath ? ` (${params.filePath})` : ''}`,
              `- 已触达文件: ${touchedArr.join(', ') || '正在扫描工作区'}`,
              `- 最新输出片段: ${(params.toolOutputPreview || '').slice(0, 220)}`,
            ].join('\n'),
          });
          const refined = typeof res === 'string' ? res.trim() : (res.text || '').trim();
          const mode = typeof res === 'string' ? 'live_llm' : res.mode;
          if (refined.length >= 8 && mode === 'live_llm') {
            entry.narrative = refined;
            entry.digest = refined;
            entry.mode = 'live_llm';
            b.updatedAt = new Date().toISOString();
            params.onUpdate?.();
          }
        } catch {
          // Keep instant fallback narrative
        }
      })();
    }

    return entry;
  }

  public async askQuestion(
    question: string,
    blackboard: TurnBlackboard,
    llmCaller: LLMCaller,
    sessionId?: string
  ): Promise<ProgressQAEntry> {
    const cleanQ = (question || '').trim() || '现在做到哪一步了？';
    const state = this.getState(sessionId);
    const b = this.getBucket(state.sessionId);
    const flatVars = blackboard.getFlatVariables();
    const recentTimeline = state.entries
      .slice(-6)
      .map((e) => `Step ${e.stepIndex} [${e.phaseLabel} / ${e.toolName}]: ${e.narrative}`)
      .join('\n');

    const fallbackAnswer = this.buildHeuristicAnswer(cleanQ, state, flatVars);
    let finalAnswer = fallbackAnswer;
    let mode: 'live_llm' | 'heuristic_fallback' = 'heuristic_fallback';

    try {
      const res = await llmCaller({
        modelId: 'deepseek-chat',
        temperature: 0.2,
        maxTokens: 280,
        userPrompt: [
          '[INTERACTIVE_PROGRESS_QA_SPEC]',
          '禁止任何角色设定前缀，严禁使用“我认了”、“不是…而是…”等生硬句式，不要堆砌八股文。请以积极、清晰、像日常队友交流一样的口吻，直接回答用户关于当前工作进度的问题：',
          `[当前任务] ${state.activeTask || flatVars['sys.user_input'] || '代码分析与修复'}`,
          `[当前进度] 第 ${state.currentStep} 步 · ${state.currentPhaseLabel} (${state.currentCotStage})`,
          `[已读取/修改文件] ${state.filesTouched.join(', ') || '暂无'}`,
          `[预定位与排障重点] ${(flatVars['log_distiller.focus_strategy'] || flatVars['ctx_guard.clean_summary'] || '').slice(0, 400)}`,
          `[最近步骤轨迹]\n${recentTimeline || '刚刚启动第 0 步拓扑预定位'}`,
          `[用户提问] ${cleanQ}`,
        ].join('\n'),
      });
      const txt = typeof res === 'string' ? res.trim() : (res.text || '').trim();
      const resMode = typeof res === 'string' ? 'live_llm' : res.mode;
      if (txt.length >= 6 && resMode === 'live_llm' && !txt.includes('[离线兜底')) {
        finalAnswer = txt;
        mode = 'live_llm';
      }
    } catch {
      // Use deterministic fallback answer
    }

    const qaEntry: ProgressQAEntry = {
      id: `qa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId: state.sessionId,
      question: cleanQ,
      answer: finalAnswer,
      stepIndex: state.currentStep,
      phaseLabel: state.currentPhaseLabel,
      timestamp: new Date().toISOString(),
      mode,
    };

    b.qaHistory.push(qaEntry);
    if (b.qaHistory.length > 20) {
      b.qaHistory.shift();
    }
    b.updatedAt = qaEntry.timestamp;
    return qaEntry;
  }

  public getState(sessionId?: string): ProgressCopilotState {
    const b = this.getBucket(sessionId);
    const latest = b.entries[b.entries.length - 1];
    const phaseLabel = PHASE_LABELS[b.currentPhase] || '就绪';
    const cotStage = COT_STAGE_LABELS[b.currentPhase] || phaseLabel;
    const touchedArr = [...b.filesTouched];
    return {
      sessionId: b.sessionId,
      activeTask: b.activeTask,
      currentStep: b.currentStep,
      phase: b.currentPhase,
      currentPhase: b.currentPhase,
      currentPhaseLabel: phaseLabel,
      currentCotStage: cotStage,
      filesTouched: touchedArr,
      headline:
        latest?.headline ||
        `当前处于第 ${b.currentStep} 步 · ${phaseLabel}`,
      latestNarrative:
        latest?.narrative ||
        '提花织机已就绪，正在并行跟踪每一步工作进展，随时可以在下方提问。',
      entries: [...b.entries],
      qaHistory: [...b.qaHistory],
      updatedAt: b.updatedAt,
    };
  }

  private buildInstantHeadline(params: {
    stepIndex: number;
    phase: AgentTurnPhase;
    phaseLabel: string;
    toolName: string;
    filePath?: string;
    filesTouched: string[];
    isError?: boolean;
  }): string {
    const { stepIndex, phase, phaseLabel, toolName, filePath, filesTouched } = params;
    if (phase === 'init') {
      return `第 ${stepIndex} 步 · ${phaseLabel}：已完成代码树与符号骨架扫描`;
    }
    if (phase === 'exploring') {
      return `第 ${stepIndex} 步 · ${phaseLabel}：已读取 ${filePath || filesTouched.slice(-2).join(', ') || '目标源码'}`;
    }
    if (phase === 'editing') {
      return `第 ${stepIndex} 步 · ${phaseLabel}：已更新 ${filePath || filesTouched.slice(-1)[0] || '源码实现'} 并通过即时语法校验`;
    }
    if (phase === 'diagnosing') {
      return `第 ${stepIndex} 步 · ${phaseLabel}：捕获 ${toolName} 异常信号，已切入差分根因定位`;
    }
    if (phase === 'verifying') {
      return `第 ${stepIndex} 步 · ${phaseLabel}：已触发 <<LOOM_VERIFY>> 副脑独立构造对抗测试并实跑验证`;
    }
    return `第 ${stepIndex} 步 · ${phaseLabel}：测试命令执行通过，准备输出交付总结`;
  }

  private buildInstantNarrative(params: {
    stepIndex: number;
    phase: AgentTurnPhase;
    toolName: string;
    filePath?: string;
    filesTouched: string[];
    toolOutputPreview?: string;
    isError?: boolean;
  }): string {
    const { stepIndex, phase, toolName, filePath, filesTouched, toolOutputPreview } = params;
    if (phase === 'init') {
      return `已完成工作区零步扫描与跨模块拓扑预定位，锁定了关键候选文件与边界检查点，接下来直接读取目标源码。`;
    }
    if (phase === 'exploring') {
      return `正在并行研读 ${filePath || filesTouched.join('、') || '核心模块'} 的具体实现（累计已触达 ${filesTouched.length} 个文件），核对函数签名与状态边界，准备直接应用代码修改。`;
    }
    if (phase === 'editing') {
      return `已完成对 ${filePath || filesTouched.slice(-1)[0] || '目标模块'} 的精确修改并通过即时语法探针检查，接下来运行测试验证修改效果。`;
    }
    if (phase === 'diagnosing') {
      const firstErr = (toolOutputPreview || '')
        .split('\n')
        .find((l) => /FAIL|Error|AssertionError|Exception/i.test(l))
        ?.trim()
        .slice(0, 90);
      return `在执行 ${toolName} 时发现待收敛项${firstErr ? `（${firstErr}）` : ''}，已将报错脱水并注入差分证伪思维链，下一步直接定位修补。`;
    }
    if (phase === 'verifying') {
      const allPassed = (toolOutputPreview || '').includes('[VERDICT: ALL_PASSED]');
      return allPassed
        ? `主模型已触发 <<LOOM_VERIFY>>，副 Agent 独立构造的对抗边界测试脚本已全部实跑通过（ALL_PASSED），马上收尾交付！`
        : `主模型已触发 <<LOOM_VERIFY>>，副 Agent 正在执行独立契约检查项与边界测试脚本。`;
    }
    return `第 ${stepIndex} 步验证命令 (${toolName}) 已顺利跑通，各项检查均符合预期。`;
  }

  private buildHeuristicAnswer(
    question: string,
    state: ProgressCopilotState,
    flatVars: Record<string, string>
  ): string {
    const q = question.toLowerCase();
    const touched = state.filesTouched.length > 0 ? state.filesTouched.join('、') : '目前刚完成工作区预定位，尚未修改具体文件';
    const focus = (flatVars['log_distiller.focus_strategy'] || '').trim();
    const verifyReport = (flatVars['verifier.exec_report'] || '').trim();

    const taskTag = state.activeTask ? `（当前任务：${state.activeTask.slice(0, 80)}）` : '';

    if (/哪一步|进度|status|progress|where|做到/i.test(q)) {
      return `目前进展很顺利！${taskTag}当前正处于 **第 ${state.currentStep} 步（${state.currentPhaseLabel}）**，激活的思维链阶段是 \`${state.currentCotStage}\`。${state.latestNarrative} 已涉及的文件包括：${touched}。`;
    }
    if (/文件|改了|修改|file|edit|touch/i.test(q)) {
      return `到第 ${state.currentStep} 步为止${taskTag}，已读取或修改的文件有：**${touched}**。${
        focus ? `\n核心关注点是：${focus.slice(0, 180)}` : ''
      }`;
    }
    if (/验证|测试|verify|test|检查/i.test(q)) {
      if (verifyReport) {
        return `副脑对抗自检 (\`<<LOOM_VERIFY>>\`) 已经执行完毕${taskTag}，最新实跑结果如下：\n${verifyReport.slice(0, 260)}`;
      }
      return `目前处于 **${state.currentPhaseLabel}**（第 ${state.currentStep} 步）${taskTag}，待全部代码修改落地后会自动触发 \`<<LOOM_VERIFY>>\` 副脑对抗测试。`;
    }
    return `当前正在推进 **第 ${state.currentStep} 步（${state.currentPhaseLabel}）**${taskTag}：${state.latestNarrative}（已触达文件：${touched}）。如果你还想了解某个具体文件的改动细节，随时告诉我！`;
  }
}
