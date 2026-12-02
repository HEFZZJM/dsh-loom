/**
 * DSH Loom (提花织机) - Reversible Compression Vault & Context X-Ray Telemetry
 *
 * 1. `LoomCompressionVault`: Stores lossless original tool outputs / logs under compact
 *    handles (`loom:ref#xxxx`) before `post-tool` distillation, and powers the model-facing
 *    `loom_expand(ref, grep?, startLine?, endLine?)` tool so aggressive compression never loses data.
 * 2. `computeContextTelemetry`: Computes segment-by-segment token counts, KV-Cache hit boundaries,
 *    and token savings before vs. after Loom weaving.
 */

import { createHash } from 'node:crypto';

export interface VaultEntry {
  ref: string;
  shortId: string;
  toolName: string;
  createdAt: string;
  rawText: string;
  distilledText: string;
  rawChars: number;
  distilledChars: number;
  rawLines: number;
  rawTokens: number;
  distilledTokens: number;
  savedTokens: number;
  savedPercent: number;
  expandCount: number;
}

export interface VaultExpandQuery {
  ref: string;
  grep?: string;
  startLine?: number;
  endLine?: number;
}

export interface VaultExpandResult {
  found: boolean;
  ref: string;
  toolName: string;
  totalLines: number;
  returnedLines: number;
  text: string;
}

export interface ContextSegmentTelemetry {
  id: string;
  label: string;
  source: string;
  kind: 'system_section' | 'prompt_context' | 'user_input' | 'tool_output' | 'saved_noise';
  tokens: number;
  chars: number;
  cacheStatus: 'cache_hit' | 'turn_locked' | 'dynamic_tail' | 'eliminated';
  vaultRef?: string;
}

export interface ContextTelemetry {
  segments: ContextSegmentTelemetry[];
  rawTotalTokens: number;
  finalTotalTokens: number;
  savedTokens: number;
  savedPercent: number;
  cachedPrefixTokens: number;
  cacheHitPercent: number;
  vaultRef?: string;
  systemSectionModifiedWarning: boolean;
}

