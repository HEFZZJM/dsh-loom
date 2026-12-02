import { exec } from 'node:child_process';
import { promisify } from 'node:util';
const execAsync = promisify(exec);
export async function executeInjectNode(node, namespace, blackboard) {
    let content = '';
    if (node.source.kind === 'script' && node.source.command) {
        const cmd = blackboard.interpolate(node.source.command, namespace);
        try {
            const flatVars = blackboard.getFlatVariables();
            const compactVars = {};
            for (const [k, v] of Object.entries(flatVars)){
                if (typeof v !== 'string') continue;
                const limit = 32000;
                compactVars[k] = v.length > limit ? v.slice(0, limit) : v;
            }
            const { stdout, stderr } = await execAsync(cmd, {
                cwd: blackboard.state.sys.workspace,
                timeout: node.source.timeoutMs ?? 8000,
                maxBuffer: 4 * 1024 * 1024,
                env: {
                    ...process.env,
                    LOOM_USER_INPUT: (blackboard.state.sys.user_input || '').slice(0, 16000),
                    LOOM_LAST_TOOL_NAME: (blackboard.state.sys.last_tool_name || '').slice(0, 512),
                    LOOM_LAST_TOOL_OUTPUT: (blackboard.state.sys.last_tool_output || '').slice(0, 24000),
                    LOOM_LAST_ASSISTANT_TEXT: (blackboard.state.sys.last_assistant_text || '').slice(0, 16000),
                    LOOM_VERIFY_SIGNAL: blackboard.state.sys.verify_signal || '',
                    LOOM_WORKSPACE: blackboard.state.sys.workspace || process.cwd(),
                    LOOM_VARS_JSON: JSON.stringify(compactVars)
                }
            });
            const scriptOut = (stdout || stderr || '').trim();
            if (node.source.template) {
                blackboard.setVar('__script_stdout__', scriptOut, namespace);
                content = blackboard.interpolate(node.source.template, namespace);
            } else {
                content = scriptOut;
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            content = `[Script Execution Notice: ${msg}]`;
        }
    } else {
        content = blackboard.interpolate(node.source.template ?? '', namespace);
    }
    const { kind, key, order = 50 } = node.target;
    switch(kind){
        case 'prompt_context':
        case 'system_section':
            {
                blackboard.upsertFragment({
                    name: key || `${namespace}_${node.id}`,
                    namespace,
                    order,
                    kind,
                    content
                });
                return {
                    injectedContent: content,
                    targetDescription: `${kind}[${key}] (order=${order})`
                };
            }
        case 'variable':
            {
                blackboard.setVar(key, content, namespace);
                return {
                    injectedContent: content,
                    targetDescription: `var {{${namespace}.${key}}}`
                };
            }
        case 'user_prefix':
            {
                blackboard.state.sys.user_input = `${content}\n\n${blackboard.state.sys.user_input}`;
                return {
                    injectedContent: content,
                    targetDescription: `sys.user_input (prefix)`
                };
            }
        case 'user_suffix':
            {
                blackboard.state.sys.user_input = `${blackboard.state.sys.user_input}\n\n${content}`;
                return {
                    injectedContent: content,
                    targetDescription: `sys.user_input (suffix)`
                };
            }
    }
}
