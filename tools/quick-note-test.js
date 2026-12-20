// No display, Shell or session bus: gjs -m tools/quick-note-test.js
import {quickNotePlacement} from '../lib/quickNotePlacement.js';
import {widgetDefinition as earlyWidgetDefinition} from '../lib/widgetDefinitions.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const scale of [1, 1.25, 2]) {
    for (const rtl of [false, true]) {
        for (const origin of [{x: 0, y: 32}, {x: -1920, y: 240}, {x: 1920, y: -1080}]) {
            const area = {...origin, width: 1920 * scale, height: 1048 * scale};
            const rect = quickNotePlacement(area, scale, rtl);
            assert(equal(rect, {x: area.x + (rtl ? 16 : 1920 - 16 - 280) * scale,
                y: area.y + 16 * scale, width: 280 * scale, height: 280 * scale}),
            'placement uses work-area origin, logical size/insets, scale and text direction');
        }
        for (const width of [0, 20, 200, 311, 312]) {
            for (const height of [0, 12, 100, 311, 312]) {
                const area = {x: -30, y: 60, width, height};
                const rect = quickNotePlacement(area, scale, rtl);
                assert(rect.width >= 0 && rect.height >= 0 && rect.x >= area.x && rect.y >= area.y &&
                    rect.x + rect.width <= area.x + width && rect.y + rect.height <= area.y + height,
                'small work areas keep the card inside their bounds');
            }
        }
    }
}
const boxed = Object.create({x: 10, y: 32, width: 1920, height: 1048});
assert(equal(quickNotePlacement(boxed), {x: 1634, y: 48, width: 280, height: 280}),
    'GI work-area rectangles can expose fields through accessors');

assert(earlyWidgetDefinition('note').title === 'Single note',
    'Quick Note finds note widgets before Desktop loads');
print('Quick note: early widget lookup PASS');
