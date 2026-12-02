export function validatePreset(raw) {
    if (!raw || typeof raw !== 'object') {
        throw new Error('Preset must be an object');
    }
    const obj = raw;
    const namespace = String(obj.namespace || '').trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(namespace)) {
        throw new Error(`Invalid preset namespace "${namespace}". Use alphanumeric, underscore, or hyphen.`);
    }
    const name = String(obj.name || namespace);
    const version = String(obj.version || '1.0.0');
    const enabled = obj.enabled !== undefined ? Boolean(obj.enabled) : true;
    const priority = Number.isFinite(Number(obj.priority)) ? Number(obj.priority) : 50;
    const variables = {};
    if (obj.variables && typeof obj.variables === 'object') {
        for (const [k, v] of Object.entries(obj.variables)){
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                variables[k] = v;
            } else {
                variables[k] = JSON.stringify(v);
            }
        }
    }
    let sessionVariables;
    if (obj.sessionVariables && typeof obj.sessionVariables === 'object') {
        const sv = {};
        for (const [k, v] of Object.entries(obj.sessionVariables)){
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                sv[k] = v;
            } else {
                sv[k] = JSON.stringify(v);
            }
        }
        if (Object.keys(sv).length > 0) {
            sessionVariables = sv;
        }
    }
    const nodes = Array.isArray(obj.nodes) ? obj.nodes : [];
    return {
        namespace,
        name,
        version,
        description: obj.description ? String(obj.description) : undefined,
        tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
        enabled,
        priority,
        variables,
        ...sessionVariables ? {
            sessionVariables
        } : {},
        nodes
    };
}
export function presetToYaml(preset) {
    const lines = [
        `# DSH Loom (提花织机) Preset File — ${preset.name}`,
        `namespace: ${yamlScalar(preset.namespace)}`,
        `name: ${yamlScalar(preset.name)}`,
        `version: ${yamlScalar(preset.version)}`
    ];
    if (preset.description) {
        lines.push(`description: ${yamlScalar(preset.description)}`);
    }
    if (preset.tags && preset.tags.length > 0) {
        lines.push(`tags: [${preset.tags.map(yamlScalar).join(', ')}]`);
    }
    lines.push(`enabled: ${preset.enabled}`);
    lines.push(`priority: ${preset.priority}`);
    lines.push(`variables:`);
    const vars = preset.variables || {};
    const varEntries = Object.entries(vars);
    if (varEntries.length === 0) {
        lines[lines.length - 1] = `variables: {}`;
    } else {
        for (const [k, v] of varEntries){
            lines.push(`  ${k}: ${yamlScalar(v)}`);
        }
    }
    if (preset.sessionVariables && Object.keys(preset.sessionVariables).length > 0) {
        lines.push(`sessionVariables:`);
        for (const [k, v] of Object.entries(preset.sessionVariables)){
            lines.push(`  ${k}: ${yamlScalar(v)}`);
        }
    }
    lines.push('');
    lines.push(`nodes:`);
    if (!preset.nodes || preset.nodes.length === 0) {
        lines[lines.length - 1] = `nodes: []`;
    } else {
        for (const node of preset.nodes){
            lines.push(...serializeValue(node, 4, true));
        }
    }
    return lines.join('\n') + '\n';
}
function yamlScalar(val) {
    if (val === undefined || val === null) return '""';
    if (typeof val === 'boolean' || typeof val === 'number') return String(val);
    return JSON.stringify(val);
}
function serializeValue(val, indent, isListItem = false) {
    const pad = ' '.repeat(indent);
    const firstPrefix = isListItem ? ' '.repeat(indent - 2) + '- ' : pad;
    if (val === null || val === undefined) {
        return [
            `${firstPrefix}null`
        ];
    }
    if (typeof val === 'boolean' || typeof val === 'number') {
        return [
            `${firstPrefix}${val}`
        ];
    }
    if (typeof val === 'string') {
        if (val.includes('\n')) {
            const subLines = val.split('\n').map((l)=>`${pad}  ${l}`);
            return [
                `${firstPrefix}|`,
                ...subLines
            ];
        }
        return [
            `${firstPrefix}${JSON.stringify(val)}`
        ];
    }
    if (Array.isArray(val)) {
        if (val.length === 0) return [
            `${firstPrefix}[]`
        ];
        const out = [];
        for (const item of val){
            out.push(...serializeValue(item, indent + 2, true));
        }
        return out;
    }
    if (typeof val === 'object') {
        const entries = Object.entries(val).filter(([, v])=>v !== undefined);
        if (entries.length === 0) return [
            `${firstPrefix}{}`
        ];
        const out = [];
        entries.forEach(([k, v], idx)=>{
            const pfx = idx === 0 && isListItem ? ' '.repeat(indent - 2) + '- ' : pad;
            if (typeof v === 'string' && v.includes('\n')) {
                out.push(`${pfx}${k}: |`);
                for (const l of v.split('\n')){
                    out.push(`${pad}  ${l}`);
                }
            } else if (Array.isArray(v)) {
                if (v.length === 0) {
                    out.push(`${pfx}${k}: []`);
                } else {
                    out.push(`${pfx}${k}:`);
                    for (const item of v){
                        out.push(...serializeValue(item, indent + 4, true));
                    }
                }
            } else if (v && typeof v === 'object') {
                const subEntries = Object.entries(v).filter(([, sv])=>sv !== undefined);
                if (subEntries.length === 0) {
                    out.push(`${pfx}${k}: {}`);
                } else {
                    out.push(`${pfx}${k}:`);
                    out.push(...serializeValue(v, indent + 2, false));
                }
            } else {
                out.push(`${pfx}${k}: ${yamlScalar(v)}`);
            }
        });
        return out;
    }
    return [
        `${firstPrefix}${String(val)}`
    ];
}
export function parsePresetContent(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
        return validatePreset(JSON.parse(trimmed));
    }
    const parsed = parseYaml(text);
    return validatePreset(parsed);
}
export function parseYaml(source) {
    const rawLines = source.replace(/\r\n/g, '\n').split('\n');
    const lines = [];
    for(let i = 0; i < rawLines.length; i++){
        const raw = rawLines[i];
        const noComment = stripYamlComment(raw);
        if (noComment.trim().length === 0) continue;
        const indent = raw.match(/^ */)?.[0].length ?? 0;
        lines.push({
            indent,
            text: noComment.trim(),
            rawIndex: i
        });
    }
    if (lines.length === 0) return {};
    const [result] = parseYamlNode(lines, 0, rawLines);
    return result;
}
function isEscapedAt(str, index) {
    let backslashes = 0;
    let k = index - 1;
    while(k >= 0 && str[k] === '\\'){
        backslashes++;
        k--;
    }
    return backslashes % 2 === 1;
}
function stripYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for(let i = 0; i < line.length; i++){
        const ch = line[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle && !isEscapedAt(line, i)) inDouble = !inDouble;
        else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
            return line.slice(0, i);
        }
    }
    return line;
}
function parseYamlNode(lines, idx, rawLines) {
    if (idx >= lines.length) return [
        {},
        idx
    ];
    const baseIndent = lines[idx].indent;
    if (lines[idx].text.startsWith('- ') || lines[idx].text === '-') {
        const arr = [];
        let i = idx;
        while(i < lines.length && lines[i].indent === baseIndent && (lines[i].text.startsWith('- ') || lines[i].text === '-')){
            const rest = lines[i].text.slice(1).trim();
            if (!rest) {
                const [child, nextI] = parseYamlNode(lines, i + 1, rawLines);
                arr.push(child);
                i = nextI;
            } else if (isKeyVal(rest)) {
                const virtualLines = [
                    {
                        indent: baseIndent + 2,
                        text: rest,
                        rawIndex: lines[i].rawIndex
                    }
                ];
                let j = i + 1;
                while(j < lines.length && lines[j].indent > baseIndent){
                    virtualLines.push(lines[j]);
                    j++;
                }
                const [itemObj] = parseYamlNode(virtualLines, 0, rawLines);
                arr.push(itemObj);
                i = j;
            } else {
                arr.push(parseScalar(rest));
                i++;
            }
        }
        return [
            arr,
            i
        ];
    }
    const obj = {};
    let i = idx;
    while(i < lines.length && lines[i].indent === baseIndent && !lines[i].text.startsWith('- ')){
        const line = lines[i];
        const colonIdx = findColonIndex(line.text);
        if (colonIdx === -1) {
            i++;
            continue;
        }
        const key = line.text.slice(0, colonIdx).trim();
        const valPart = line.text.slice(colonIdx + 1).trim();
        if (valPart === '|' || valPart === '|-') {
            const blockLines = [];
            let rawIdx = line.rawIndex + 1;
            let blockIndent = -1;
            while(rawIdx < rawLines.length){
                const rLine = rawLines[rawIdx];
                if (rLine.trim().length === 0) {
                    blockLines.push('');
                    rawIdx++;
                    continue;
                }
                const rIndent = rLine.match(/^ */)?.[0].length ?? 0;
                if (blockIndent === -1) {
                    if (rIndent <= baseIndent) break;
                    blockIndent = rIndent;
                }
                if (rIndent < blockIndent) break;
                blockLines.push(rLine.slice(blockIndent));
                rawIdx++;
            }
            while(blockLines.length > 0 && blockLines[blockLines.length - 1] === ''){
                blockLines.pop();
            }
            obj[key] = blockLines.join('\n');
            i++;
            while(i < lines.length && lines[i].rawIndex < rawIdx){
                i++;
            }
        } else if (valPart === '') {
            if (i + 1 < lines.length && lines[i + 1].indent > baseIndent) {
                const [child, nextI] = parseYamlNode(lines, i + 1, rawLines);
                obj[key] = child;
                i = nextI;
            } else {
                obj[key] = null;
                i++;
            }
        } else {
            obj[key] = parseScalar(valPart);
            i++;
        }
    }
    return [
        obj,
        i
    ];
}
function findColonIndex(text) {
    let inSingle = false;
    let inDouble = false;
    for(let i = 0; i < text.length; i++){
        const ch = text[i];
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle && !isEscapedAt(text, i)) inDouble = !inDouble;
        else if (ch === ':' && !inSingle && !inDouble && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
            return i;
        }
    }
    return -1;
}
function isKeyVal(text) {
    return findColonIndex(text) !== -1;
}
function parseScalar(raw) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (raw === 'null' || raw === '~') return null;
    if (raw === '[]') return [];
    if (raw === '{}') return {};
    if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
    if (raw.startsWith('"') && raw.endsWith('"')) {
        try {
            return JSON.parse(raw);
        } catch  {
            return raw.slice(1, -1);
        }
    }
    if (raw.startsWith('[') && raw.endsWith(']')) {
        try {
            return JSON.parse(raw);
        } catch  {
            const inner = raw.slice(1, -1).trim();
            if (!inner) return [];
            return inner.split(',').map((s)=>parseScalar(s.trim()));
        }
    }
    if (raw.startsWith("'") && raw.endsWith("'")) {
        return raw.slice(1, -1).replace(/''/g, "'");
    }
    return raw;
}
