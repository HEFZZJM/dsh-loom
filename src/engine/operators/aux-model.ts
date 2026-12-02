/**
 * DSH Loom (提花织机) - Operator 2: AuxModel (额外模型解析、多路并发采样与动态规则编译)
 */

import fs from 'node:fs';
import type { AuxModelNode, ReplaceRule } from '../../schema.ts';
import type { TurnBlackboard } from '../blackboard.ts';

export interface AuxImageAttachmentInput {
  filePath: string;
  label?: string;
}

export interface LLMCallParams {
  modelId: string;
  reasoningEffort?: 'off' | 'low' | 'high' | 'max';
  systemPrompt?: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  outputKind?: 'text' | 'json_vars' | 'replace_rules';
  imageAttachments?: AuxImageAttachmentInput[];
}

export interface LLMCallResult {
  text: string;
  mode: 'live_llm' | 'offline_simulator';
  attachedImagesCount?: number;
}

export type LLMCaller = (params: LLMCallParams) => Promise<string | LLMCallResult>;

export interface AuxBranchResult {
  outputKey: string;
  promptSent: string;
  rawOutput: string;
  durationMs: number;
  mode: 'live_llm' | 'offline_simulator';
  attachedImagesCount?: number;
}

export interface AuxModelExecutionResult {
  branches: AuxBranchResult[];
}

export function extractScreenshotAttachmentsFromText(rawText: string, maxImages = 4): AuxImageAttachmentInput[] {
  if (!rawText || !rawText.includes('SCREENSHOT_PATH:')) return [];
  const results: AuxImageAttachmentInput[] = [];
  const seen = new Set<string>();
  const lineRe = /SCREENSHOT_PATH:\s*([^\r\n|]+?)(?:\s*\|\s*label=([^\r\n]+))?$/gm;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(rawText)) !== null) {
    const filePath = (m[1] || '').trim();
    const label = (m[2] || '').trim() || undefined;
    if (!filePath || seen.has(filePath)) continue;
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        seen.add(filePath);
        results.push({ filePath, label });
        if (results.length >= maxImages) break;
      }
    } catch {
      // ignore inaccessible path
    }
  }
  return results;
}

