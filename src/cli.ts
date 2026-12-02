/**
 * DSH Loom (提花织机) - Standalone CLI & Studio Launcher
 */

import { apply, getActiveLoomInstance } from './index.ts';

const portArgIdx = process.argv.indexOf('--port');
const port = portArgIdx !== -1 && process.argv[portArgIdx + 1]
  ? Number(process.argv[portArgIdx + 1])
  : 4399;

apply({}, { studioPort: port });
const instance = getActiveLoomInstance();

console.log(`====================================================================`);
console.log(`🧶 DSH Loom · 提花织机 (Declarative Agent Flow Composer) 已启动!`);
console.log(`👉 可视化工作台地址: http://localhost:${port}`);
console.log(`📂 预设卡带目录:     ${instance?.store?.presetsDir ?? './presets'}`);
console.log(`====================================================================`);
