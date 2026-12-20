export function chipLabels(category, providerId, selectionCount) {
    if (selectionCount >= 2)
        return ['Compare these', 'What are the differences?', 'Help me choose'];
    switch (category) {
    case 'math':
        return ["What's the solution?", 'Solve this step by step', 'Explain how this works'];
    case 'code':
        return ['Explain this code', 'Find bugs in this', 'Suggest improvements'];
    case 'data':
        return ['Explain this data', 'What stands out here?', 'Summarize the key numbers'];
    case 'prose':
        return ['Summarize this', 'Explain this', 'Translate this'];
    case 'foreign':
        return ['Translate this', 'Summarize this', 'What language is this?'];
    case 'picture':
        return [providerId === 'gemini' ? 'Edit this with Nano Banana'
            : providerId === 'chatgpt' ? 'Edit this image' : 'Describe this in detail',
        'What is this?', 'Find similar'];
    default:
        return ['What is this?', 'Explain this', 'Find similar'];
    }
}

export function chipSources(chips) {
    return chips.get_children().map(actor => ({actor, edge: false}));
}