export async function executeAuxModelNode(
  node: AuxModelNode,
  namespace: string,
  blackboard: TurnBlackboard,
  llmCaller: LLMCaller
): Promise<AuxModelExecutionResult> {
  const baseSystemPrompt = node.systemPrompt
    ? blackboard.interpolate(node.systemPrompt, namespace)
    : undefined;

  // Execute all branches concurrently (Promise.all)
  const branchPromises = node.branches.map(async (branch): Promise<AuxBranchResult> => {
    const start = Date.now();
    const sysPrompt = branch.systemPrompt
      ? blackboard.interpolate(branch.systemPrompt, namespace)
      : baseSystemPrompt;
    const userPrompt = blackboard.interpolate(branch.promptTemplate, namespace);
    const resolvedModelId = blackboard.interpolate(node.model.modelId || '', namespace);
    const temp = branch.temperature ?? node.model.temperature ?? 0.5;

    // Two-Tier Log Distillation:
    // - Tier 1 (0ms local regex/frame extractor): when distilling tool logs in post-tool whose post-strip length is <= 1800 chars
    // - Tier 2 (AuxModel LLM distillation): when post-strip tool log exceeds 1800 chars
    const isTier1ToolLog =
      node.stage === 'post-tool' &&
      Boolean(node.condition?.includes('is_distillable_tool_log')) &&
      blackboard.state.sys.last_tool_output.length > 0 &&
      blackboard.state.sys.last_tool_output.length <= 1800;

    const screenshotSourceKey = branch.attachScreenshotsFromVar ?? node.attachScreenshotsFromVar;
    const screenshotSourceText = screenshotSourceKey
      ? screenshotSourceKey === '*'
        ? userPrompt
        : blackboard.interpolate(`{{${screenshotSourceKey}}}`, namespace)
      : userPrompt.includes('SCREENSHOT_PATH:')
        ? userPrompt
        : '';
    const imageAttachments = screenshotSourceText
      ? extractScreenshotAttachmentsFromText(screenshotSourceText, 4)
      : [];

    const callRes = isTier1ToolLog
      ? {
          text: extractTier1ToolLogSummary(blackboard.state.sys.last_tool_output),
          mode: 'offline_simulator' as const,
        }
      : await llmCaller({
          modelId: resolvedModelId,
          reasoningEffort: node.model.reasoningEffort,
          systemPrompt: sysPrompt,
          userPrompt,
          temperature: temp,
          maxTokens: node.model.maxTokens,
          outputKind: node.outputFormat.kind,
          ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
        });

    const rawOutput = typeof callRes === 'string' ? callRes : callRes.text;
    const mode = typeof callRes === 'string' ? 'live_llm' : callRes.mode;
    const attachedImagesCount =
      typeof callRes === 'string' ? undefined : callRes.attachedImagesCount;
    const durationMs = Date.now() - start;

    // Store raw output in {{namespace.<outputKey>}} (and session.* if persistSessionVars or session. prefix)
    blackboard.setVar(branch.outputKey, rawOutput, namespace);
    if (node.persistSessionVars && !branch.outputKey.startsWith('session.') && !branch.outputKey.startsWith('sys.')) {
      const cleanSub = branch.outputKey.includes('.') ? branch.outputKey.split('.').pop()! : branch.outputKey;
      blackboard.setVar(`session.${cleanSub}`, rawOutput, namespace);
    }
    const cleanImgBase = branch.outputKey.startsWith('session.')
      ? branch.outputKey.slice('session.'.length)
      : branch.outputKey;
    if (attachedImagesCount !== undefined) {
      blackboard.setVar(`${cleanImgBase}_images`, String(attachedImagesCount), namespace);
    }

    // Post-process structured outputs if requested
    if (node.outputFormat.kind === 'json_vars') {
      try {
        const parsed = extractJson<Record<string, unknown>>(rawOutput);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            const strVal = typeof v === 'string' ? v : JSON.stringify(v);
            blackboard.setVar(k, strVal, namespace);
            if (node.persistSessionVars && !k.startsWith('session.') && !k.startsWith('sys.')) {
              blackboard.setVar(`session.${k}`, strVal, namespace);
            }
          }
        }
      } catch {
        // Keep rawOutput in branch.outputKey even if JSON parse fails
      }
    } else if (node.outputFormat.kind === 'replace_rules') {
      try {
        const parsed = extractJson<Array<{ search: string; replace?: string; replaceWith?: string; matchType?: 'literal' | 'regex' | 'slot' }>>(rawOutput);
        if (Array.isArray(parsed)) {
          const rules: ReplaceRule[] = parsed.map((item, idx) => ({
            id: `dyn_${branch.outputKey}_${idx}`,
            enabled: true,
            matchType: item.matchType ?? 'literal',
            search: String(item.search ?? ''),
            replaceWith: String(item.replaceWith ?? item.replace ?? ''),
          }));
          blackboard.setDynamicRules(branch.outputKey, rules, namespace);
        }
      } catch {
        // Fallback empty dynamic rules
      }
    }

    return {
      outputKey: `${namespace}.${branch.outputKey}`,
      promptSent: userPrompt,
      rawOutput,
      durationMs,
      mode,
      ...(attachedImagesCount !== undefined ? { attachedImagesCount } : {}),
    };
  });

  const branches = await Promise.all(branchPromises);
  return { branches };
}

