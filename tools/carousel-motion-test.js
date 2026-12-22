// Display-free: gjs -m tools/carousel-motion-test.js
import {ITEM_TRAVEL, answerCardFade, answerCardWidth, answerCarouselGeometry, answerCarouselHeight, answerCarouselTravel,
    projectPosition, rubberBandPosition, scrollVelocity, touchReleaseTarget} from '../lib/carouselMotion.js';

let checks = 0;
function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    checks++;
}

for (const scale of [1, 2]) {
    const width = 620 * scale;
    const heights = [241 * scale, 328 * scale];
    const geometry = (position, rtl = false) => answerCarouselGeometry(width, scale, position, rtl);
    const full = 556 * scale, edge = 56 * scale, gap = 8 * scale;
    equal(answerCarouselTravel(width, scale), full - edge, 'touch distance matches the moving edge');
    const sizes = ({cards}) => cards.map(({x, maskWidth}) => [x, maskWidth]);
    equal(sizes(geometry(0)), [[0, full], [full + gap, edge]], 'definition fills the first mask');
    equal(sizes(geometry(1)), [[0, edge], [edge + gap, full]], 'article fills the second mask');
    equal(sizes(geometry(0, true)), [[edge + gap, full], [0, edge]], 'RTL mirrors definition and edge');
    equal(sizes(geometry(1, true)), [[full + gap, edge], [0, full]], 'RTL mirrors article and edge');
    for (const position of [0, 0.23, 0.5, 0.72, 1]) {
        const {cards: [first, second], contentWidth} = geometry(position);
        equal(first.maskWidth + second.maskWidth + gap, width, 'masks and gap fill their row');
        equal(second.x - first.x - first.maskWidth, gap, 'gap stays fixed through the slide');
        equal(contentWidth, full, 'text has the same width throughout the slide');
        equal(first.contentX, Math.round((first.maskWidth - full) / 2), 'first content is centered under its mask');
        equal(second.contentX, Math.round((second.maskWidth - full) / 2), 'second content is centered under its mask');
        equal(answerCarouselHeight(heights, position), Math.round(heights[0] + (heights[1] - heights[0]) * position),
            'height interpolates in whole pixels');
        equal(sizes(geometry(position, true)), [first, second].map(({x, maskWidth}) =>
            [width - x - maskWidth, maskWidth]), 'RTL mirrors both masks at an intermediate position');
    }
    const shift = Math.round(ITEM_TRAVEL * 0.12 * scale);
    equal(sizes(geometry(-0.12)), [[shift, full], [full + gap + shift, edge]], 'rubber band translates both masks');
    equal(sizes(geometry(1.12)), [[-shift, edge], [edge + gap - shift, full]], 'rubber band translates at the other end');
    equal(answerCarouselHeight(heights, -0.12), heights[0], 'rubber band keeps the definition height');
    equal(answerCarouselHeight(heights, 1.12), heights[1], 'rubber band keeps the article height');
}
equal(answerCardWidth(40, 1), 0, 'a narrow allocation has no negative content width');
equal(answerCardFade(0, 0), [255, 0], 'definition content is fully visible at rest');
equal(answerCardFade(0, 1), [0, 255], 'only the Wikipedia mark shows at rest');
equal(answerCardFade(1, 0), [0, 255], 'only the dictionary mark shows at the other end');
equal(answerCardFade(0.5, 0), answerCardFade(0.5, 1), 'both cards fade equally halfway');
equal(answerCardFade(0.25, 1), [51, 96], 'mark and content crossfade while the card opens');
equal(rubberBandPosition(-0.2, 2), -0.06, 'pulling past zero is resisted');
equal(rubberBandPosition(-2, 2), -0.12, 'overshoot is bounded');
equal(rubberBandPosition(4, 2), 1.12, 'overshoot is bounded at the far end');
equal(rubberBandPosition(0.4, 2), 0.4, 'fingers move 1:1 between selections');
equal(scrollVelocity([{time: 10, position: 0.1}, {time: 60, position: 0.6}]), 0.01, 'velocity uses recent samples');
equal(scrollVelocity([{time: 10, position: 0.1}]), 0, 'a single sample has zero velocity');
equal(projectPosition(0.4, 0, 0, 2), 0, 'a slow short pull returns');
equal(projectPosition(0.4, 0.002, 0, 2), 1, 'velocity projects a short flick onto the article');
equal(projectPosition(0.6, -0.002, 1, 2), 0, 'release projects back to the definition');
equal(projectPosition(0.8, 1, 0, 5), 1, 'projection advances at most one card');
equal(touchReleaseTarget(0.24, 0, 0), 0, 'short touch returns to definition');
equal(touchReleaseTarget(0.25, 0, 0), 1, 'quarter slide selects Wikipedia');
equal(touchReleaseTarget(0.76, 0, 1), 1, 'short touch returns to Wikipedia');
equal(touchReleaseTarget(0.75, 0, 1), 0, 'quarter slide selects definition');
equal(touchReleaseTarget(0.1, 0.002, 0), 1, 'short forward flick selects Wikipedia');
equal(touchReleaseTarget(0.9, -0.002, 1), 0, 'short backward flick selects definition');
equal(touchReleaseTarget(0.4, -0.002, 0), 0, 'releasing after a reversal returns to definition');
equal(touchReleaseTarget(0.6, 0.002, 1), 1, 'releasing after a reversal returns to Wikipedia');
print(`carousel motion: ${checks} checks passed`);
