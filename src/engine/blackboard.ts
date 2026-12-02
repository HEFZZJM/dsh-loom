/**
 * DSH Loom (提花织机) - Namespace-Isolated Variable Blackboard & Context Carrier
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentTurnPhase, ReplaceRule } from '../schema.ts';

const __bbDir = path.dirname(fileURLToPath(import.meta.url));
const RESOLVED_PROBE_SCRIPT = [
  path.resolve(__bbDir, '../scripts/visual-browser-probe.mjs'),
  path.resolve(__bbDir, '../../scripts/visual-browser-probe.mjs'),
]
  .find((p) => fs.existsSync(p))
  ?.split(path.sep)
  .join('/') ?? path.resolve(__bbDir, '../scripts/visual-browser-probe.mjs').split(path.sep).join('/');

export function resolveLoomDataDir(): string {
  const custom = process.env.LOOM_DATA_DIR?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), '.dsh', 'storages', 'dsh-loom');
}

export function resolveLoomTmpDir(): string {
  const customTmp = process.env.LOOM_TMP_DIR?.trim();
  if (customTmp) return path.resolve(customTmp);
  const customData = process.env.LOOM_DATA_DIR?.trim();
  if (customData) return path.join(path.resolve(customData), 'tmp');
  return os.tmpdir();
}

export interface PersistedSessionBlackboard {
  version: string;
  sessionId: string;
  updatedAt: string;
  turnCount: number;
  sessionStore: Record<string, string>;
  sessionTouchedFiles: string[];
}

function sanitizeSessionFileKey(sessionId: string): string {
  return sessionId
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 96);
}

export function getPersistedSessionFilePath(sessionId: string): string | null {
  const clean = (sessionId || '').trim();
  if (!clean || clean === 'default') return null;
  const safeKey = sanitizeSessionFileKey(clean);
  if (!safeKey) return null;
  return path.join(resolveLoomDataDir(), 'sessions-blackboard', `${safeKey}.json`);
}

export function loadPersistedSessionBlackboard(sessionId: string): PersistedSessionBlackboard | null {
  const filePath = getPersistedSessionFilePath(sessionId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const sessionStore: Record<string, string> = {};
    if (raw.sessionStore && typeof raw.sessionStore === 'object') {
      for (const [k, v] of Object.entries(raw.sessionStore)) {
        if (typeof v === 'string') sessionStore[k] = v;
      }
    }
    const sessionTouchedFiles = Array.isArray(raw.sessionTouchedFiles)
      ? raw.sessionTouchedFiles.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
      : [];
    return {
      version: String(raw.version || '6.0.0'),
      sessionId,
      updatedAt: String(raw.updatedAt || ''),
      turnCount: Number(raw.turnCount || 0) || 0,
      sessionStore,
      sessionTouchedFiles,
    };
  } catch {
    return null;
  }
}

export function savePersistedSessionBlackboard(params: {
  sessionId: string;
  turnCount: number;
  sessionStore: Record<string, string>;
  sessionTouchedFiles: Iterable<string>;
}): boolean {
  const filePath = getPersistedSessionFilePath(params.sessionId);
  if (!filePath) return false;
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload: PersistedSessionBlackboard = {
      version: '6.0.0',
      sessionId: params.sessionId,
      updatedAt: new Date().toISOString(),
      turnCount: params.turnCount,
      sessionStore: { ...params.sessionStore },
      sessionTouchedFiles: [...params.sessionTouchedFiles],
    };
    const json = JSON.stringify(payload, null, 2);
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.writeFileSync(tmpPath, json, 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      fs.writeFileSync(filePath, json, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

export function isExplicitBackendOnlyInput(userInput: string): boolean {
  if (!userInput) return false;
  if (/(?:不要改前端|不改前端|不动前端|不要动页面|仅后端|只写后端)/i.test(userInput)) {
    return true;
  }
  const hasFrontendMention =
    /\.(?:html?|css|scss|vue|svelte|jsx|tsx|astro)\b/i.test(userInput) ||
    /(?:前端|界面|页面|网页|网站|组件|样式|配色|画布|视觉|工作台|\bui\b|\bdom\b|react|vue|tailwind|vite)/i.test(
      userInput
    );
  if (hasFrontendMention) {
    return false;
  }
  return (
    /(?:run_ci\.py|pytest|\.cob\b|\.vim\b|cargo\s+test|go\s+test)/i.test(userInput) ||
    /(?:\b(?:fastapi|flask|django|sqlalchemy|sqlite3?|postgres|postgresql|redis|grpc|prisma|unittest|uvicorn)\b|\b[a-zA-Z0-9_/-]+\.(?:py|go|rs|sql|rb|java|cpp|cc|c)\b)/i.test(
      userInput
    )
  );
}

export function isAestheticRestylePrompt(userInput: string): boolean {
  if (!userInput) return false;
  return /(?:换(?:一?个|一?种|一?套|套)?(?:全新)?(?:视觉|配色|主题|审美|界面|设计)?风格|改(?:成|为|用)[^\n，。,.]{0,22}(?:风|风格|主题|极简|包豪斯|赛博|复古|暗黑|浅色|亮色|纸感|木质|工业|瑞士|日系|杂志|画报)|重做(?:一下)?(?:整套)?(?:视觉|界面|外观|UI|排版|风格)|推倒重(?:来|做)|切换(?:为|成|到)(?:浅色|亮色|深色|暗色|日间|夜间)(?:模式|主题|风格)|\b(?:restyle|redesign\s+(?:the\s+)?(?:entire\s+)?(?:ui|look|theme|interface|visuals)|switch\s+(?:to\s+a\s+)?(?:completely\s+)?(?:new\s+)?(?:theme|aesthetic|style)|change\s+(?:the\s+)?(?:visual\s+style|design\s+language|theme\s+to))\b)/i.test(
    userInput
  );
}

export type SessionPivotKind =
  | ''
  | 'aesthetic_restyle'
  | 'layer_shift_to_backend'
  | 'layer_shift_to_frontend';

export function detectAndApplySessionPivot(
  userInput: string,
  sessionStore: Record<string, string>
): SessionPivotKind {
  if (!userInput || !sessionStore) return '';
  const hasLockedFrontendDna = Boolean(sessionStore.archetype || sessionStore.aesthetic_vision);
  if (hasLockedFrontendDna && isAestheticRestylePrompt(userInput)) {
    if (sessionStore.archetype) {
      sessionStore.previous_archetype = sessionStore.archetype;
    }
    delete sessionStore.archetype;
    delete sessionStore.surface_polarity;
    delete sessionStore.interaction_density;
    delete sessionStore.aesthetic_vision;
    sessionStore.active_domain = 'FRONTEND_UI';
    return 'aesthetic_restyle';
  }
  if (
    (sessionStore.active_domain === 'FRONTEND_UI' || sessionStore.domain === 'FRONTEND_UI') &&
    isExplicitBackendOnlyInput(userInput)
  ) {
    return 'layer_shift_to_backend';
  }
  if (
    sessionStore.active_domain === 'BACKEND' &&
    detectFrontendVisualTask(userInput, '')
  ) {
    sessionStore.active_domain = 'FRONTEND_UI';
    return 'layer_shift_to_frontend';
  }
  return '';
}

export function detectHighRiskSurface(userInput: string, filesTouched: string): boolean {
  const combined = `${userInput || ''}\n${filesTouched || ''}`;
  return /(?:(?:^|[^a-z0-9])(?:auth|rbac|acl|permission|permissions|crypto|jwt|oauth|token|secret|vault|cipher|signature|hmac|ledger|payment|billing|wallet|escrow|sql_injection|quine)(?:[^a-z0-9]|$)|禁止读取自身|不得使用|反作弊|权限校验|签名验签|验签|账本|资金)/i.test(
    combined
  );
}

export type TurnIntentKind = 'chat_readonly' | 'micro_edit' | 'build_or_fix';

export function isConversationalOrReadOnlyIntent(userInput: string): boolean {
  const q = (userInput || '').trim();
  if (!q) return true;

  // Explicit read-only / do-not-edit guard always wins
  if (
    /(?:先别改|不要改|别改代码|别动代码|不用改|不用修改|不要修改|只读|仅分析|只解释|先聊聊|先讨论|don['’]?t\s+(?:edit|modify|change|touch|write)|do\s+not\s+(?:edit|modify|change|touch|write)|read[\s-]?only|just\s+(?:explain|answer|discuss|tell\s+me|compare|review))/i.test(
      q
    )
  ) {
    return true;
  }

  // Explicit build / create / edit / fix / restyle intent -> NOT read-only
  const hasExplicitModifyVerb =
    /(?:写一?个|做一?个|帮我(?:写|做|改|修|建|搭|调|加|删|重做|重构|优化|生成|实现|部署)|创建|新建|生成|搭建|打造|实现|重构|重做|改造|修改|改动|更改|更新|修复|修一下|修好|解决|补全|补上|补充|加上|添加|新增|扩建|删除|移除|清理|换(?:一?个|一?种|一?套)?风格|改成|换成|升级|部署|安装|配置|\b(?:write|create|build|make|implement|add|fix|repair|patch|edit|modify|update|change|refactor|redesign|restyle|rewrite|remove|delete|clean\s+up|optimize|upgrade|deploy|install|configure|scaffold|generate)\b)/i.test(
      q
    );
  if (hasExplicitModifyVerb) {
    return false;
  }

  // Pure Q&A, code reading, comparison, brainstorming, or short conversational chat
  const hasQuestionOrExploreCue =
    /(?:看看|看一下|查一下|查看|解释|说明|介绍|讲讲|聊聊|分析|对比|区别|怎么选|选哪个|为什么|为啥|什么意思|怎么实现|原理|建议|想法|能不能|有没有|如何看|评价|总结一下|好不好|会不会|是不是|怎么样|对吧|吗[?？]?$|git\s+(?:log|status|diff|show|blame)|\b(?:explain|describe|compare|why|what\s+is|what\s+are|how\s+does|how\s+do|how\s+to\s+choose|show\s+me|check|inspect|review|summarize|discuss|recommend|difference\s+between|opinion|thoughts)\b|[?？]\s*$)/i.test(
      q
    );
  if (hasQuestionOrExploreCue) {
    return true;
  }

  // Short casual message without code-building cues
  if (q.length <= 40 && !/\.(?:html?|jsx|tsx|vue|svelte|py|ts|js|go|rs|sql)\b/i.test(q)) {
    return true;
  }

  return false;
}

export function classifyTurnIntent(userInput: string, filesTouched = ''): TurnIntentKind {
  if (filesTouched && filesTouched.trim().length > 0) {
    return 'build_or_fix';
  }
  return isConversationalOrReadOnlyIntent(userInput) ? 'chat_readonly' : 'build_or_fix';
}

export function isPassingTestExecution(params: {
  toolName?: string;
  command?: string;
  output?: string;
  isError?: boolean;
  commandCrashed?: boolean;
}): boolean {
  if (params.isError || params.commandCrashed) return false;
  const tName = (params.toolName || '').toLowerCase();
  if (
    tName &&
    !['bash', 'shell', 'exec', 'terminal', 'run_command', 'tool', ''].includes(tName)
  ) {
    return false;
  }
  const cmd = params.command || '';
  const out = params.output || '';
  if (!cmd && !out) return false;

  // Reject if output carries explicit test failure or nonzero exit indicators
  if (
    /(?:\b[1-9]\d*\s+failed\b|\bFAILED\b|\bFAIL[:\s]|AssertionError|Traceback \(most recent|\[exit code:\s*[1-9]|error TS\d+)/i.test(
      out
    )
  ) {
    return false;
  }

  const cmdLooksLikeTestRunner =
    /(?:^|[\s;&|()])(?:pytest|python3?\s+-m\s+(?:pytest|unittest)|python3?\s+[^\s;|&]*(?:test|run_ci)[^\s;|&]*\.py|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|npx\s+(?:vitest|jest|mocha)\b|vitest\b|jest\b|node\s+(?:[^\s;|&]*\s+)?--test\b|cargo\s+test\b|go\s+test\b|ctest\b|mvn\s+test\b|gradle\s+test\b)/i.test(
      cmd
    );
  const outLooksLikePassingSuite =
    /(?:\b[1-9]\d*\s+passed\b|\bRan\s+[1-9]\d*\s+tests?\s+in\b[\s\S]{0,160}\bOK\b|\bTest Suites:\s*[1-9]\d*\s+passed\b|\bPASS\s+\S+\.(?:test|spec|py)\b|#\s*pass\s+[1-9]\d*[\s\S]{0,80}#\s*fail\s+0\b|\bok\s+\S+\s+\d+\.\d+s\b|\bALL\s+TESTS?\s+PASSED\b)/i.test(
      out
    );

  return cmdLooksLikeTestRunner || outLooksLikePassingSuite;
}

export function detectWorkspaceStrayFiles(workspace: string, userInput = ''): string[] {
  const cleanWs = (workspace || '').trim();
  if (!cleanWs || !fs.existsSync(cleanWs)) return [];
  const skip = new Set([
    'node_modules',
    '.git',
    'lib',
    'dist',
    '__pycache__',
    '.pytest_cache',
    '.venv',
    'venv',
    '.loom',
  ]);
  let initSet: Set<string> | null = null;
  try {
    const snapHash = crypto.createHash('md5').update(cleanWs).digest('hex').slice(0, 12);
    const snapFile = path.join(os.tmpdir(), `.loom_init_ws_${snapHash}.json`);
    if (fs.existsSync(snapFile)) {
      initSet = new Set<string>(JSON.parse(fs.readFileSync(snapFile, 'utf8')));
    }
  } catch {
    // ignore snapshot read error
  }

  const stray: string[] = [];
  const lowerPrompt = (userInput || '').toLowerCase();
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || stray.length >= 12) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (skip.has(ent.name) || ent.name.startsWith('._') || ent.name === '.DS_Store') continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(cleanWs, full).split(path.sep).join('/');
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (initSet && initSet.has(rel)) continue;
        const baseLower = ent.name.toLowerCase();
        const isObviousTemp =
          /^(?:\.loom_verify_tmp_|\.stray_|tmp[_.-]|temp[_.-]|debug[_.-]|probe[_.-]|scratch[_.-])/i.test(
            ent.name
          ) ||
          /\.(?:tmp|bak|orig|swp)$/i.test(ent.name) ||
          (baseLower === 'test_results.json' && !lowerPrompt.includes('test_results.json'));
        if (isObviousTemp) {
          stray.push(rel);
        }
      }
    }
  };
  walk(cleanWs, 0);
  return stray;
}

export function detectFrontendVisualTask(userInput: string, filesTouched: string): boolean {
  if (isExplicitBackendOnlyInput(userInput)) {
    return false;
  }
  if (/\.(?:html|htm|vue|svelte|jsx|tsx|astro)\b/i.test(filesTouched)) {
    return true;
  }
  if (!userInput) return false;
  // Daily-chat protection: pure Q&A / discussion mentioning React/UI/frontend must NOT trigger art direction or Chrome probe
  if (isConversationalOrReadOnlyIntent(userInput)) {
    return false;
  }
  return /(?:\.(?:html?|vue|svelte|jsx|tsx|astro)\b|前端|界面|页面|网页|网站|工作台|画布|仪表盘|看板|观测|展厅|图谱|模拟器|合成器|采样器|磁带|风洞|翼型|运行图|调度台|专刊|画册|音序器|示波器|沙盘|排版|手账|歌单|试听|海报|卡片|视觉|landing\s*page|dashboard|web\s*app|\bui\b|canvas|svg|interactive|visualizer|synthesizer|portfolio|editorial|monograph|chronograph|\bvite\b|\breact\b|\bnext\.?js\b)/i.test(
    userInput
  );
}

export interface BrownfieldDnaScan {
  mode: 'greenfield' | 'brownfield';
  hasHtml: boolean;
  summary: string;
}

const brownfieldScanCache = new Map<string, { atMs: number; result: BrownfieldDnaScan }>();

export function scanWorkspaceBrownfieldDna(workspace: string): BrownfieldDnaScan {
  const cleanWs = (workspace || '').trim();
  if (!cleanWs || !fs.existsSync(cleanWs)) {
    return { mode: 'greenfield', hasHtml: false, summary: '' };
  }
  const now = Date.now();
  const cached = brownfieldScanCache.get(cleanWs);
  if (cached && now - cached.atMs < 1500) {
    return cached.result;
  }

  // Guard: never treat dsh-loom's own plugin repository root as a brownfield target app during unit tests
  try {
    const pkgPath = path.join(cleanWs, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkgTxt = fs.readFileSync(pkgPath, 'utf8');
      if (/"name"\s*:\s*"dsh-loom"/.test(pkgTxt)) {
        const res: BrownfieldDnaScan = { mode: 'greenfield', hasHtml: false, summary: '' };
        brownfieldScanCache.set(cleanWs, { atMs: now, result: res });
        return res;
      }
    }
  } catch {
    // ignore package.json check error
  }

  const skipDirs = new Set([
    'node_modules',
    '.git',
    'lib',
    'dist',
    'presets',
    'tests',
    '.pytest_cache',
    '__pycache__',
    '.loom',
  ]);
  const feFiles: Array<{ rel: string; text: string; lines: number }> = [];
  const codeFiles: Array<{ rel: string; text: string; lines: number }> = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 2 || feFiles.length >= 6 || codeFiles.length >= 10) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || skipDirs.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.size === 0 || st.size > 300_000) continue;
          const rel = path.relative(cleanWs, full).split(path.sep).join('/');
          if (
            /\.(?:html|htm|css|scss|vue|svelte|jsx|tsx)$/i.test(ent.name) &&
            !/(?:^|_|\.)(?:test|spec|config)\./i.test(ent.name)
          ) {
            const text = fs.readFileSync(full, 'utf8');
            feFiles.push({ rel, text, lines: text.split(/\r?\n/).length });
          } else if (/\.(?:py|ts|js|mjs|go|rs|sql)$/i.test(ent.name)) {
            const text = fs.readFileSync(full, 'utf8');
            codeFiles.push({ rel, text, lines: text.split(/\r?\n/).length });
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  };
  walk(cleanWs, 0);

  let result: BrownfieldDnaScan;
  if (feFiles.length > 0) {
    const hasHtml = feFiles.some((f) => /\.(?:html|htm|vue|svelte|jsx|tsx)$/i.test(f.rel));
    const combined = feFiles.map((f) => f.text).join('\n');
    const cssVarPairs = [
      ...new Set(
        [...combined.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;}\r\n]{1,36})/g)].map(
          (m) => `${m[1]}:${m[2].trim()}`
        )
      ),
    ].slice(0, 12);
    const fonts = [
      ...new Set(
        [...combined.matchAll(/font-family\s*:\s*([^;}\r\n]{1,64})/gi)].map((m) =>
          m[1].trim().replace(/\s+/g, ' ')
        )
      ),
    ].slice(0, 3);
    const titleMatch = combined.match(/<title[^>]*>([^<]{1,60})<\/title>/i);
    const landmarks = [
      ...new Set(
        [
          ...combined.matchAll(
            /<(header|main|section|aside|nav|canvas|svg|footer)(?:\s+[^>]*(?:id|class)=["']([^"']{1,32})["'])?/gi
          ),
        ].map((m) => (m[2] ? `${m[1].toLowerCase()}.${m[2].trim().split(/\s+/)[0]}` : m[1].toLowerCase()))
      ),
    ].slice(0, 10);
    const summaryParts = [
      `FILES: ${feFiles.map((f) => `${f.rel}(${f.lines}L)`).join(', ')}`,
      titleMatch ? `TITLE: ${titleMatch[1].trim()}` : '',
      cssVarPairs.length ? `LOCKED_CSS_TOKENS: ${cssVarPairs.join(', ')}` : '',
      fonts.length ? `LOCKED_FONTS: ${fonts.join(' | ')}` : '',
      landmarks.length ? `DOM_LANDMARKS: ${landmarks.join(', ')}` : '',
    ].filter(Boolean);
    result = {
      mode: 'brownfield',
      hasHtml,
      summary: summaryParts.join(' | ').slice(0, 560),
    };
  } else if (codeFiles.length > 0) {
    const symbols: string[] = [];
    for (const f of codeFiles.slice(0, 5)) {
      const matches = f.text.match(
        /^(?:export\s+(?:async\s+)?(?:function|class|interface)|def\s+|async\s+def\s+|class\s+|func\s+|pub\s+fn\s+)[^\r\n({:]+/gm
      );
      if (matches) {
        for (const s of matches.slice(0, 4)) {
          symbols.push(`${f.rel}:${s.trim()}`);
        }
      }
    }
    const summaryParts = [
      `FILES: ${codeFiles.slice(0, 6).map((f) => `${f.rel}(${f.lines}L)`).join(', ')}`,
      symbols.length ? `KEY_SYMBOLS: ${symbols.slice(0, 8).join('; ')}` : '',
    ].filter(Boolean);
    result = {
      mode: 'brownfield',
      hasHtml: false,
      summary: summaryParts.join(' | ').slice(0, 460),
    };
  } else {
    result = { mode: 'greenfield', hasHtml: false, summary: '' };
  }

  brownfieldScanCache.set(cleanWs, { atMs: now, result });
  return result;
}

export interface ContextFragment {
  name: string;
  namespace: string;
  order: number;
  kind: 'prompt_context' | 'system_section';
  content: string;
}

export interface TurnBlackboardState {
  sys: {
    user_input: string;
    user_input_length: string;
    last_response: string;
    last_assistant_text: string;
    verify_signal: string;
    last_tool_name: string;
    last_tool_output: string;
    last_tool_length: string;
    raw_tool_length: string;
    tool_is_error: string;
    command_crashed: string;
    last_tool_ref: string;
    is_distillable_tool_log: string;
    step_index: string;
    turn_index: string;
    phase: AgentTurnPhase;
    files_touched: string;
    session_files_touched: string;
    tool_history_summary: string;
    workspace: string;
    workspace_mode: string;
    brownfield_dna: string;
    local_dig_streak: string;
    just_recovered_error: string;
    needs_memory_reanchor: string;
    is_exploration_thrashing: string;
    consecutive_error_steps: string;
    is_stagnating: string;
    verify_count: string;
    verify_circuit_tripped: string;
    needs_deliverable_checkpoint: string;
    elapsed_sec: string;
    budget_sec: string;
    remaining_sec: string;
    needs_budget_wrapup: string;
    turn_stop_gate_count: string;
    turn_stop_feedback: string;
    artifact_xray: string;
    is_frontend_task: string;
    loom_probe_script: string;
    verified_since_last_edit: string;
    passing_test_runs: string;
    high_risk_surface: string;
    has_stray_files: string;
    pivot_kind: string;
    gate_tier: string;
    turn_intent: TurnIntentKind;
    edit_churn_lines: string;
  };
  /** Session-scoped persistent memory shared across turns within the same session */
  session: Record<string, string>;
  global: Record<string, string>;
  namespaces: Record<string, Record<string, string>>;
  dynamicReplaceRules: Record<string, ReplaceRule[]>;
  fragments: ContextFragment[];
  /** Node IDs (`namespace:nodeId`) that have already run once in the current turn */
  executedOnceNodes: Set<string>;
}