export function extractTier1ToolLogSummary(toolOutput: string): string {
  const pyFileLocs = [
    ...toolOutput.matchAll(/File "([^"]+)", line (\d+)/g),
  ].map((m) => `${m[1]}:${m[2]}`);
  const stdFileLocs = [
    ...toolOutput.matchAll(
      /([a-zA-Z0-9_./\\-]+\.(?:ts|tsx|js|jsx|mjs|py|rs|go|java|c|cc|cpp|h|hpp|sh|sql):\d+(?::\d+)?)/g
    ),
  ].map((m) => m[1]);
  const fileLocMatches = [
    ...new Set(
      [...stdFileLocs, ...pyFileLocs].filter(
        (loc) => !loc.includes('node_modules') && !loc.includes('<frozen')
      )
    ),
  ];
  const lines = toolOutput
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.includes('[已折叠 node_modules'));
  const errorLines = [
    ...new Set(
      lines.filter((l) =>
        /(?:Error|FAIL|FAILED|TypeError|ReferenceError|SyntaxError|AssertionError|KeyError|ValueError|CycleError|SerializationError|E\s+|error TS\d+|ERR_)/i.test(
          l
        )
      )
    ),
  ];
  const locs = fileLocMatches.length > 0 ? fileLocMatches.slice(0, 6).join(', ') : '未检测到业务源码行号';
  const primaryErr =
    errorLines.length > 0 ? errorLines.slice(0, 4).join(' | ') : lines.slice(-2).join(' | ') || '命令执行返回非零状态或长输出';

  return [
    `• 定位文件: ${locs}`,
    `• 核心报错: ${primaryErr}`,
    `• 根因归纳: 已剥离终端控制符与框架内部调用栈，聚焦业务源码栈顶位置`,
    `• 按需展开: 如需查看完整上下文或底层堆栈，可调用 loom_expand 工具按行号或关键词检索原文`,
  ].join('\n');
}

function extractJson<T>(text: string): T {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    // Resilient fallback if JSON object was slightly truncated or wrapped in prose
    const objMatch = candidate.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]) as T;
      } catch {
        // continue to key-value recovery
      }
    }
    const recovered: Record<string, string> = {};
    const kvRegex = /"([a-zA-Z0-9_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = kvRegex.exec(candidate)) !== null) {
      recovered[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n');
    }
    if (Object.keys(recovered).length > 0) {
      return recovered as unknown as T;
    }
    throw new Error('Failed to parse JSON');
  }
}

/**
 * Default smart LLM caller that supports:
 * 1. Real OpenAI/DeepSeek compatible API when DSH_API_KEY or DEEPSEEK_API_KEY is configured
 * 2. Structural heuristic parser fallback for zero-config offline Studio Dry-Run
 */
export function createDefaultLLMCaller(customConfig?: {
  apiKey?: string;
  baseUrl?: string;
  resolveDynamicCredentials?: () => Promise<{ apiKey?: string; baseUrl?: string } | undefined>;
}): LLMCaller {
  return async (params: LLMCallParams): Promise<LLMCallResult> => {
    let apiKey = customConfig?.apiKey || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY;
    let rawBaseUrl = customConfig?.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';

    if (!apiKey && customConfig?.resolveDynamicCredentials) {
      try {
        const dyn = await customConfig.resolveDynamicCredentials();
        if (dyn?.apiKey) apiKey = dyn.apiKey;
        if (dyn?.baseUrl) rawBaseUrl = dyn.baseUrl;
      } catch {
        // ignore credential resolution error
      }
    }

    const baseUrl = rawBaseUrl.replace(/\/$/, '');

    if (apiKey) {
      try {
        const messages: Array<{ role: string; content: string }> = [];
        if (params.systemPrompt) {
          messages.push({ role: 'system', content: params.systemPrompt });
        }
        messages.push({ role: 'user', content: params.userPrompt });

        const useReasoner =
          (params.reasoningEffort && params.reasoningEffort !== 'off') ||
          params.modelId === 'peer-reasoner' ||
          params.modelId === 'deepseek-reasoner';
        const resolvedHttpModel =
          params.modelId === 'peer-reasoner' || (useReasoner && (!params.modelId || params.modelId === 'deepseek-chat'))
            ? 'deepseek-reasoner'
            : params.modelId || 'deepseek-chat';
        const reqBody: Record<string, unknown> = {
          model: resolvedHttpModel,
          messages,
          max_tokens: params.maxTokens ?? (useReasoner ? 8192 : 1024),
        };
        if (resolvedHttpModel !== 'deepseek-reasoner') {
          reqBody.temperature = params.temperature ?? 0.5;
        }

        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(reqBody),
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = data.choices?.[0]?.message?.content;
          if (content) {
            return { text: content.trim(), mode: 'live_llm' };
          }
        }
      } catch {
        // Fallback to heuristic parser if network fails
      }
    }

    return {
      text: simulateAuxModelResponse(params),
      mode: 'offline_simulator',
    };
  };
}

