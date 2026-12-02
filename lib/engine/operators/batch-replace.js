export function executeBatchReplaceNode(node, namespace, blackboard) {
    const beforeText = readScopeText(node.scope, namespace, blackboard);
    let currentText = beforeText;
    const allRules = [
        ...node.rules || []
    ];
    if (node.dynamicRulesFromVar) {
        const dynRules = blackboard.getDynamicRules(node.dynamicRulesFromVar, namespace);
        allRules.push(...dynRules);
    }
    const appliedRules = [];
    for (const rule of allRules){
        if (!rule.enabled || !rule.search) continue;
        const interpolatedReplacement = blackboard.interpolate(rule.replaceWith, namespace);
        let matchCount = 0;
        if (rule.matchType === 'regex') {
            try {
                const flags = rule.flags || 'g';
                const regex = new RegExp(rule.search, flags.includes('g') ? flags : `${flags}g`);
                const matches = currentText.match(regex);
                matchCount = matches ? matches.length : 0;
                if (matchCount > 0) {
                    currentText = currentText.replace(regex, interpolatedReplacement);
                }
            } catch  {}
        } else {
            const searchToken = blackboard.interpolate(rule.search, namespace);
            if (searchToken === '*' && currentText.length > 0) {
                matchCount = 1;
                currentText = interpolatedReplacement;
            } else if (searchToken && currentText.includes(searchToken)) {
                const parts = currentText.split(searchToken);
                matchCount = parts.length - 1;
                currentText = parts.join(interpolatedReplacement);
            }
        }
        appliedRules.push({
            ruleId: rule.id,
            search: rule.search,
            matchCount
        });
    }
    writeScopeText(node.scope, namespace, blackboard, currentText);
    blackboard.syncDerivedMetrics();
    return {
        scope: node.scope,
        beforeText,
        afterText: currentText,
        appliedRules
    };
}
function readScopeText(scope, namespace, blackboard) {
    switch(scope){
        case 'user_input':
            return blackboard.state.sys.user_input;
        case 'system_prompt':
            return blackboard.getAssembledSystemPrompt();
        case 'last_tool_output':
            return blackboard.state.sys.last_tool_output;
        case 'assistant_output':
            return blackboard.state.sys.last_response;
        default:
            {
                if (scope.startsWith('var:')) {
                    return blackboard.getVar(scope.slice(4), namespace);
                }
                return '';
            }
    }
}
function writeScopeText(scope, namespace, blackboard, newText) {
    switch(scope){
        case 'user_input':
            blackboard.state.sys.user_input = newText;
            break;
        case 'system_prompt':
            {
                const searchRules = blackboard.state.fragments;
                if (searchRules.length === 1) {
                    searchRules[0].content = newText;
                } else if (searchRules.length > 1) {
                    blackboard.state.fragments = [
                        {
                            name: 'loom_assembled_context',
                            namespace: 'global',
                            order: 50,
                            kind: 'prompt_context',
                            content: newText
                        }
                    ];
                }
                break;
            }
        case 'last_tool_output':
            blackboard.state.sys.last_tool_output = newText;
            break;
        case 'assistant_output':
            blackboard.state.sys.last_response = newText;
            break;
        default:
            {
                if (scope.startsWith('var:')) {
                    blackboard.setVar(scope.slice(4), newText, namespace);
                }
                break;
            }
    }
}