/**
 * Estimate token count for mixed Chinese + English/code text (matches DeepSeek V3/R1 tokenizer closely:
 * ~0.65 tokens per CJK char, ~0.27 tokens per ASCII char).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.round(cjk * 0.65 + other * 0.27));
}

export class LoomCompressionVault {
  private entries = new Map<string, VaultEntry>();
  private maxEntries: number;

  constructor(maxEntries = 100) {
    this.maxEntries = maxEntries;
  }

  /**
   * Archive a raw tool output and its distilled replacement, returning a deterministic `loom:ref#xxxx` handle.
   */
  public store(params: {
    toolName: string;
    rawText: string;
    distilledText: string;
  }): VaultEntry {
    const shortId = createHash('sha256')
      .update(params.rawText)
      .digest('hex')
      .slice(0, 6);
    const ref = `loom:ref#${shortId}`;

    const rawLines = params.rawText.split('\n').length;
    const rawTokens = estimateTokens(params.rawText);
    const distilledTokens = estimateTokens(params.distilledText);
    const savedTokens = Math.max(0, rawTokens - distilledTokens);
    const savedPercent =
      rawTokens > 0 ? Math.max(0, Math.round((savedTokens / rawTokens) * 100)) : 0;

    const existing = this.entries.get(ref);
    const entry: VaultEntry = {
      ref,
      shortId,
      toolName: params.toolName || 'tool',
      createdAt: new Date().toISOString(),
      rawText: params.rawText,
      distilledText: params.distilledText,
      rawChars: params.rawText.length,
      distilledChars: params.distilledText.length,
      rawLines,
      rawTokens,
      distilledTokens,
      savedTokens,
      savedPercent,
      expandCount: existing ? existing.expandCount : 0,
    };

    this.entries.set(ref, entry);
    if (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey) this.entries.delete(oldestKey);
    }
    return entry;
  }

  public get(rawRef: string): VaultEntry | undefined {
    const clean = rawRef.trim();
    if (this.entries.has(clean)) return this.entries.get(clean);
    const normalized = clean.startsWith('loom:ref#')
      ? clean
      : clean.startsWith('#')
        ? `loom:ref${clean}`
        : `loom:ref#${clean.replace(/^ref_/, '')}`;
    return this.entries.get(normalized);
  }

  public listAll(): VaultEntry[] {
    return [...this.entries.values()].reverse();
  }

  /**
   * Expand or search a stored raw output by handle, optional grep pattern, and optional line range.
   */
  public expand(query: VaultExpandQuery): VaultExpandResult {
    const entry = this.get(query.ref);
    if (!entry) {
      return {
        found: false,
        ref: query.ref,
        toolName: 'unknown',
        totalLines: 0,
        returnedLines: 0,
        text: `[Loom Vault] 未找到句柄 "${query.ref}" 对应的原始输出（当前可用句柄: ${
          [...this.entries.keys()].join(', ') || '无'
        }）`,
      };
    }

    entry.expandCount += 1;
    const lines = entry.rawText.split('\n');
    const totalLines = lines.length;

    // 1. If `grep` is provided, return matching lines with +-2 lines of context
    if (query.grep && query.grep.trim()) {
      const pattern = query.grep.trim();
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, 'i');
      } catch {
        regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }

      const matchedIndices = new Set<number>();
      for (let i = 0; i < lines.length; i++) {
        if (regex.test(lines[i])) {
          for (let ctx = Math.max(0, i - 2); ctx <= Math.min(lines.length - 1, i + 2); ctx++) {
            matchedIndices.add(ctx);
          }
        }
      }

      const sorted = [...matchedIndices].sort((a, b) => a - b);
      if (sorted.length === 0) {
        return {
          found: true,
          ref: entry.ref,
          toolName: entry.toolName,
          totalLines,
          returnedLines: 0,
          text: `[${entry.ref} · 共 ${totalLines} 行] 未找到匹配 "${pattern}" 的行。`,
        };
      }

      const outLines: string[] = [];
      let prev = -2;
      for (const idx of sorted) {
        if (prev !== -2 && idx > prev + 1) {
          outLines.push('  ...');
        }
        outLines.push(`${String(idx + 1).padStart(4, ' ')} | ${lines[idx]}`);
        prev = idx;
      }

      return {
        found: true,
        ref: entry.ref,
        toolName: entry.toolName,
        totalLines,
        returnedLines: sorted.length,
        text: `[${entry.ref} · grep="${pattern}" 命中 ${sorted.length}/${totalLines} 行]\n${outLines.join('\n')}`,
      };
    }

    // 2. Line range slice (`startLine` .. `endLine`, 1-based inclusive)
    const start = Math.max(1, query.startLine ?? 1);
    const end = Math.min(totalLines, query.endLine ?? Math.min(totalLines, start + 79));
    const slice = lines.slice(start - 1, end).map((line, idx) => `${String(start + idx).padStart(4, ' ')} | ${line}`);

    return {
      found: true,
      ref: entry.ref,
      toolName: entry.toolName,
      totalLines,
      returnedLines: slice.length,
      text: `[${entry.ref} · 展开第 ${start}-${end} 行 / 共 ${totalLines} 行]\n${slice.join('\n')}`,
    };
  }

  /**
   * Sliding-Window Observation Folding (SWE-agent ACI style):
   * Keeps the most recent `keepRecentTools` tool messages intact, and automatically folds
   * older tool messages exceeding `minCharsToFold` into compact Vault references (`loom:ref#xxxx`).
   * - Protects active unmodified `<path>` file reads (< 6000 chars), while folding stale `<path>` reads
   *   once the same file has been subsequently edited/written.
   * - Exempts already-distilled summaries and unresolved `<subagent_verification_report>` from double-folding.
   */
  public foldSlidingWindowMessages(
    messages: any[],
    options?: {
      keepRecentTools?: number;
      minCharsToFold?: number;
      staleFilePaths?: Set<string> | string[];
    }
  ): {
    messages: any[];
    foldedCount: number;
    foldedCharsSaved: number;
    foldedTokensSaved: number;
    foldedRefs: string[];
  } {
    const keepRecentTools = options?.keepRecentTools ?? 1;
    const minCharsToFold = options?.minCharsToFold ?? 180;
    const normalizePathKey = (p: string): string =>
      p.trim().replace(/\\/g, '/').replace(/^\.\//, '');

    const explicitStaleSet = new Set<string>();
    if (options?.staleFilePaths) {
      for (const p of options.staleFilePaths) {
        if (typeof p === 'string' && p.trim()) {
          explicitStaleSet.add(normalizePathKey(p));
        }
      }
    }

    const toolIndices: number[] = [];
    let lastAssistantIdx = -1;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m?.role === 'assistant') {
        lastAssistantIdx = i;
      }
      if (
        m?.role === 'tool' ||
        m?.source?.kind === 'tool' ||
        (Array.isArray(m?.content) && m.content.some((b: any) => b?.type === 'tool-result'))
      ) {
        toolIndices.push(i);
      }
    }

    // Helper to extract file path from `<path>...</path>` read output (excluding `write` confirmation envelopes)
    const extractReadPath = (txt: string): string | null => {
      const trimmed = txt.trimStart();
      if (!trimmed.startsWith('<path>')) return null;
      if (
        /^<path>[^\n]*<\/path>\s*<type>file<\/type>\s*<content>\s*(?:Created|Updated) file\s*<\/content>/i.test(
          trimmed
        )
      ) {
        return null;
      }
      const m = trimmed.match(/^<path>([^<\r\n]+)(?:<\/path>)?/i);
      return m && m[1] ? normalizePathKey(m[1]) : null;
    };

    const extractWriteEnvelopePath = (txt: string): string | null => {
      const trimmed = txt.trimStart();
      const m = trimmed.match(
        /^<path>([^<\r\n]+)<\/path>\s*<type>file<\/type>\s*<content>\s*(?:Created|Updated) file\s*<\/content>/i
      );
      return m && m[1] ? normalizePathKey(m[1]) : null;
    };

    // Helper to check if a file path matches a target path (exact or suffix match)
    const pathMatches = (a: string, b: string): boolean => {
      if (!a || !b) return false;
      if (a === b) return true;
      return a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
    };

    // Detect files modified at each message index in `messages` (via edit/write tool calls or results)
    const editsAtIndex: Array<{ idx: number; file: string }> = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (Array.isArray(m?.tool_calls)) {
        for (const tc of m.tool_calls) {
          const fnName = String(tc?.function?.name || tc?.name || '');
          if (/^(?:edit|write|replace_file_content|write_to_file)$/i.test(fnName)) {
            let args: any = tc?.function?.arguments ?? tc?.arguments ?? {};
            if (typeof args === 'string') {
              try {
                args = JSON.parse(args);
              } catch {
                args = {};
              }
            }
            const fp = args?.file_path || args?.path || args?.filePath || args?.targetFile;
            if (typeof fp === 'string' && fp.trim()) {
              editsAtIndex.push({ idx: i, file: normalizePathKey(fp) });
            }
          }
        }
      }
      if (Array.isArray(m?.content)) {
        for (const b of m.content) {
          if (b?.type === 'tool-call' && /^(?:edit|write|replace_file_content|write_to_file)$/i.test(String(b?.name || ''))) {
            let args: any = b?.input ?? b?.args ?? b?.arguments ?? {};
            if (typeof args === 'string') {
              try {
                args = JSON.parse(args);
              } catch {
                args = {};
              }
            }
            const fp = typeof args === 'object' && args ? (args.file_path || args.path || args.filePath || args.targetFile) : '';
            if (typeof fp === 'string' && fp.trim()) {
              editsAtIndex.push({ idx: i, file: normalizePathKey(fp) });
            }
          }
          if (typeof b?.text === 'string') {
            const wp = extractWriteEnvelopePath(b.text);
            if (wp) editsAtIndex.push({ idx: i, file: wp });
          }
        }
      } else if (typeof m?.content === 'string') {
        const wp = extractWriteEnvelopePath(m.content);
        if (wp) editsAtIndex.push({ idx: i, file: wp });
      }
    }

    // If messages contain an assistant message, only fold tool outputs from steps BEFORE the latest assistant message
    // so parallel tool calls in the current step are never folded before the model sees them!
    const foldCandidateIndices = new Set(
      lastAssistantIdx !== -1
        ? toolIndices.filter((i) => i < lastAssistantIdx)
        : toolIndices.slice(0, Math.max(0, toolIndices.length - keepRecentTools))
    );

    let foldedCount = 0;
    let foldedCharsSaved = 0;
    let foldedTokensSaved = 0;
    const foldedRefs: string[] = [];

    const outMessages = messages.map((msg, idx) => {
      if (!foldCandidateIndices.has(idx)) return msg;

      let rawText = '';
      if (typeof msg.content === 'string') {
        rawText = msg.content;
      } else if (Array.isArray(msg.content)) {
        rawText = msg.content
          .map((b: any) => {
            if (typeof b?.text === 'string') return b.text;
            if (typeof b?.content === 'string') return b.content;
            if (b?.type === 'tool-result' && Array.isArray(b.content)) {
              return b.content
                .map((sub: any) => (typeof sub?.text === 'string' ? sub.text : ''))
                .filter(Boolean)
                .join('\n');
            }
            return '';
          })
          .filter(Boolean)
          .join('\n');
      }

      const readPath = extractReadPath(rawText);
      const isStaleRead = Boolean(
        readPath &&
          ([...explicitStaleSet].some((s) => pathMatches(readPath, s)) ||
            editsAtIndex.some((e) => e.idx > idx && pathMatches(readPath, e.file)))
      );

      const hasVerifyReport = rawText.includes('<subagent_verification_report');

      if (
        rawText.length < minCharsToFold ||
        rawText.includes('[滑动窗口历史观察已折叠') ||
        rawText.includes('[工具输出已由提花织机脱水压缩') ||
        hasVerifyReport ||
        (rawText.trimStart().startsWith('<path>') && rawText.length < 6000 && !isStaleRead)
      ) {
        return msg;
      }

      const toolName = String(msg.name || msg.toolName || msg.source?.callId || 'tool');
      const lines = rawText.split('\n');
      const nonEmptyLines = lines.map((l) => l.trim()).filter((l) => l.length > 0);
      const firstMeaningfulLine = nonEmptyLines[0] || '';
      const lastMeaningfulLine =
        nonEmptyLines.length > 1 ? nonEmptyLines[nonEmptyLines.length - 1] : '';
      const headPreview =
        firstMeaningfulLine.length > 80
          ? `${firstMeaningfulLine.slice(0, 80)}...`
          : firstMeaningfulLine;
      const tailPreview =
        lastMeaningfulLine && lastMeaningfulLine !== firstMeaningfulLine
          ? lastMeaningfulLine.length > 80
            ? `${lastMeaningfulLine.slice(0, 80)}...`
            : lastMeaningfulLine
          : '';

      const shortId = createHash('sha256').update(rawText).digest('hex').slice(0, 6);
      const ref = `loom:ref#${shortId}`;
      const foldedStub = [
        `[滑动窗口历史观察已折叠 · tool=${toolName} · 原文 ${rawText.length} 字符/${lines.length} 行 -> ${ref}]`,
        tailPreview
          ? `摘要首行: ${headPreview} | 摘要末行: ${tailPreview}`
          : `摘要首行: ${headPreview}`,
        `(如需回看此历史步骤原文，可调用 loom_expand(ref="${ref}", startLine=1, endLine=60))`,
      ].join('\n');

      const entry = this.store({
        toolName,
        rawText,
        distilledText: foldedStub,
      });

      foldedCount += 1;
      foldedCharsSaved += Math.max(0, rawText.length - foldedStub.length);
      foldedTokensSaved += entry.savedTokens;
      foldedRefs.push(entry.ref);

      const hasV4ToolResultBlock =
        Array.isArray(msg.content) && msg.content.some((b: any) => b?.type === 'tool-result');
      const updatedContent = hasV4ToolResultBlock
        ? msg.content.map((b: any) =>
            b?.type === 'tool-result'
              ? {
                  ...b,
                  content: [{ type: 'text', text: foldedStub }],
                }
              : b
          )
        : Array.isArray(msg.content)
          ? [{ type: 'text', text: foldedStub }]
          : foldedStub;

      return {
        ...msg,
        content: updatedContent,
      };
    });

    return {
      messages: outMessages,
      foldedCount,
      foldedCharsSaved,
      foldedTokensSaved,
      foldedRefs,
    };
  }
}