export class TurnBlackboard {
  public state: TurnBlackboardState;
  private postToolMetricsLocked = false;
  private touchedFilesSet = new Set<string>();
  private toolTrail: string[] = [];
  private lastTargetFile = '';
  private sameTargetStreak = 0;
  private consecutiveExploreSteps = 0;
  private fileReadCounts = new Map<string, number>();
  private consecutiveErrorSteps = 0;
  private lastStepHadError = false;
  private lastReanchorStep = 0;
  private lastCheckpointStep = 0;
  private verifyCount = 0;
  private turnStartedAtMs = Date.now();
  private budgetWrapupWarned = false;
  private verifiedSinceLastEdit = false;
  private passingTestRuns = 0;
  private lastPassingTestAtMs = 0;
  private lastEditAtMs = 0;
  private verifiedWorkspaceSig = '';
  private editedFilesThisTurn = new Set<string>();
  private editChurnLines = 0;
  private anyNewFileCreated = false;
  private touchedLayoutGeometry = false;

  constructor(
    init?: Partial<TurnBlackboardState['sys']> & {
      turnStartedAtMs?: number;
      sessionStore?: Record<string, string>;
    }
  ) {
    const userInput = init?.user_input ?? '';
    const lastToolOutput = init?.last_tool_output ?? '';
    const lastAssistantText = init?.last_assistant_text ?? '';
    const workspace = init?.workspace ?? process.cwd();
    const bf = scanWorkspaceBrownfieldDna(workspace);
    const sharedSession = init?.sessionStore ?? {};
    const detectedPivot = init?.pivot_kind ?? detectAndApplySessionPivot(userInput, sharedSession);
    if (bf.mode === 'brownfield' && bf.summary && !sharedSession.brownfield_dna) {
      sharedSession.brownfield_dna = bf.summary;
    }
    this.consecutiveErrorSteps = Number(init?.consecutive_error_steps || '0') || 0;
    this.verifyCount = Number(init?.verify_count || '0') || 0;
    this.verifiedSinceLastEdit = init?.verified_since_last_edit === 'true';
    this.passingTestRuns = Number(init?.passing_test_runs || '0') || 0;
    this.turnStartedAtMs =
      typeof init?.turnStartedAtMs === 'number' ? init.turnStartedAtMs : Date.now();
    const defaultBudget = String(init?.budget_sec ?? process.env.LOOM_BUDGET_SEC ?? '0');
    this.state = {
      sys: {
        user_input: userInput,
        user_input_length: String(userInput.length),
        last_response: init?.last_response ?? '',
        last_assistant_text: lastAssistantText,
        verify_signal: init?.verify_signal ?? '',
        last_tool_name: init?.last_tool_name ?? '',
        last_tool_output: lastToolOutput,
        last_tool_length: String(lastToolOutput.length),
        raw_tool_length: init?.raw_tool_length ?? String(lastToolOutput.length),
        tool_is_error: init?.tool_is_error ?? 'false',
        command_crashed: init?.command_crashed ?? 'false',
        last_tool_ref: init?.last_tool_ref ?? '',
        is_distillable_tool_log: 'false',
        step_index: init?.step_index ?? '0',
        turn_index: init?.turn_index ?? '1',
        phase: (init?.phase as AgentTurnPhase) ?? 'init',
        files_touched: init?.files_touched ?? '',
        session_files_touched: init?.session_files_touched ?? '',
        tool_history_summary: init?.tool_history_summary ?? '',
        workspace,
        workspace_mode: init?.workspace_mode ?? bf.mode,
        brownfield_dna: init?.brownfield_dna ?? bf.summary,
        local_dig_streak: init?.local_dig_streak ?? '0',
        just_recovered_error: init?.just_recovered_error ?? 'false',
        needs_memory_reanchor: init?.needs_memory_reanchor ?? 'false',
        is_exploration_thrashing: init?.is_exploration_thrashing ?? 'false',
        consecutive_error_steps: init?.consecutive_error_steps ?? '0',
        is_stagnating: init?.is_stagnating ?? 'false',
        verify_count: init?.verify_count ?? '0',
        verify_circuit_tripped: init?.verify_circuit_tripped ?? 'false',
        needs_deliverable_checkpoint: init?.needs_deliverable_checkpoint ?? 'false',
        elapsed_sec: init?.elapsed_sec ?? '0',
        budget_sec: defaultBudget,
        remaining_sec: init?.remaining_sec ?? '9999',
        needs_budget_wrapup: init?.needs_budget_wrapup ?? 'false',
        turn_stop_gate_count: init?.turn_stop_gate_count ?? '0',
        turn_stop_feedback: init?.turn_stop_feedback ?? '',
        artifact_xray: init?.artifact_xray ?? '',
        is_frontend_task:
          init?.is_frontend_task ??
          (detectFrontendVisualTask(userInput, init?.files_touched ?? '') ? 'true' : 'false'),
        loom_probe_script: init?.loom_probe_script ?? RESOLVED_PROBE_SCRIPT,
        verified_since_last_edit: init?.verified_since_last_edit ?? 'false',
        passing_test_runs: init?.passing_test_runs ?? '0',
        high_risk_surface: init?.high_risk_surface ?? 'false',
        has_stray_files: init?.has_stray_files ?? 'false',
        pivot_kind: detectedPivot,
        gate_tier: init?.gate_tier ?? '',
        turn_intent:
          init?.turn_intent ?? classifyTurnIntent(userInput, init?.files_touched ?? ''),
        edit_churn_lines: init?.edit_churn_lines ?? '0',
      },
      session: sharedSession,
      global: {},
      namespaces: {},
      dynamicReplaceRules: {},
      fragments: [],
      executedOnceNodes: new Set<string>(),
    };
    this.syncDerivedMetrics();
  }

