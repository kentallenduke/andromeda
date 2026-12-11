function inline(text) {
    const tokens = [];
    const markers = /(<[^>\n]*>|!?\[[^\]\n]*\]\([^\n]*?\)|https?:\/\/[^\s<>]+|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<!\w)_([^_\n]+)_(?!\w))/g;
    let offset = 0;
    for (const match of text.matchAll(markers)) {
        if (match.index > offset)
            tokens.push({style: 'text', text: text.slice(offset, match.index)});
        const [, , code, bold, strong, italic, emphasis] = match;
        tokens.push(code ? {style: 'code', text: code}
            : bold || strong ? {style: 'bold', text: bold || strong}
                : italic || emphasis ? {style: 'italic', text: italic || emphasis}
                    : {style: 'text', text: match[0]});
        offset = match.index + match[0].length;
    }
    if (offset < text.length)
        tokens.push({style: 'text', text: text.slice(offset)});
    return tokens;
}

export function parseMarkdown(text) {
    const lines = text.split(/\r\n?|\n/);
    const blocks = [];
    let paragraph = [];
    const flush = () => {
        if (paragraph.length)
            blocks.push({type: 'paragraph', tokens: inline(paragraph.join('\n'))});
        paragraph = [];
    };
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const fence = /^\s*(`{3,}|~{3,})[\w+-]*\s*$/.exec(line);
        const heading = /^\s*#{1,6}\s+(.+)$/.exec(line);
        const item = /^\s*([-+*]|\d+\.)\s+(.+)$/.exec(line);
        if (fence) {
            const closing = new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`);
            let end = index + 1;
            while (end < lines.length && !closing.test(lines[end]))
                end++;
            if (end === lines.length) {
                paragraph = paragraph.concat(lines.slice(index));
                break;
            }
            flush();
            blocks.push({type: 'code', text: lines.slice(index + 1, end).join('\n')});
            index = end;
        } else if (heading || item) {
            flush();
            const marker = item ? /^\d/.test(item[1]) ? item[1] : '•' : '';
            blocks.push({type: heading ? 'heading' : 'item', marker, tokens: inline(heading ? heading[1] : item[2])});
        } else if (line.trim()) {
            paragraph.push(line);
        } else {
            flush();
        }
    }
    flush();
    return blocks;
}
