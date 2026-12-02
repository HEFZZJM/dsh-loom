# 🧶 DSH Loom · 提花织机 (v6.0)

**声明式跨轮落盘上下文编织引擎、前端框架自动水合视觉探针与分级证据契约门禁工作台**  
*Declarative Multi-Step & Persistent Multi-Turn Context Weaving Engine for `@deepseek-ai/dsh`*

---

## 1. 设计哲学：为什么是「上下文织机」，而非堆砌新工具？

在长链路多步编码与多轮连续迭代中，给主模型额外塞入「自检预览工具」往往面临三大结构性损耗：主模型忘记调用、工具描述挤占注意力预算、以及大量中间日志/旧版文件全文不断淤积在对话历史中冲垮信噪比。

**DSH Loom（提花织机）v6.0** 坚守纯粹的 **Harness 生命周期上下文编织（Context Weaving）** 范式：

1. **100% 前缀 KV Cache 零破坏**：所有动态上下文绝不篡改顶层 `SystemPrompt`，仅在每轮首步以稳定 producer-owned `<system-reminder>` 快照织入对话前缀，单轮数十步工具循环期间前缀缓存命中率恒定保持高位。
2. **跨重启落盘记忆黑板（`session.*`）+ 转向自动重路由（`v6.0`）**：
   - Turn 1 首步完成的流派路由与空间母体推导不仅驻留内存，更实时落盘至 `${LOOM_DATA_DIR}/sessions-blackboard/<sessionId>.json`；重启 `DeepSeek Harness.app` 或恢复历史会话后，Turn 2+ 仍以 **`0ms` 辅助模型延迟** 无缝水合复用既定视觉与架构基因。
   - **转向自动感知（Pivot Detection）**：当用户在后续轮次明确发起风格重构（`aesthetic_restyle`）或跨层切换至纯后端开发（`layer_shift_to_backend`）时，织机自动解锁重路由或静默退出视觉管线，既不漂移也不僵化。
3. **既有项目基因锁（Brownfield DNA Lock）**：每轮首步以 `0ms` 确定性扫描工作区既有源码与样式令牌（`:root` 自定义 CSS 变量、字族、DOM 地标与核心导出符号），自动切换 `greenfield` / `brownfield` 模式，防止后续修改推翻既有设计系统。
4. **主动上下文新陈代谢与 `@Depth 0` 尾部微锚定**：
   - **可逆脱水保险库（Reversible Vault）**：将冗长终端测试/构建日志压缩为高信噪比摘要，并附带 `loom:ref#xxxx` 存证句柄，主模型仅在确需深挖时按需调用唯一的无损回查工具 `loom_expand`。
   - **过期 `<path>` 视图自动折叠**：一旦主模型对某文件执行了 `edit` / `write`，织机立即调用 `@deepseek-ai/dsh-session` 原生 `foldToolResult` 将历史中已过期的旧版 `<path>` 全文折叠为单行墓碑，释放成千上万无效 Token。
   - **`@Depth 0` 贴身微锚定**：仅在连续读文件空转（`>= 4` 步无落盘）或刚从报错中恢复的拐点，向最新一条工具输出末尾（距离下一次生成 0 Token 距离）注入单行零剧透认知锚点。
5. **分级证据后端门禁（Tier-0 `0ms` 秒放 / Tier-1 对等终审）与真实框架多模态视觉门禁（`v6.0`）**：
   - **后端分级门禁**：当本轮最后一次编辑后已实跑通过测试套件（`pytest` / `vitest` / `node --test` / `cargo test` / `go test`）、未触碰鉴权/资金/防作弊高危面且工作区无残留垃圾文件时，走 **Tier-0 证据秒放通道（`0ms`、`0` 额外 Token）**；存在未验证修改、零测试或高危面时自动升级至 **Tier-1 `peer-reasoner` 对抗终审**。
   - **前端框架自动水合探针 + Apple Metal GPU 硬件加速**：自动识别 Vite / React / Vue / Next.js / Astro 多文件工程并静默拉起临时 DevServer 等待客户端 DOM 水合与编译错误蒙层检测；在 macOS Apple Silicon 上原生启用 Metal GPU 硬件光栅化，并在桌面端猴子点击压测后洁净重载 `390×844` 手机端执行完整几何碰撞与截断审计。

---

## 2. 架构全景与四大生命周期阶段