  public getTurnStartedAtMs(): number {
    return this.turnStartedAtMs;
  }

  /**
   * Record a file or tool action in the turn's live progress trail
   */
  public recordToolActivity(params: {
    stepIndex: number;
    toolName: string;
    filePath?: string;
    summary?: string;
  }): void {
    if (params.filePath && params.filePath.trim()) {
      const clean = params.filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      this.touchedFilesSet.add(clean);
      this.state.sys.files_touched = [...this.touchedFilesSet].join(', ');
    }
    const label = params.summary
      ? `Step ${params.stepIndex} [${params.toolName}]: ${params.summary}`
      : params.filePath
        ? `Step ${params.stepIndex} [${params.toolName}]: ${params.filePath}`
        : `Step ${params.stepIndex} [${params.toolName}]`;
    this.toolTrail.push(label);
    if (this.toolTrail.length > 24) {
      this.toolTrail.shift();
    }
    this.state.sys.tool_history_summary = this.toolTrail.join(' -> ');
  }

  /**
   * Lock or unlock entry `post-tool` metrics (`last_tool_length`, `raw_tool_length`,
   * `is_distillable_tool_log`, `verify_signal`, `command_crashed`, `phase`) so intermediate
   * `BatchReplace` / `AuxModel` mutations in `post-tool` do not corrupt downstream node conditions.
   */
  public lockPostToolMetrics(locked: boolean): void {
    if (locked && !this.postToolMetricsLocked) {
      this.syncDerivedMetrics();
      this.postToolMetricsLocked = true;
    } else if (!locked && this.postToolMetricsLocked) {
      this.postToolMetricsLocked = false;
      this.syncDerivedMetrics();
    }
  }

