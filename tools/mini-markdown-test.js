import {parseMarkdown} from '../lib/miniMarkdown.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const blocks = parseMarkdown('# Heading\n\nA **bold** *italic* `code` example.\r\n\r\n- A list\n7. A numbered item\n\n```js\nconst x = 1;\n```');
assert(blocks.map(block => block.type).join() === 'heading,paragraph,item,item,code', 'Block support');
assert(blocks[1].tokens.map(token => token.style).join() === 'text,bold,text,italic,text,code,text', 'Inline support');
assert(blocks[2].marker === '•' && blocks[3].marker === '7.' && blocks[4].text === 'const x = 1;', 'Preserve list numbers and code');
const hostile = '<img src=x onerror=alert(1)> & [link](javascript:alert(1)) https://example.com';
const literal = parseMarkdown(hostile);
assert(literal[0].tokens.every(token => token.style === 'text') &&
    literal[0].tokens.map(token => token.text).join('') === hostile, 'HTML, entities and links remain literal text');
const markedLink = '[**literal**](https://example.com)';
assert(parseMarkdown(markedLink)[0].tokens[0].text === markedLink, 'Unsupported inline links stay literal');
assert(parseMarkdown('```\n<script>test</script>\n```')[0].text === '<script>test</script>', 'Code can contain literal tags');
assert(parseMarkdown('```unclosed\n<img>')[0].tokens.map(token => token.text).join('') === '```unclosed\n<img>',
    'Incomplete streaming delimiters remain literal');
print('Mini Markdown blocks, inline styles, and hostile input PASS');
