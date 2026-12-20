import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {bouncerKeyboardDevice, checkKeyboardMenuFocus, checkSoftShadow, log, poll, wait} from '../common.js';

// Spec 05 Rev 2: events scroll inside the same 672 x 340 sheet in every view.
async function calendarResize(ext, check) {
    const feature = ext.stateObj._features.get('calendar');
    if (!feature) {
        log('calendar-resize: SKIP feature disabled');
        return;
    }
    const menu = Main.panel.statusArea.dateMenu.menu;
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    await checkKeyboardMenuFocus(check, 'calendar', menu, bouncerKeyboardDevice());
    const source = feature._source;
    const getEvents = source.getEvents;
    const busy = new Date();
    busy.setDate(busy.getDate() === 15 ? 16 : 15);
    const quiet = new Date(busy);
    quiet.setDate(busy.getDate() + 1);
    let eventCount = 20;
    source.getEvents = (start, end) => start.getDate() !== busy.getDate() ? [] :
        Array.from({length: eventCount}, (_, index) => ({
            id: `probe-${index}`, summary: `Probe event ${index + 1}`,
            date: new Date(start.getTime() + (index + 1) * 3600000),
            end: new Date(start.getTime() + (index + 2) * 3600000),
        }));
    try {
        menu.open({animate: false});
        await wait(500);
        await checkSoftShadow('calendar', menu.box, check);
        const heights = [];
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (const day of [quiet, busy, quiet]) {
            feature._calendar.setDate(day, false);
            await wait(300);
            check(`spec05: selected-day-${day.getDate()}-rows`, feature._view === 'day' &&
                feature._events.get_n_children() === (day === busy ? eventCount : 1));
            if (day === busy)
                check('spec05: many-events-scroll-inside-sheet', feature._eventsScroll.vscrollbar_visible);
            heights.push(menu.box.height / scale);
        }
        log(`calendar-resize: heights=${heights.join(',')}`);
        check('spec05: same-height-with-few-and-many-events', heights.every(height => Math.abs(height - 340) <= 1));
        check('spec05: fixed-calendar-width', Math.abs(menu.box.width / scale - 672) <= 1);
        feature._calendar.setDate(busy, false);
        eventCount = 1;
        source.emit('changed');
        await wait(300);
        check('spec05: same-height-after-async-events', feature._events.get_n_children() === 1 &&
            Math.abs(menu.box.height / scale - 340) <= 1);
        feature._showView('weather');
        feature._showView('clocks');
        // The crossfade runs motionTime() since spec 33; poll for its end instead of a fixed wait.
        const crossfadeDone = () => feature._views.clocks.visible &&
            feature._views.clocks.opacity === 255 && !feature._views.day.visible && !feature._views.weather.visible &&
            Math.abs(menu.box.height / scale - 340) <= 1;
        check('spec05: interrupted-crossfade-finishes-in-clocks', await poll(crossfadeDone, 1500));
        const dayReady = () => feature._view === 'day' && feature._views.day.visible &&
            feature._views.day.opacity === 255 && !feature._views.weather.visible && !feature._views.clocks.visible;
        feature._calendar.setDate(quiet, false);
        check('spec05: date-selection-returns-to-day', await poll(dayReady, 1500));
        feature._showView('weather');
        menu.close({animate: false});
        menu.open({animate: false});
        check('spec05: reopening-resets-day-view', await poll(dayReady, 1500));
    } catch (error) {
        log(`calendar-resize: ERROR ${error.message}`);
    } finally {
        source.getEvents = getEvents;
        feature._calendar.setDate(new Date(), false);
        menu.close({animate: false});
        await wait(300);
    }
}

export {calendarResize};