```mermaid
flowchart LR
  U["用户输入 (Turn 1..N)"] --> PRE["pre-step 首步织入"]
  PRE -->|"Turn 1: ~1.1s 路由 + 母体推导\nTurn 2+: 0ms session.* 跨轮复用"| SNAP["KV-Cache 安全快照"]
  SNAP --> LOOP["主模型原生多步工具循环"]
  LOOP --> POST["post-tool 工具后代谢"]
  POST -->|"过期 <path> 折叠 + Vault 脱水\n+ 语法快检 + @Depth 0 微锚定"| LOOP
  LOOP --> STOP["turn-stopping 收尾门禁"]
  STOP -->|"后端: 对等推理契约审计\n前端: 无头 Chrome 截图 + 原生多模态看图"| VERDICT{"PASS?"}
  VERDICT -->|"REJECT (附实测截图与修复处方)"| LOOP
  VERDICT -->|"PASS (0 额外步静默放行)"| RESP["post-response 去套话精修"]
```

### 三大声明式算子原语（`.preset.yaml`）

| 算子类型 | 核心职责 | `v5.0` 关键增强能力 |
| :--- | :--- | :--- |
| **`inject`** | 将插值模板或本地确定性脚本 `stdout` 织入 `prompt_context`、`system_prompt`、`user_prefix` 或黑板变量 | 支持 `runOncePerTurn` 首步锁定、跨预设变量插值与工作区沙盒确定性探针 |
| **`aux_model`** | 发起单路或多路并发模型调用，支持纯文本、`json_vars` 结构化变量提取与 `replace_rules` 动态规则生成 | 支持 `reasoningEffort`（`off` / `low` / `medium` / `high`）、`attachScreenshotsFromVar` 原生多模态图片直连、`persistSessionVars` 跨轮持久化至 `session.*` |
| **`batch_replace`** | 基于字面量、正则或槽位执行毫秒级确定性脱敏、套话剥离与 `@Depth 0` 工具尾部缝合 | 支持 `user_input`、`last_tool_output`、`assistant_output` 全链路无损替换 |

---

## 3. 内置 11 张提花预设卡带与 4 套一键编组

### 3.1 核心底座与专科卡带栈（`presets/*.preset.yaml`）

| 优先级 | 预设文件 | 命名空间 | 核心职责 |
| :---: | :--- | :--- | :--- |
| `10` | `context_sanitizer.preset.yaml` | `ctx_guard` | API Key 实时脱敏 + `0ms` 确定性目录树、符号行号与 Brownfield DNA 扫描 |
| `12` | `cartridge_router.preset.yaml` | `router` | 首回合亚秒级（`reasoningEffort: "off"`）流派路由器，分类结果写入 `session.archetype` |
| `18` | `subagent_verifier.preset.yaml` | `subagent_verifier` | 非前端工程任务在 `turn-stopping` 阶段的对等高推理（`reasoningEffort: "high"`）契约终审门禁 |
| `20` | `tool_log_distiller.preset.yaml` | `tool_distiller` | 冗长终端日志可逆脱水（Vault）、探索空转/报错恢复 `@Depth 0` 微锚定与物理时钟预算熔断 |
| `25` | `frontend_aesthetic_architect.preset.yaml` | `aesthetic_engine` | 跨轮北极星视觉推导（`session.aesthetic_vision`）+ 无头 Chrome 探针 + 原生多模态看图门禁 |
| `26` | `cartridge_tactile_hardware.preset.yaml` | `cartridge_hardware` | 专科卡带：`TACTILE_HARDWARE`（实体工业器物、声学合成器、旋钮推子阻尼与精密刻度） |
| `27` | `cartridge_editorial_press.preset.yaml` | `cartridge_editorial` | 专科卡带：`EDITORIAL_PRESS`（宋刻典籍、包豪斯展览专刊、非对称排印网格与纸张肌理） |
| `28` | `cartridge_spatial_lab.preset.yaml` | `cartridge_spatial` | 专科卡带：`SPATIAL_LAB`（风洞流场、天体物理仿真、全幅交互画布与矢量场遥测图层） |
| `29` | `cartridge_precision_dispatch.preset.yaml` | `cartridge_dispatch` | 专科卡带：`DATA_WORKBENCH`（瑞士铁路运行图、高频交易终端、等宽表格对齐与高密度态势台） |
| `40` | `natural_voice_anti_cliche.preset.yaml` | `natural_voice` | 剥离八股开场白与翻译腔套话，保持克制、准确的技术表达 |
| `90` | `generative_ui_port.preset.yaml` | `gen_ui` | 回复流交互卡片（`<generative-widget>`）后处理渲染通道 |

### 3.2 四套一键卡带编组（Cartridge Profiles）

