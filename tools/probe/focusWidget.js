import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Spec 54 Rev 9: the Focus widget at 2×2 and 4×2 in its four states. Uses only the probe's
// isolated settings profile; the caller restores the Focus keys afterwards.
export async function focusWidgetProbe(ext, check, {paintFrame, poll, shot, mode, wait}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const focus = await ext.stateObj.featureReady('focus');
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
    const board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 736 * s, height: 252 * s,
        style: 'background-color: #4b45e2; border-radius: 16px;'});
    board.add_accessible_state(Atk.StateType.HORIZONTAL);
    Main.uiGroup.add_child(board);
    board.set_position(Math.round(area.x + (area.width - board.width) / 2), Math.round(area.y + 40 * s));
    const put = (w, x, width) => {
        const actor = widgetDefinition('focus').create({config: {}, extension: ext.stateObj, noteItem: {w, h: 2}});
        actor.set_position(x * s, 16 * s);
        actor.set_size(width * s, 220 * s);
        board.add_child(actor);
        return actor;
    };
    const clock = focus.now;
    // start() and close() defer the popup close to an idle; let it land before the clock jumps, or it
    // arrives during the ending moment, reads as the user dismissing it and finishes the session.
    const closePopup = async () => {
        focus._panel.menu.close({animate: false});
        await poll(() => !focus._panel.menu.isOpen && !focus._panel.menu.actor.visible);
        await wait(100);
    };
    try {
        const square = put(2, 16, 220);
        const wide = put(4, 264, 456);
        const settle = async name => {
            await paintFrame();
            await paintFrame();
            await wait(300);
            check(`Focus widget: ${name} allocated`, square.has_allocation() && wide.has_allocation() &&
                square.width > 0 && wide.width > 0);
            check(`Focus widget: ${name} layout shown`, square._state === name &&
                wide._state === square._state, {square: square._state, wide: wide._state, model: focus.model.state});
            if (mode === 'shots')
                await shot(`focus-widget-${name}`, board, 0);
        };
        focus.finish();
        focus.setPomodoro(false);
        await settle('ready');
        focus.setPomodoro(true);
        focus.start();
        await closePopup();
        await settle('running');
        const roundEnd = focus.model.endTime;
        focus.now = focus.model.clock = () => roundEnd;
        focus._tick();
        // The transition popup opens from an idle after focus.transition is set; close it only once it is open.
        check('Focus widget: break transition popup opens', await poll(() => focus.transition && focus._panel.menu.isOpen));
        await closePopup();
        await settle('break');
        focus.now = focus.model.clock = clock;
        focus.finish();
        focus.setPomodoro(false);
        focus.start();
        await closePopup();
        const end = focus.model.endTime;
        focus.now = focus.model.clock = () => end;
        focus._tick();
        // Closing the ending popup resets the session, so leave it open (top right, clear of the board).
        check('Focus widget: session reaches the ending moment', await poll(() => focus.model.state === 'ending'));
        await settle('ending');
    } finally {
        focus.now = focus.model.clock = clock;
        focus.finish();
        board.destroy();
    }
}