  /**
   * Update tool output and automatically synchronize `sys.last_tool_length`
   */
  public setToolOutput(output: string, toolName?: string, isError?: boolean): void {
    this.state.sys.last_tool_output = output;
    if (!this.postToolMetricsLocked) {
      this.state.sys.last_tool_length = String(output.length);
      this.state.sys.raw_tool_length = String(output.length);
    }
    if (toolName !== undefined) {
      this.state.sys.last_tool_name = toolName;
    }
    if (isError !== undefined) {
      this.state.sys.tool_is_error = isError ? 'true' : 'false';
    }
    this.syncDerivedMetrics();
  }

  /**
   * Advance the blackboard to a continuation step within the same conversation turn,
   * preserving turn-start memoized variables and fragments.
   */
  public advanceStep(
    stepIndex: number,
    tool?: {
      name?: string;
      command?: string;
      output?: string;
      assistantText?: string;
      isError?: boolean;
      filePath?: string;
    }
  ): void {
    this.postToolMetricsLocked = false;
    this.state.sys.step_index = String(stepIndex);
    if (tool?.assistantText !== undefined) {
      this.state.sys.last_assistant_text = tool.assistantText;
    }
    if (tool) {
      this.setToolOutput(
        tool.output ?? '',
        tool.name ?? this.state.sys.last_tool_name,
        tool.isError ?? false
      );
      this.recordToolActivity({
        stepIndex,
        toolName: tool.name ?? (this.state.sys.last_tool_name || 'tool'),
        filePath: tool.filePath,
      });
    }
    this.syncDerivedMetrics();

    if (tool) {
      const lowerName = (tool.name ?? this.state.sys.last_tool_name ?? '').toLowerCase();
      const cleanFile = tool.filePath
        ? tool.filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
        : '';

      if (cleanFile) {
        if (cleanFile === this.lastTargetFile) {
          this.sameTargetStreak += 1;
        } else {
          this.lastTargetFile = cleanFile;
          this.sameTargetStreak = 1;
        }
      } else if (['bash', 'shell', 'exec', 'terminal', 'run_command'].includes(lowerName)) {
        if (this.lastTargetFile === '__terminal_diag__') {
          this.sameTargetStreak += 1;
        } else {
          this.lastTargetFile = '__terminal_diag__';
          this.sameTargetStreak = 1;
        }
      }
      this.state.sys.local_dig_streak = String(this.sameTargetStreak);

      if (['read', 'glob', 'grep'].includes(lowerName)) {
        this.consecutiveExploreSteps += 1;
        if (cleanFile) {
          this.fileReadCounts.set(cleanFile, (this.fileReadCounts.get(cleanFile) || 0) + 1);
        }
      } else {
        this.consecutiveExploreSteps = 0;
        if (['edit', 'write', 'replace_file_content', 'write_to_file'].includes(lowerName) && cleanFile) {
          this.fileReadCounts.set(cleanFile, 0);
        }
      }
      const repeatRead = cleanFile ? (this.fileReadCounts.get(cleanFile) || 0) >= 3 : false;
      this.state.sys.is_exploration_thrashing =
        this.consecutiveExploreSteps >= 4 || repeatRead ? 'true' : 'false';

      const currentHasError = Boolean(tool.isError) || this.state.sys.command_crashed === 'true';
      const isEditTool = ['edit', 'write', 'replace_file_content', 'write_to_file'].includes(
        lowerName
      );
      if (isEditTool && !tool.isError) {
        this.verifiedSinceLastEdit = false;
        this.lastEditAtMs = Date.now();
      } else if (
        ['bash', 'shell', 'exec', 'terminal', 'run_command', 'tool', ''].includes(lowerName)
      ) {
        const cmdStr = tool.command ?? '';
        const mutatesSourceInBash =
          /\b(?:sed\s+-i|perl\s+-pi|patch\b|git\s+(?:checkout|restore|apply))\b/.test(cmdStr);
        if (mutatesSourceInBash) {
          this.verifiedSinceLastEdit = false;
          this.lastEditAtMs = Date.now();
        }
        if (
          isPassingTestExecution({
            toolName: lowerName,
            command: cmdStr,
            output: tool.output ?? '',
            isError: currentHasError,
            commandCrashed: this.state.sys.command_crashed === 'true',
          })
        ) {
          this.verifiedSinceLastEdit = true;
          this.passingTestRuns += 1;
          this.lastPassingTestAtMs = Date.now();
          this.verifiedWorkspaceSig = this.computeWorkspaceStateSignature(this.state.sys.workspace);
        } else if (currentHasError) {
          this.verifiedSinceLastEdit = false;
        }
      }
      this.state.sys.verified_since_last_edit = this.verifiedSinceLastEdit ? 'true' : 'false';
      this.state.sys.passing_test_runs = String(this.passingTestRuns);

      const justRecovered = this.lastStepHadError && !currentHasError;
      this.state.sys.just_recovered_error = justRecovered ? 'true' : 'false';
      if (currentHasError) {
        this.consecutiveErrorSteps += 1;
      } else {
        this.consecutiveErrorSteps = 0;
      }
      this.lastStepHadError = currentHasError;
      this.state.sys.consecutive_error_steps = String(this.consecutiveErrorSteps);
      this.state.sys.is_stagnating = this.consecutiveErrorSteps >= 4 ? 'true' : 'false';

      // Wall-Clock Remaining Budget Awareness (v3.0):
      // Stay 100% silent during normal execution, firing a single wrap-up warning ONLY when
      // elapsed wall-clock crosses 75% of LOOM_BUDGET_SEC (or 420s when budget_sec is unset).
      const elapsedSec = Math.max(0, Math.floor((Date.now() - this.turnStartedAtMs) / 1000));
      const budgetSec = Number(this.state.sys.budget_sec || '0') || 0;
      this.state.sys.elapsed_sec = String(elapsedSec);
      this.state.sys.remaining_sec = budgetSec > 0 ? String(Math.max(0, budgetSec - elapsedSec)) : '9999';
      const hitWallClockThreshold =
        !this.budgetWrapupWarned &&
        ((budgetSec > 0 && elapsedSec >= Math.floor(budgetSec * 0.75)) ||
          (budgetSec === 0 && elapsedSec >= 420));
      if (hitWallClockThreshold) {
        this.budgetWrapupWarned = true;
        this.state.sys.needs_budget_wrapup = 'true';
      } else {
        this.state.sys.needs_budget_wrapup = 'false';
      }

      // Circuit-breaker on <<LOOM_VERIFY>>: allow at most 2 full verification cycles per turn
      // so the agent cannot trap itself in runaway verifier re-entry loops.
      const combinedVerifySrc = [
        this.state.sys.last_assistant_text,
        this.state.sys.last_response,
      ].join('\n');
      const rawVerifyRequested =
        !currentHasError &&
        ['bash', 'shell', 'exec', 'terminal', 'run_command', 'tool', ''].includes(lowerName) &&
        combinedVerifySrc.includes('<<LOOM_VERIFY>>');
      if (rawVerifyRequested) {
        this.verifyCount += 1;
        this.state.sys.verify_count = String(this.verifyCount);
        if (this.verifyCount > 2) {
          this.state.sys.verify_circuit_tripped = 'true';
          this.syncDerivedMetrics();
        } else {
          this.state.sys.verify_circuit_tripped = 'false';
        }
      } else {
        this.state.sys.verify_circuit_tripped = 'false';
      }

      const isVerifying = this.state.sys.verify_signal === '<<LOOM_VERIFY>>';
      const isCheckpointStep =
        !isVerifying &&
        !currentHasError &&
        stepIndex >= 8 &&
        stepIndex - this.lastCheckpointStep >= 8;
      if (isCheckpointStep) {
        this.lastCheckpointStep = stepIndex;
        this.state.sys.needs_deliverable_checkpoint = 'true';
      } else {
        this.state.sys.needs_deliverable_checkpoint = 'false';
      }

      const isFileDigStreak =
        Boolean(cleanFile) && this.sameTargetStreak >= 3 && this.lastReanchorStep <= stepIndex - 3;
      const isHorizonReanchor = stepIndex >= 9 && this.lastReanchorStep <= stepIndex - 7;
      const shouldReanchor =
        !isVerifying &&
        !isCheckpointStep &&
        !currentHasError &&
        (isFileDigStreak || isHorizonReanchor);

      if (shouldReanchor) {
        this.state.sys.needs_memory_reanchor = 'true';
        this.lastReanchorStep = stepIndex;
      } else {
        this.state.sys.needs_memory_reanchor = 'false';
      }
    }
  }