在 Loom Studio 左侧栏或通过 `POST /api2/loom/profiles/apply` 可一键热切换：
- **`full_adaptive`（全能自适应 · 默认）**：11 张卡带全栈协同，前后端任务自动按需分流。
- **`multimodal_atelier`（前端多模态工坊）**：聚焦亚秒路由 + 四大专科审美卡带 + 无头浏览器与多模态看图门禁。
- **`backend_fortress`（后端契约堡垒）**：零视觉探针开销，专注确定性预定位、日志脱水与对等推理契约门禁。
- **`lean_distiller`（极简省流脱水）**：零额外模型调用，仅保留 `0ms` 确定性预定位、密钥脱敏与可逆日志压缩。

---

## 4. 框架感知 + Metal GPU 硬件加速无头浏览器探针（`scripts/visual-browser-probe.mjs`）

内置零外部 NPM 依赖的原版 Chrome / Chromium CDP 真实渲染审计脚本，自动识别静态 HTML 或现代前端框架（Vite / React / Vue / Next.js / Astro），可由预设门禁自动调用，也可独立审计本地工作区或在线 URL：

```bash
# 审计静态或 Vite/React/Vue/Next.js 工作区（自动拉起临时 DevServer 水合并导出双视口高清截图）
node ./scripts/visual-browser-probe.mjs --workspace=./my-app --mode=full --screenshot-dir=./shots

# 直接审计运行中的本地 Web 服务（如 Loom Studio 自举巡检）
node ./scripts/visual-browser-probe.mjs --url=http://127.0.0.1:4399/ --mode=full
```

**核心检测项（`v6.0` 升级）**：
- **前端框架自动水合与编译蒙层拦截**：自动探测 `package.json` 框架工程并拉起独立端口 DevServer（兼容 ExFAT 外置盘无符号链接模式），轮询 `#root` / `#app` / `#__next` 水合状态，捕获 `vite-error-overlay` / `nextjs-portal` 编译报错。
- **Apple Silicon Metal GPU 硬件快通道**：macOS 自动启用 `--use-gl=angle --use-angle=metal` 与原生 60fps `requestAnimationFrame`，同时保留 WebGL `preserveDrawingBuffer: true` 像素熵采样。
- **双视口完整几何碰撞与洁净重载审计**：桌面端 `1440×900` 交互点击压测后自动洁净重载 `390×844` 手机端（防止桌面端点开的抽屉/弹窗污染移动端审计），同步捕获桌面端与移动端专属 DOM 碰撞、文字截断、横向溢出与 WCAG 对比度缺陷。
- **像素级微碰撞与 Canvas 重影检测**：精准捕获 `>= 6×6px` 角标压字、旋转/竖排越界重叠，以及无底衬悬浮文字与 `<canvas>` 波形重影打架。

---

## 5. 快速上手与验证

### 5.1 构建与全量回归测试

```bash
npm run build   # 编译 TypeScript 核心引擎与 DeepSeek Harness 客户端 UI 挂载包
npm test        # 运行 13 大模块全链路自动化测试（含 Tier-0 0ms 证据门禁、跨重启落盘黑板 + 风格转向、框架水合探针与多模态直连）
```

### 5.2 启动独立 Loom Studio v6.0 可视化工作台

```bash
LOOM_DATA_DIR=/path/to/external-ssd/dsh-loom-data npm run studio  # 默认监听 http://127.0.0.1:4399
```

工作台内置：
- **一键卡带编组切换**与 `.preset.yaml` 导入/导出；
- **`aux_model` 多模态与推理粒度配置**（`reasoningEffort`、`attachScreenshotsFromVar`、`persistSessionVars`）；
- **跨重启落盘会话沙盒**（实时模拟 `Turn #1 -> Turn #2+` 的 `session.*` 零延迟水合与显式风格转向重路由）；
- **多模态与分级契约门禁画廊（Gate Gallery）**：实时标记 `⚡ Tier-0 证据秒放 (0ms)` / `🛡️ Tier-1 对抗终审` / `vite-devserver` 框架模式，归档并放大检视 `1440×900` 与 `390×844` 实测截图。

### 5.3 挂载至 `@deepseek-ai/dsh` / `DeepSeek Harness.app`

```bash
dsh plugin --profile headless add /path/to/dsh-loom
dsh plugin --profile desktop add /path/to/dsh-loom
```

挂载后，`desktop` / `web` 模式左侧栏自动注入 **「提花织机 (Loom)」** 工作台面板与聊天流内嵌织机摘要徽章（含跨轮记忆水合与风格转向标记）；`headless` 模式自动激活全套跨轮上下文编织、分级证据门禁与多模态回合门禁。