function simulateAuxModelResponse(params: LLMCallParams): string {
  const prompt = params.userPrompt;

  // Case 1: Dynamic UI widget compiler (`outputFormat.kind === 'replace_rules'`)
  if (params.outputKind === 'replace_rules') {
    const widgetMatches = [...prompt.matchAll(/<ui-widget\s+id=["']([^"']+)["']\s+spec=["']([^"']+)["']\s*\/>/g)];
    if (widgetMatches.length > 0) {
      const rules = widgetMatches.map((m) => {
        const [fullTag, widgetId, spec] = m;
        const interactiveHtml = `<div class="loom-rendered-widget" data-widget-id="${widgetId}" style="border:1px solid #38bdf8;border-radius:10px;padding:14px;background:linear-gradient(135deg,#0f172a,#1e293b);color:#e2e8f0;margin:10px 0;">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
    <strong style="color:#38bdf8;">⚡ Interactive Port [${widgetId}]</strong>
    <span style="font-size:11px;background:#0284c7;padding:2px 8px;border-radius:99px;">Compiled by AuxModel</span>
  </div>
  <p style="font-size:13px;margin:0 0 10px;color:#94a3b8;">${spec}</p>
  <div style="display:flex;gap:10px;align-items:center;">
    <input type="range" min="1" max="100" value="68" oninput="this.nextElementSibling.textContent = this.value + '%'" style="flex:1;accent-color:#38bdf8;" />
    <span style="font-family:monospace;color:#38bdf8;font-weight:bold;">68%</span>
  </div>
</div>`;
        return {
          search: fullTag,
          replaceWith: interactiveHtml,
          matchType: 'literal',
        };
      });
      return JSON.stringify(rules, null, 2);
    }
  }

  // Case 2: JSON Intent & Cartridge Archetype Router (`outputFormat.kind === 'json_vars'`)
  if (params.outputKind === 'json_vars') {
    const userTaskSlice = prompt.includes('[USER_PROMPT]:')
      ? prompt.split('[USER_PROMPT]:').pop() || prompt
      : prompt.includes('[USER_TASK]')
        ? (prompt.split('[USER_TASK]').pop() || '').split('[WORKSPACE_SCAN]')[0] || prompt
        : prompt;
    if (
      (params.systemPrompt && params.systemPrompt.includes('[CARTRIDGE_ROUTER_SPEC]')) ||
      prompt.includes('[CARTRIDGE_ROUTER_SPEC]')
    ) {
      let archetype = 'TACTILE_HARDWARE';
      let surface_polarity = 'DARK_ANODIZED';
      let interaction_density = 'HIGH_TACTILE_CONTROLS';
      let rationale = '实体工业仪器与高触感面板构图母体';
      if (/专刊|画册|石谱|博物馆|书店|手账|杂志|典籍|展览|bauhaus|editorial|monograph|typography|歌单|黑胶/i.test(userTaskSlice)) {
        archetype = 'EDITORIAL_PRESS';
        surface_polarity = 'WARM_PAPER_LIGHT';
        interaction_density = 'EDITORIAL_NARRATIVE_SCROLL';
        rationale = '编辑级出版长卷与巨幅字阶网格构图母体';
      } else if (/风洞|翼型|流体|天体|三体|物理|粒子|场论|电磁|波动|实时模拟|仿真|airfoil|fluid|simulation|physics/i.test(userTaskSlice)) {
        archetype = 'SPATIAL_LAB';
        surface_polarity = 'DEEP_OPTICAL_CHAMBER';
        interaction_density = 'REALTIME_SIMULATION_STAGE';
        rationale = '高分屏全画幅实时物理仿真画布与半透明实验舱母体';
      } else if (/调度|运行图|铁路|时刻表|监控|看板|工作台|金融|行情|sbb|dispatch|telemetry|workbench|dashboard/i.test(userTaskSlice)) {
        archetype = 'DATA_WORKBENCH';
        surface_polarity = 'CRISP_INSTRUMENT_CONTRAST';
        interaction_density = 'DENSE_TABULAR_TELEMETRY';
        rationale = '高密度等宽数字对齐与精密时空运行图工作台母体';
      }
      return JSON.stringify({
        domain: 'FRONTEND_UI',
        archetype,
        surface_polarity,
        interaction_density,
        route_rationale: rationale,
      });
    }
    const isDebug = /报错|bug|fix|失败|异常|日志|test|error/i.test(userTaskSlice);
    const isUi = /界面|前端|网页|网站|页面|歌单|试听|手账|排版|看板|观测台|index\.html|\bfrontend\b|\bweb\s+ui\b/i.test(
      userTaskSlice
    );
    return JSON.stringify({
      task_type: isDebug ? 'bugfix_diagnostics' : isUi ? 'FRONTEND_UI' : 'architecture_engineering',
      risk_level: isDebug ? 'medium' : 'low',
      focus_strategy: isDebug
        ? '优先定位报错栈顶文件与行号，避免无目的全仓 grep；工具长输出已启用自动脱水'
        : isUi
          ? '围绕具体业务领域的物理媒介隐喻构建专属视觉与交互秩序，杜绝千篇一律的默认样式模板'
          : '先读取核心接口定义与变更热点，保持向后兼容与单测覆盖',
      verify_cmd: isDebug ? 'node ./src/test-pipeline.ts' : 'npm run build',
    });
  }

  // Case 2a-visual: Visual Art Director & Browser QA End-of-Turn Gate
  if (params.systemPrompt && params.systemPrompt.includes('[VISUAL_ART_DIRECTOR_TURN_STOP_GATE_SPEC]')) {
    const hasHardBrowserDefects = prompt.includes('status="DEFECTS_DETECTED"');
    if (hasHardBrowserDefects) {
      return [
        '<visual_gate_audit>',
        '- VISUAL_VERDICT: REJECT',
        '- VISUAL_FIX_DIRECTIVES: 请立即根据上方无头浏览器实测报告修复所有客观渲染/对比度/重叠或交互缺陷，确保首屏构图主次分明且零报错。',
        '</visual_gate_audit>',
      ].join('\n');
    }
    return [
      '<visual_gate_audit>',
      '- VISUAL_VERDICT: PASS',
      '- VISUAL_FIX_DIRECTIVES: NONE',
      '</visual_gate_audit>',
    ].join('\n');
  }

  // Case 2a: Peer-Reasoner End-of-Turn Gate (`<cot_phase_1_checklist>` + `<cot_phase_2_test_scripts>`)
  if (
    (params.systemPrompt &&
      (params.systemPrompt.includes('PEER_REASONER_TURN_STOP_GATE_SPEC') ||
        params.systemPrompt.includes('cot_phase_1_checklist'))) ||
    prompt.includes('PEER_REASONER_TURN_STOP_GATE_SPEC')
  ) {
    return [
      `<cot_phase_1_checklist>`,
      `- STATIC_VERDICT: PASS`,
      `- STATIC_ISSUES: NONE`,
      `[CHECKLIST_ITEMS]`,
      `- ID: CHK-01 | TARGET: src/engine/pipeline.ts | INVARIANT: post-tool 阶段必须在修改工具输出后写入 LoomCompressionVault 并生成 loom:ref# 句柄 | FALSIFY_IF: sys.last_tool_ref 为空或保险库无法按句柄展开原文`,
      `- ID: CHK-02 | TARGET: src/engine/vault.ts | INVARIANT: 滑动窗口折叠 (foldSlidingWindowMessages) 必须保留最近 N 步工具消息并折叠更早步骤 | FALSIFY_IF: 旧工具输出未被折叠或折叠后无法通过 loom_expand 检索`,
      `- ID: CHK-03 | TARGET: src/engine/blackboard.ts | INVARIANT: getStaticSystemSections 与 getPromptContextSnapshot 必须严格分离以保证顶层 System Prompt 零变更 | FALSIFY_IF: prompt_context 混入静态系统段`,
      `[SCRIPT_MAPPING]`,
      `- SCRIPT-01 -> 验证 CHK-01, CHK-02: 校验 Vault 归档句柄格式与滑窗折叠导出契约`,
      `- SCRIPT-02 -> 验证 CHK-03: 校验 Blackboard 静态系统段与动态快照隔离契约`,
      `</cot_phase_1_checklist>`,
      ``,
      `<cot_phase_2_test_scripts>`,
      '```sh',
      `# @verify CHK-01, CHK-02`,
      `node -e "const fs=require('fs');const s=fs.readFileSync('src/engine/vault.ts','utf8');if(!s.includes('foldSlidingWindowMessages'))process.exit(1);console.log('PASS CHK-01/02: Vault & Sliding-Window Folding verified')"`,
      '```',
      '```sh',
      `# @verify CHK-03`,
      `node -e "const fs=require('fs');const s=fs.readFileSync('src/engine/blackboard.ts','utf8');if(!s.includes('getStaticSystemSections')||!s.includes('getPromptContextSnapshot'))process.exit(1);console.log('PASS CHK-03: KV-Cache System Section Isolation verified')"`,
      '```',
      `</cot_phase_2_test_scripts>`,
    ].join('\n');
  }

  // Case 2b: Bespoke Art Direction Synthesis (`[BESPOKE_ART_DIRECTION_SYNTHESIS_SPEC]`)
  if (
    prompt.includes('[BESPOKE_ART_DIRECTION_SYNTHESIS_SPEC]') ||
    prompt.includes('DOMAIN_MATERIAL_METAPHOR')
  ) {
    const userPromptPart = (prompt.split('[USER_PROMPT]')[1] || prompt).trim().replace(/\s+/g, ' ').slice(0, 96);
    return [
      `1. [PROTAGONIST_AND_MACRO_COMPOSITION · 核心主角与全屏主次秩序]: 针对用户诉求（${userPromptPart}）确立唯一的视觉与体验核心主角，将整屏视口作为统一画幅进行全局构图，确保核心主角在首屏完整舒展、占据主导视觉重心，辅助说明与外围控件保持克制退让，绝不喧宾夺主或挤占核心舞台。`,
      `2. [ATMOSPHERIC_WORLDVIEW_AND_TONE · 整体意境、色彩极性与质感统一]: 构建契合主题气质的统一色彩极性、光影层次与排印秩序，杜绝未经调校的刺眼纯色或拼凑感模板，让每一处表面肌理与留白呼吸都融于同一审美场域。`,
      `3. [EXPRESSIVE_SOUL_AND_VITALITY · 造型神韵与鲜活生命力]: 聚焦作品整体的造型比例、神韵张力与自然的交互反馈，以克制而精准的细节赋予作品鲜活生命力，而非机械堆砌无关的次要模块。`,
    ].join('\n');
  }

  // Case 2c: Agentless-style Hierarchical Code Pre-Localization (`[CANDIDATE_FILES]` / `[SYMBOL_ANCHORS]`)
  if (
    prompt.includes('CANDIDATE_FILES') ||
    prompt.includes('SYMBOL_ANCHORS') ||
    (params.systemPrompt && params.systemPrompt.includes('CANDIDATE_FILES'))
  ) {
    const hitLines = prompt
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^(?:HIT|FILE):/i.test(l))
      .slice(0, 6);
    const dynamicHits =
      hitLines.length > 0
        ? hitLines.map((h) => `- ${h}`).join('\n')
        : `- src/engine/pipeline.ts:142 | runStage / runFullTurnSimulation\n- src/engine/vault.ts:88 | LoomCompressionVault.foldSlidingWindowMessages\n- src/index.ts:309 | agent/pre-step waterfall hook`;
    return [
      `[CANDIDATE_FILES]`,
      `- src/engine/pipeline.ts (洋葱流水线调度、post-tool 存证与滑窗折叠集成)`,
      `- src/engine/vault.ts (LoomCompressionVault 可逆保险库与滑动窗口观察折叠)`,
      `- src/index.ts (DeepSeek Harness 宿主钩子、loom_expand 工具与消息重写)`,
      `[SYMBOL_ANCHORS]`,
      dynamicHits,
      `[SEARCH_CONSTRAINT]`,
      `- 已完成工作区目录树与符号预定位，跳过全仓盲目 ls/find，直接按上述文件与行号读取或修改。`,
    ].join('\n');
  }

  // Case 3: Tool Output / Terminal Log Distillation (Real regex/AST log extractor when offline)
  if (
    prompt.includes('工具输出') ||
    prompt.includes('终端日志') ||
    prompt.includes('堆栈') ||
    prompt.includes('FAIL') ||
    prompt.includes('Error:') ||
    prompt.includes('error TS')
  ) {
    const fileLocMatches = [
      ...new Set(
        [...prompt.matchAll(/([a-zA-Z0-9_./\\-]+\.(?:ts|tsx|js|jsx|mjs|py|rs|go|java|cpp):\d+(?::\d+)?)/g)]
          .map((m) => m[1])
          .filter((loc) => !loc.includes('node_modules'))
      ),
    ];
    const errorLines = [
      ...new Set(
        prompt
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => /(?:Error|FAIL|TypeError|ReferenceError|SyntaxError|AssertionError|error TS\d+|ERR_)/i.test(l))
      ),
    ];
    const locs = fileLocMatches.length > 0 ? fileLocMatches.join(', ') : '未检测到业务源码行号';
    const primaryErr = errorLines.length > 0 ? errorLines.slice(0, 2).join(' | ') : '命令执行返回非零状态或长输出';

    return [
      `• 定位文件: ${locs}`,
      `• 核心报错: ${primaryErr}`,
      `• 根因归纳: 已剥离终端控制符与框架内部调用栈，聚焦业务源码栈顶位置`,
      `• 按需展开: 如需查看完整上下文或底层堆栈，可调用 loom_expand 工具按行号或关键词检索原文`,
    ].join('\n');
  }

  // Case 4: Git / Engineering context distillation
  if (prompt.includes('Git') || prompt.includes('工作区') || prompt.includes('提炼')) {
    return `• 架构焦点：dsh-loom (提花织机) 三大算子流水线与 DeepSeek Harness 宿主钩子集成
• 变更热点：src/index.ts (pre-step 与工具长消息脱水), src/engine/pipeline.ts (洋葱调度器)
• 缓存状态：首步上下文已锁定 (runOncePerTurn)，后续工具循环保持前缀稳定`;
  }

  return `[AuxModel (${params.modelId}, T=${params.temperature ?? 0.3}) 提纯摘要]: 已完成对输入内容（${prompt.slice(0, 36)}...）的高密度结构化提炼。`;
}