/**
 * Compute Context X-Ray Telemetry (segments, KV Cache boundary, and token savings)
 */
export function computeContextTelemetry(params: {
  staticSystemPrompt: string;
  promptContextSnapshot: string;
  initialUserInput: string;
  finalUserInput: string;
  initialToolOutput?: string;
  finalToolOutput?: string;
  vaultRef?: string;
  stepIndex: number;
  windowFoldedTokens?: number;
  windowFoldedChars?: number;
  windowFoldedCount?: number;
}): ContextTelemetry {
  const segments: ContextSegmentTelemetry[] = [];

  // 1. Static System Section (if any)
  if (params.staticSystemPrompt.trim().length > 0) {
    segments.push({
      id: 'sys_section',
      label: '静态系统提示词段',
      source: 'system_section',
      kind: 'system_section',
      tokens: estimateTokens(params.staticSystemPrompt),
      chars: params.staticSystemPrompt.length,
      cacheStatus: 'cache_hit',
    });
  }

  // 2. Turn-Locked Prompt Context Snapshot (`<system-reminder>`)
  if (params.promptContextSnapshot.trim().length > 0) {
    segments.push({
      id: 'prompt_context',
      label: '首步锁定上下文',
      source: 'prompt_context (runOncePerTurn)',
      kind: 'prompt_context',
      tokens: estimateTokens(params.promptContextSnapshot),
      chars: params.promptContextSnapshot.length,
      cacheStatus: params.stepIndex > 0 ? 'cache_hit' : 'turn_locked',
    });
  }

  // 3. User Input
  if (params.finalUserInput.trim().length > 0) {
    segments.push({
      id: 'user_input',
      label: '用户消息',
      source: 'user_input',
      kind: 'user_input',
      tokens: estimateTokens(params.finalUserInput),
      chars: params.finalUserInput.length,
      cacheStatus: params.stepIndex > 0 ? 'cache_hit' : 'turn_locked',
    });
  }

  // 4. Tool Output & Reversible Compression Savings
  const rawTool = params.initialToolOutput ?? '';
  const finalTool = params.finalToolOutput ?? '';
  const rawToolTokens = rawTool ? estimateTokens(rawTool) : 0;
  const finalToolTokens = finalTool ? estimateTokens(finalTool) : 0;

  if (finalTool.length > 0) {
    segments.push({
      id: 'tool_output',
      label: '脱水后工具输出',
      source: params.vaultRef ? `post-tool (${params.vaultRef})` : 'post-tool',
      kind: 'tool_output',
      tokens: finalToolTokens,
      chars: finalTool.length,
      cacheStatus: 'dynamic_tail',
      vaultRef: params.vaultRef,
    });
  }

  const savedToolTokens = Math.max(0, rawToolTokens - finalToolTokens);
  const windowFoldedTokens = Math.max(0, params.windowFoldedTokens ?? 0);
  const windowFoldedChars = Math.max(0, params.windowFoldedChars ?? 0);
  const windowFoldedCount = Math.max(0, params.windowFoldedCount ?? 0);
  const totalSavedTokens = savedToolTokens + windowFoldedTokens;

  if (totalSavedTokens > 0) {
    const label =
      windowFoldedCount > 0
        ? `已脱水日志 + 滑窗折叠 (${windowFoldedCount} 步)`
        : '已拦截/脱水省去的冗余日志';
    segments.push({
      id: 'saved_noise',
      label,
      source: params.vaultRef ? `已存入保险箱 ${params.vaultRef}` : 'BatchReplace / AuxModel',
      kind: 'saved_noise',
      tokens: totalSavedTokens,
      chars: Math.max(0, rawTool.length - finalTool.length) + windowFoldedChars,
      cacheStatus: 'eliminated',
      vaultRef: params.vaultRef,
    });
  }

  const finalTotalTokens = segments
    .filter((s) => s.kind !== 'saved_noise')
    .reduce((acc, s) => acc + s.tokens, 0);

  const rawTotalTokens = finalTotalTokens + totalSavedTokens;
  const savedTokens = totalSavedTokens;
  const savedPercent =
    rawTotalTokens > 0 ? Math.max(0, Math.round((savedTokens / rawTotalTokens) * 100)) : 0;

  const cachedPrefixTokens = segments
    .filter((s) => s.cacheStatus === 'cache_hit' || s.cacheStatus === 'turn_locked')
    .reduce((acc, s) => acc + s.tokens, 0);

  const cacheHitPercent =
    finalTotalTokens > 0 ? Math.min(100, Math.round((cachedPrefixTokens / finalTotalTokens) * 100)) : 100;

  return {
    segments,
    rawTotalTokens,
    finalTotalTokens,
    savedTokens,
    savedPercent,
    cachedPrefixTokens,
    cacheHitPercent,
    vaultRef: params.vaultRef,
    systemSectionModifiedWarning: false,
  };
}