  public computeWorkspaceStateSignature(workspace?: string): string {
    const cleanWs = (workspace ?? this.state.sys.workspace ?? '').trim();
    if (!cleanWs || !fs.existsSync(cleanWs)) return '';
    const skip = new Set([
      'node_modules',
      '.git',
      'lib',
      'dist',
      '__pycache__',
      '.pytest_cache',
      '.venv',
      'venv',
      '.loom',
    ]);
    const items: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || items.length >= 250) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (skip.has(ent.name) || ent.name.startsWith('._') || ent.name === '.DS_Store') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, depth + 1);
        } else if (ent.isFile()) {
          try {
            const st = fs.statSync(full);
            const rel = path.relative(cleanWs, full).split(path.sep).join('/');
            items.push(`${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
          } catch {
            // ignore unreadable file
          }
        }
      }
    };
    walk(cleanWs, 0);
    items.sort();
    return items.join('|');
  }

  public evaluateBackendGateTier(workspace?: string): {
    tier: 'tier0_evidence_pass' | 'tier1_peer_reasoner';
    reasons: string[];
    strayFiles: string[];
  } {
    const ws = (workspace ?? this.state.sys.workspace ?? '').trim();
    const combinedFiles = [this.state.sys.files_touched, this.state.sys.session_files_touched]
      .filter(Boolean)
      .join(', ');
    const highRisk = detectHighRiskSurface(this.state.sys.user_input, combinedFiles);
    const strayFiles = detectWorkspaceStrayFiles(ws, this.state.sys.user_input);
    const currentSig = this.computeWorkspaceStateSignature(ws);
    const mutatedAfterTest =
      Boolean(this.verifiedWorkspaceSig) && currentSig !== this.verifiedWorkspaceSig;
    if (mutatedAfterTest) {
      this.verifiedSinceLastEdit = false;
    }

    const reasons: string[] = [];
    if (!this.verifiedSinceLastEdit || this.passingTestRuns <= 0) {
      reasons.push(
        mutatedAfterTest ? 'unverified_disk_mutation_after_test' : 'no_passing_test_since_last_edit'
      );
    }
    if (highRisk) {
      reasons.push('high_risk_security_or_contract_surface');
    }
    if (strayFiles.length > 0) {
      reasons.push(`stray_files:${strayFiles.join(',')}`);
    }

    const tier: 'tier0_evidence_pass' | 'tier1_peer_reasoner' =
      reasons.length === 0 ? 'tier0_evidence_pass' : 'tier1_peer_reasoner';

    this.state.sys.verified_since_last_edit = this.verifiedSinceLastEdit ? 'true' : 'false';
    this.state.sys.passing_test_runs = String(this.passingTestRuns);
    this.state.sys.high_risk_surface = highRisk ? 'true' : 'false';
    this.state.sys.has_stray_files = strayFiles.length > 0 ? 'true' : 'false';
    this.state.sys.gate_tier = tier;

    return { tier, reasons, strayFiles };
  }

  public recordFileEdit(params: {
    filePath: string;
    linesChanged: number;
    isNewFile?: boolean;
    touchesLayoutGeometry?: boolean;
  }): void {
    const clean = (params.filePath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (clean) {
      this.editedFilesThisTurn.add(clean);
    }
    const delta = Math.max(1, Math.floor(params.linesChanged || 1));
    this.editChurnLines += delta;
    if (params.isNewFile) {
      this.anyNewFileCreated = true;
    }
    if (params.touchesLayoutGeometry) {
      this.touchedLayoutGeometry = true;
    }
    this.state.sys.edit_churn_lines = String(this.editChurnLines);
    this.state.sys.turn_intent =
      this.editedFilesThisTurn.size === 1 && !this.anyNewFileCreated && this.editChurnLines <= 6
        ? 'micro_edit'
        : 'build_or_fix';
  }

  public evaluateMicroEditEligibility(
    workspace?: string,
    options?: { hadSyntaxError?: boolean }
  ): { eligible: boolean; reasons: string[] } {
    const ws = (workspace ?? this.state.sys.workspace ?? '').trim();
    const reasons: string[] = [];
    if (options?.hadSyntaxError) {
      reasons.push('syntax_error_detected');
    }
    if (this.passingTestRuns > 0 && !this.verifiedSinceLastEdit) {
      reasons.push('unverified_edit_after_test');
    }
    if (this.editedFilesThisTurn.size !== 1) {
      reasons.push(`edited_files_count:${this.editedFilesThisTurn.size}`);
    }
    if (this.anyNewFileCreated) {
      reasons.push('new_file_created');
    }
    if (this.editChurnLines <= 0 || this.editChurnLines > 6) {
      reasons.push(`edit_churn_lines:${this.editChurnLines}`);
    }
    const combinedFiles = [
      ...this.editedFilesThisTurn,
      this.state.sys.files_touched,
      this.state.sys.session_files_touched,
    ]
      .filter(Boolean)
      .join(', ');
    if (detectHighRiskSurface(this.state.sys.user_input, combinedFiles)) {
      reasons.push('high_risk_surface');
    }
    if (this.state.sys.is_frontend_task === 'true' && this.touchedLayoutGeometry) {
      reasons.push('touches_layout_geometry');
    }
    const strayFiles = detectWorkspaceStrayFiles(ws, this.state.sys.user_input);
    if (strayFiles.length > 0) {
      reasons.push(`stray_files:${strayFiles.join(',')}`);
    }
    const eligible = reasons.length === 0;
    if (eligible) {
      this.state.sys.gate_tier = 'tier0_micro_edit_pass';
    }
    return { eligible, reasons };
  }

  public initPresetVariables(
    namespace: string,
    vars?: Record<string, string | number | boolean>,
    sessionVars?: Record<string, string | number | boolean>
  ): void {
    if (!this.state.namespaces[namespace]) {
      this.state.namespaces[namespace] = {};
    }
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        this.state.namespaces[namespace][k] = String(v);
      }
    }
    if (sessionVars) {
      for (const [k, v] of Object.entries(sessionVars)) {
        if (this.state.session[k] === undefined) {
          this.state.session[k] = String(v);
        }
      }
    }
  }

  public syncDerivedMetrics(): void {
    const out = this.state.sys.last_tool_output ?? '';
    const toolName = (this.state.sys.last_tool_name ?? '').toLowerCase();
    const userInput = this.state.sys.user_input ?? '';
    this.state.sys.user_input_length = String(userInput.length);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - this.turnStartedAtMs) / 1000));
    const budgetSec = Number(this.state.sys.budget_sec || '0') || 0;
    this.state.sys.elapsed_sec = String(elapsedSec);
    this.state.sys.remaining_sec = budgetSec > 0 ? String(Math.max(0, budgetSec - elapsedSec)) : '9999';
    this.state.sys.loom_probe_script = this.state.sys.loom_probe_script || RESOLVED_PROBE_SCRIPT;

    const bf = scanWorkspaceBrownfieldDna(this.state.sys.workspace ?? '');
    this.state.sys.workspace_mode = bf.mode;
    if (bf.summary) {
      this.state.sys.brownfield_dna = bf.summary;
      if (!this.state.session.brownfield_dna) {
        this.state.session.brownfield_dna = bf.summary;
      }
    }

    const combinedTouched = [this.state.sys.files_touched, this.state.sys.session_files_touched]
      .filter(Boolean)
      .join(', ');
    const explicitBackend = isExplicitBackendOnlyInput(userInput);
    const stickyFrontendSession =
      !explicitBackend &&
      (this.state.session.active_domain === 'FRONTEND_UI' ||
        this.state.session.domain === 'FRONTEND_UI' ||
        (bf.hasHtml && userInput.trim().length > 0));
    const isFrontend =
      detectFrontendVisualTask(userInput, combinedTouched) || stickyFrontendSession;
    this.state.sys.is_frontend_task = isFrontend ? 'true' : 'false';
    if (isFrontend && !this.state.session.active_domain) {
      this.state.session.active_domain = 'FRONTEND_UI';
    }
    this.state.sys.high_risk_surface = detectHighRiskSurface(userInput, combinedTouched)
      ? 'true'
      : 'false';
    this.state.sys.verified_since_last_edit = this.verifiedSinceLastEdit ? 'true' : 'false';
    this.state.sys.passing_test_runs = String(this.passingTestRuns);

    if (this.postToolMetricsLocked) {
      return;
    }

    this.state.sys.last_tool_length = String(out.length);
    this.state.sys.raw_tool_length = String(out.length);

    const trimmedOut = out.trimStart();
    const isWriteConfirmationEnvelope =
      /^<path>[^\n]*<\/path>\s*<type>file<\/type>\s*<content>\s*(?:Created|Updated) file\s*<\/content>/i.test(
        trimmedOut
      );
    const isFileReadOutput = trimmedOut.startsWith('<path>') && !isWriteConfirmationEnvelope;
    if (isFileReadOutput) {
      const m = trimmedOut.match(/^<path>([^<\r\n]+)(?:<\/path>)?/i);
      if (m && m[1]) {
        const clean = m[1].trim().replace(/\\/g, '/').replace(/^\.\//, '');
        this.touchedFilesSet.add(clean);
        this.state.sys.files_touched = [...this.touchedFilesSet].join(', ');
      }
    }

    const isTerminalTool =
      !isFileReadOutput &&
      !isWriteConfirmationEnvelope &&
      [
        'bash',
        'shell',
        'exec',
        'terminal',
        'run_command',
        'tool',
        '',
      ].includes(toolName);
    const hasFrameworkStackNoise =
      /(?:\[已折叠|node_modules|=== DIAGNOSTIC|Test Suites:)/i.test(out);
    const hasStackNoiseMarkers =
      hasFrameworkStackNoise ||
      /(?:Traceback \(most recent|==+\s*(?:FAILURES|ERRORS|short test summary)|Ran \d+ tests in|File "[^"]+", line \d+|at\s+Object\.|at\s+async|\.(?:c|cc|cpp|h|hpp|rs|go):\d+:\d+:\s*(?:fatal\s+)?error:|CMake Error|undefined reference to)/i.test(
        out
      );
    const isGitDiffOutput = /^diff --git /m.test(out);
    const hasFailureMarkers =
      !isGitDiffOutput &&
      /(?:FAIL[:\s]|FAILED\s|=== FAILURES ===|AssertionError|Error:|fatal error:|error:\s|undefined reference to|Segmentation fault|Exception:|Traceback \(most recent|error TS\d+)/i.test(
        out
      );
    this.state.sys.is_distillable_tool_log =
      isTerminalTool &&
      hasFailureMarkers &&
      ((hasFrameworkStackNoise && out.length > 200) || (hasStackNoiseMarkers && out.length > 900))
        ? 'true'
        : 'false';

    const combinedSignalSource = [
      this.state.sys.last_assistant_text,
      this.state.sys.last_response,
    ].join('\n');
    const commandCrashedForVerify =
      this.state.sys.tool_is_error === 'true' ||
      (isTerminalTool &&
        /Traceback \(most recent|\[exit code:\s*[1-9]|SyntaxError:|IndentationError:|ImportError:|ModuleNotFoundError:|FAIL\s+tests\/run_ci\.py/i.test(
          out
        ));
    const commandCrashed = commandCrashedForVerify || (isTerminalTool && hasFailureMarkers);
    this.state.sys.command_crashed = commandCrashed ? 'true' : 'false';
    const circuitTripped =
      this.verifyCount > 2 || this.state.sys.verify_circuit_tripped === 'true';
    this.state.sys.verify_signal =
      isTerminalTool &&
      !commandCrashedForVerify &&
      !circuitTripped &&
      combinedSignalSource.includes('<<LOOM_VERIFY>>')
        ? '<<LOOM_VERIFY>>'
        : '';

    const stepNum = Number(this.state.sys.step_index || '0');
    if (stepNum <= 0 && !toolName && !out) {
      this.state.sys.phase = 'init';
    } else if (this.state.sys.verify_signal === '<<LOOM_VERIFY>>') {
      this.state.sys.phase = 'verifying';
    } else if (['read', 'glob', 'grep'].includes(toolName) || isFileReadOutput) {
      this.state.sys.phase = 'exploring';
    } else if (['edit', 'write', 'replace_file_content', 'write_to_file'].includes(toolName)) {
      this.state.sys.phase = 'editing';
    } else if (commandCrashed) {
      this.state.sys.phase = 'diagnosing';
    } else if (isTerminalTool && out.length > 0) {
      this.state.sys.phase = 'converged';
    }
  }

  public getVar(rawKey: string, currentNamespace?: string): string {
    this.syncDerivedMetrics();
    const key = rawKey.trim();
    if (key === 'sys.user_prompt') {
      return this.state.sys.user_input ?? '';
    }
    if (key.startsWith('sys.')) {
      const sub = key.slice(4) as keyof TurnBlackboardState['sys'];
      return this.state.sys[sub] ?? '';
    }
    if (key.startsWith('session.')) {
      const sub = key.slice(8);
      return this.state.session[sub] ?? '';
    }
    if (key.startsWith('bb.')) {
      const sub = key.slice(3);
      if (currentNamespace && this.state.namespaces[currentNamespace]?.[sub] !== undefined) {
        return this.state.namespaces[currentNamespace][sub];
      }
      for (const nsMap of Object.values(this.state.namespaces)) {
        if (nsMap && nsMap[sub] !== undefined) {
          return nsMap[sub];
        }
      }
      if (this.state.session[sub] !== undefined) {
        return this.state.session[sub];
      }
      return this.state.global[sub] ?? '';
    }
    if (key.startsWith('global.')) {
      const sub = key.slice(7);
      return this.state.global[sub] ?? '';
    }
    const dotIdx = key.indexOf('.');
    if (dotIdx !== -1) {
      const ns = key.slice(0, dotIdx);
      const sub = key.slice(dotIdx + 1);
      return this.state.namespaces[ns]?.[sub] ?? '';
    }
    if (currentNamespace && this.state.namespaces[currentNamespace]?.[key] !== undefined) {
      return this.state.namespaces[currentNamespace][key];
    }
    if (this.state.session[key] !== undefined) {
      return this.state.session[key];
    }
    if (this.state.global[key] !== undefined) {
      return this.state.global[key];
    }
    return '';
  }

  public setVar(rawKey: string, value: string, currentNamespace?: string): void {
    const key = rawKey.trim();
    if (key === 'sys.user_prompt') {
      this.state.sys.user_input = value;
      this.syncDerivedMetrics();
      return;
    }
    if (key.startsWith('sys.')) {
      const sub = key.slice(4) as keyof TurnBlackboardState['sys'];
      if (sub in this.state.sys) {
        this.state.sys[sub] = value;
        this.syncDerivedMetrics();
      }
      return;
    }
    if (key.startsWith('session.')) {
      const sub = key.slice(8);
      this.state.session[sub] = value;
      if (currentNamespace) {
        if (!this.state.namespaces[currentNamespace]) this.state.namespaces[currentNamespace] = {};
        this.state.namespaces[currentNamespace][sub] = value;
      }
      this.state.global[sub] = value;
      this.syncDerivedMetrics();
      return;
    }
    if (key.startsWith('bb.')) {
      const sub = key.slice(3);
      const targetNs = currentNamespace || 'default';
      if (!this.state.namespaces[targetNs]) this.state.namespaces[targetNs] = {};
      this.state.namespaces[targetNs][sub] = value;
      this.state.global[sub] = value;
      return;
    }
    if (key.startsWith('global.')) {
      this.state.global[key.slice(7)] = value;
      return;
    }
    const dotIdx = key.indexOf('.');
    if (dotIdx !== -1) {
      const ns = key.slice(0, dotIdx);
      const sub = key.slice(dotIdx + 1);
      if (!this.state.namespaces[ns]) this.state.namespaces[ns] = {};
      this.state.namespaces[ns][sub] = value;
      return;
    }
    const targetNs = currentNamespace || 'default';
    if (!this.state.namespaces[targetNs]) this.state.namespaces[targetNs] = {};
    this.state.namespaces[targetNs][key] = value;
  }

  public setDynamicRules(key: string, rules: ReplaceRule[], currentNamespace?: string): void {
    const fullKey = key.includes('.') || !currentNamespace ? key : `${currentNamespace}.${key}`;
    this.state.dynamicReplaceRules[fullKey] = rules;
  }

  public getDynamicRules(key: string, currentNamespace?: string): ReplaceRule[] {
    if (this.state.dynamicReplaceRules[key]) {
      return this.state.dynamicReplaceRules[key];
    }
    if (currentNamespace && this.state.dynamicReplaceRules[`${currentNamespace}.${key}`]) {
      return this.state.dynamicReplaceRules[`${currentNamespace}.${key}`];
    }
    return [];
  }

  public upsertFragment(fragment: ContextFragment): void {
    const idx = this.state.fragments.findIndex(
      (f) => f.kind === fragment.kind && f.name === fragment.name
    );
    if (idx >= 0) {
      this.state.fragments[idx] = fragment;
    } else {
      this.state.fragments.push(fragment);
    }
    this.state.fragments.sort((a, b) => a.order - b.order);
  }

  /**
   * Returns ONLY `system_section` fragments (static system prompt rules).
   * Separating this from `prompt_context` ensures `ctx.systemPrompt.section` never changes per turn,
   * preserving 100% of the top-level System Prompt KV Cache!
   */
  public getStaticSystemSections(): string {
    return this.state.fragments
      .filter((f) => f.kind === 'system_section')
      .map((f) => f.content)
      .join('\n\n');
  }

  /**
   * Returns ONLY `prompt_context` fragments (turn-locked context injected via `<system-reminder>`).
   */
  public getPromptContextSnapshot(): string {
    return this.state.fragments
      .filter((f) => f.kind === 'prompt_context')
      .map((f) => f.content)
      .join('\n\n');
  }

  public getAssembledSystemPrompt(): string {
    return this.state.fragments.map((f) => f.content).join('\n\n');
  }

  /**
   * Interpolate `{{var}}` tokens inside a template string
   */
  public interpolate(template: string, currentNamespace?: string): string {
    if (!template) return '';
    return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, varName: string) => {
      return this.getVar(varName, currentNamespace);
    });
  }

  /**
   * Evaluate condition expression supporting:
   * - Compound `&&` and `||`
   * - Numeric comparisons: `>`, `>=`, `<`, `<=` (e.g. `{{sys.last_tool_length}} > 600`)
   * - Equality: `==`, `!=` (quoted or unquoted right side, e.g. `{{sys.step_index}} == 0`)
   * - Substring: `contains`, `not_contains`
   */
  public evaluateCondition(condition: string | undefined, currentNamespace?: string): boolean {
    if (!condition || !condition.trim()) return true;
    this.syncDerivedMetrics();
    const expr = condition.trim();

    // Handle parenthesized sub-expressions like `a && (b || c)`
    if (expr.includes('(') && expr.includes(')')) {
      const simplified = expr.replace(/\(([^()]+)\)/g, (_m, inner: string) =>
        this.evaluateCondition(inner, currentNamespace) ? 'true' : 'false'
      );
      if (simplified !== expr) {
        return this.evaluateCondition(simplified, currentNamespace);
      }
    }

    if (expr.includes('||')) {
      return expr.split('||').some((part) => this.evaluateCondition(part, currentNamespace));
    }
    if (expr.includes('&&')) {
      return expr.split('&&').every((part) => this.evaluateCondition(part, currentNamespace));
    }

    const stripQuotes = (s: string): string => {
      const t = s.trim();
      if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
        return t.slice(1, -1);
      }
      return t;
    };

    const notContainsMatch = expr.match(/^(.*?)\s+not_contains\s+([\s\S]+)$/i);
    if (notContainsMatch) {
      const left = this.interpolate(notContainsMatch[1].trim(), currentNamespace);
      const right = stripQuotes(this.interpolate(notContainsMatch[2].trim(), currentNamespace));
      return !left.includes(right);
    }

    const containsMatch = expr.match(/^(.*?)\s+contains\s+([\s\S]+)$/i);
    if (containsMatch) {
      const left = this.interpolate(containsMatch[1].trim(), currentNamespace);
      const right = stripQuotes(this.interpolate(containsMatch[2].trim(), currentNamespace));
      return left.includes(right);
    }

    const numMatch = expr.match(/^(.*?)\s*(>=|<=|>|<)\s*([\s\S]+)$/);
    if (numMatch) {
      const leftRaw = stripQuotes(this.interpolate(numMatch[1].trim(), currentNamespace));
      const op = numMatch[2];
      const rightRaw = stripQuotes(this.interpolate(numMatch[3].trim(), currentNamespace));
      const leftNum = Number(leftRaw || '0');
      const rightNum = Number(rightRaw || '0');
      if (Number.isFinite(leftNum) && Number.isFinite(rightNum)) {
        if (op === '>') return leftNum > rightNum;
        if (op === '>=') return leftNum >= rightNum;
        if (op === '<') return leftNum < rightNum;
        if (op === '<=') return leftNum <= rightNum;
      }
      return false;
    }

    const eqMatch = expr.match(/^(.*?)\s*(==|!=)\s*([\s\S]+)$/);
    if (eqMatch) {
      const left = stripQuotes(this.interpolate(eqMatch[1].trim(), currentNamespace));
      const op = eqMatch[2];
      const right = stripQuotes(this.interpolate(eqMatch[3].trim(), currentNamespace));
      return op === '==' ? left === right : left !== right;
    }

    const interpolated = this.interpolate(expr, currentNamespace).trim();
    return Boolean(interpolated && interpolated !== 'false' && interpolated !== '0');
  }

  /**
   * Evaluate optional `stepFilter` expression or structured filter object
   * (e.g. "step == 0", "phase == diagnosing | editing", or { phases: ["init", "exploring"], maxStep: 1 })
   */
  public evaluateStepFilter(
    stepFilter: string | { phases?: AgentTurnPhase[]; maxStep?: number; minStep?: number } | undefined,
    currentNamespace?: string
  ): boolean {
    if (!stepFilter) return true;
    this.syncDerivedMetrics();
    if (typeof stepFilter === 'object') {
      if (Array.isArray(stepFilter.phases) && stepFilter.phases.length > 0) {
        if (!stepFilter.phases.includes(this.state.sys.phase)) return false;
      }
      const stepNum = Number(this.state.sys.step_index || '0');
      if (typeof stepFilter.maxStep === 'number' && stepNum > stepFilter.maxStep) {
        return false;
      }
      if (typeof stepFilter.minStep === 'number' && stepNum < stepFilter.minStep) {
        return false;
      }
      return true;
    }
    const raw = stepFilter.trim();
    if (!raw) return true;
    if (raw.includes('||')) {
      return raw.split('||').some((part) => this.evaluateStepFilter(part, currentNamespace));
    }
    if (raw.includes('&&')) {
      return raw.split('&&').every((part) => this.evaluateStepFilter(part, currentNamespace));
    }
    // Support `phase == a | b` or `phase in [a, b]` shorthand
    const phaseInMatch = raw.match(/^(?:\{\{\s*sys\.phase\s*\}\}|sys\.phase|phase)\s*(?:==|in)\s*([a-zA-Z0-9_|\s,[\]'"]+)$/i);
    if (phaseInMatch && (phaseInMatch[1].includes('|') || phaseInMatch[1].includes(',') || phaseInMatch[1].includes('['))) {
      const allowed = phaseInMatch[1]
        .replace(/[\[\]'"]/g, '')
        .split(/[|,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      return allowed.includes(this.state.sys.phase);
    }
    // Expand bare `step` -> `{{sys.step_index}}` and bare `phase` -> `{{sys.phase}}`
    const normalized = raw
      .replace(/\bstep\b/g, '{{sys.step_index}}')
      .replace(/\bphase\b/g, '{{sys.phase}}');
    return this.evaluateCondition(normalized, currentNamespace);
  }

  /**
   * Export flat dictionary of all variables for the Studio Inspector UI
   */
  public getFlatVariables(): Record<string, string> {
    this.syncDerivedMetrics();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.state.sys)) {
      out[`sys.${k}`] = v;
    }
    for (const [k, v] of Object.entries(this.state.session)) {
      out[`session.${k}`] = v;
    }
    for (const [k, v] of Object.entries(this.state.global)) {
      out[`global.${k}`] = v;
    }
    for (const [ns, map] of Object.entries(this.state.namespaces)) {
      for (const [k, v] of Object.entries(map)) {
        out[`${ns}.${k}`] = v;
      }
    }
    return out;
  }

  /**
   * Apply manual edits from the Studio Breakpoint Inspector
   */
  public applyVariableEdits(edits: Record<string, string>): void {
    for (const [k, v] of Object.entries(edits)) {
      this.setVar(k, v);
    }
  }
}
