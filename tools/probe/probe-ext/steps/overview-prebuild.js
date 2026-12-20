import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {overviewPrebuildProbe} from '../overviewPrebuild.js';
import {desksRevisionSettled, out, paintFrame, poll, spawnTaskbarWindow, withDesksRevision} from '../common.js';

async function overviewPrebuild(ext, check) {
    const name = 'overviewPrebuild';
    await withDesksRevision(ext, check, name, async ({ui, count, show}) => {
        const overview = Main.overview;
        const display = ui._controls._workspacesDisplay;
        const tracker = overview._swipeTracker;
        const begin = () => tracker.emit('begin', Main.layoutManager.primaryIndex);
        const end = target => {
            tracker.emit('update', 0.75);
            tracker._reset();
            tracker.emit('end', 120, target);
        };
        const until = async (label, predicate) => {
            if (!await poll(predicate, 15000, 20))
                throw new Error(`${name}: timed out waiting for ${label}`);
        };
        const settled = () => desksRevisionSettled(ui) && ui._chrome.value === 1;
        const restackHandlers = () => overview._signalConnectionsByName['windows-restacked'].length;
        const scrollHandlers = () => overview._signalConnectionsByName['scroll-event'].length;

        await count(3);
        await show();
        await until('picker chrome', settled);
        const views = display._workspacesViews;
        const cards = [...ui._cards.keys()];
        const restacks = restackHandlers();
        const scrolls = scrollHandlers();
        begin();
        const kept = display._workspacesViews === views && cards.length >= 3 &&
            cards.every(card => ui._cards.has(card) && card.get_parent());
        const sameHandlers = restackHandlers() === restacks && scrollHandlers() === scrolls;
        end(1);
        check(`${name}: open swipe retains views and cards`, kept);
        check(`${name}: open swipe retains the stock signal counts`, sameHandlers);
        await until('canceled swipe chrome', settled);
        check(`${name}: canceled swipe keeps views and restores chrome and desk swipes`,
            display._workspacesViews === views && ui._chrome.value === 1 && display._swipeTracker.enabled);

        let hidden = 0, emptyOnHide = false;
        const hiddenId = overview.connect('hidden', () => {
            hidden++;
            emptyOnHide = display._workspacesViews.length === 0;
        });
        try {
            begin();
            end(0);
            await until('idle construction after swipe close', () => !overview.visible && ui._prebuilt && !ui._prebuildWarmup.pending);
            check(`${name}: closing swipe hides once, destroys the views and prebuilds again`,
                hidden === 1 && emptyOnHide && ui._prebuilt.views !== views && ui._prebuilt.views === display._workspacesViews);
        } finally {
            overview.disconnect(hiddenId);
        }

        await show();
        await until('reopened picker chrome', settled);
        const beforeEase = display._workspacesViews;
        const scroll = ui._scroll;
        scroll.ease(scroll.value === 0 ? 1 : 0, {duration: 250, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        const easing = scroll.get_transition('value') !== null;
        begin();
        const rebuilt = display._workspacesViews !== beforeEase;
        end(1);
        check(`${name}: a swipe during a desk ease rebuilds the views`, easing && rebuilt);
        await until('swipe after desk ease', settled);
    }, {nameActors: false});
    await overviewPrebuildProbe(ext, check, {withDesksRevision, poll, paintFrame, spawnTaskbarWindow, out});
}

export {overviewPrebuild};
