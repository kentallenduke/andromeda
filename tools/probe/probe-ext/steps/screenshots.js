import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {checkSoftShadow, log, paintFrame, poll, shot, wait} from '../common.js';

// PROBE_MODE=shots: open each surface, save a PNG, skip the lifecycle checks.
async function shots(qs, find, check) {
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    qs.open({animate: false});
    await wait(800);
    await checkSoftShadow('qs', qs.box, check);
    await shot('qs-panel', qs._boxPointer);
    const power = walk(qs._grid).find(a => a.has_style_class_name?.('andromeda-qs-power'));
    if (power) {
        power.emit('clicked', 1);
        await wait(500);
        await checkSoftShadow('power-menu', Main.extensionManager.lookup('andromeda@kent')
            .stateObj._features.get('quick-settings')._powerMenu.box, check, 40);
        await shot('qs-power-menu', qs._boxPointer);
        power.emit('clicked', 1);
        await wait(300);
    }
    for (const [name, type] of [['qs-wifi', 'NMWirelessToggle'],
        ['qs-bluetooth', 'BluetoothToggle'], ['qs-audio', 'OutputStreamSlider'],
        ['qs-active-apps', 'BackgroundAppsToggle']]) {
        const item = find(qs._grid, type);
        if (!item) {
            log(`shot: ${name} SKIP unavailable in headless session`);
            continue;
        }
        item.menu.open();
        await wait(800);
        await shot(name, qs._boxPointer);
        item.menu.close();
        await wait(800);
    }
    qs.close({animate: false});
    const date = Main.panel.statusArea.dateMenu.menu;
    date.open({animate: false});
    await wait(800);
    await checkSoftShadow('calendar', date.box, check);
    await shot('calendar', date._boxPointer);
    // A flat light backdrop shows any step where the shadow's tail ends.
    const backdrop = new St.Widget({style: 'background-color: #f0efeb;',
        width: global.stage.width, height: global.stage.height});
    global.window_group.add_child(backdrop);
    await wait(200);
    await shot('calendar-shadow-light', date._boxPointer, 160);
    backdrop.destroy();
    const panel = walk(date.box).find(a => a.has_style_class_name?.('chromeos-calendar-panel'));
    const columns = panel?.get_children() ?? [];
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    check('spec05: fixed-672x340-sheet-and-columns', date.isOpen &&
        Math.abs(date.box.width / scale - 672) <= 1 && Math.abs(date.box.height / scale - 340) <= 1 &&
        panel?.orientation === Clutter.Orientation.HORIZONTAL && columns.length === 3 &&
        ['chromeos-calendar-month', 'chromeos-calendar-column-divider',
            'chromeos-calendar-details'].every((name, i) => columns[i].has_style_class_name(name)) &&
        Math.abs(columns[0].width / scale - 332) <= 1 && Math.abs(columns[2].width / scale - 315) <= 1);
    const views = columns[2]?.get_children() ?? [];
    check('spec05: day-view-on-open', views.length === 3 && views[0].visible &&
        !views[1].visible && !views[2].visible);
    date.close({animate: false});
}

async function setupShots(ext, check) {
    const {SetupDialog} = await import(`${ext.dir.get_uri()}/setup/setupDialog.js`);
    const {parsePretend} = await import(`${ext.dir.get_uri()}/lib/compatibility.js`);
    const settings = ext.stateObj.getSettings();
    const gate = {settings, path: ext.path, dryRun: true, saveState() {}, cancel() {}, restart() {}};
    for (const dark of [false, true]) {
        const dialog = new SetupDialog({stage: 'new', choices: ''}, gate,
            parsePretend(GLib.getenv('ANDROMEDA_PRETEND') ?? ''));
        try {
            const card = dialog.dialogLayout._dialog;
            if (dark)
                card.add_style_class_name('andromeda-setup-dark');
            else
                card.remove_style_class_name('andromeda-setup-dark');
            dialog.open();
            check('setup shots: dialog opens', await poll(() => dialog.mapped));
            // The first page is shot right after open(): wait for ModalDialog's fade-in, or it is blank.
            check('setup shots: dialog fade-in ends', await poll(() => dialog.opacity === 255));
            await dialog._checksPending;
            for (const page of ['welcome', 'check', ...dialog._dotPages.slice(1), 'ready', 'applying', 'done', 'failed']) {
                if (page === 'done')
                    dialog._result = {items: [], installed: new Set(['login', 'plymouth'])};
                if (page === 'failed')
                    dialog._failure = {what: 'The boot animation', message: 'The initramfs could not be rebuilt.'};
                dialog._showPage(page);
                if (page === 'applying') {
                    dialog._meter.progress = 0.64;
                    dialog._stepLabel.text = 'Setting up the boot animation';
                    dialog._stepCount.text = '3 of 4';
                }
                await paintFrame();
                await shot(`setup-${page}-${dark ? 'dark' : 'light'}`, card, 0);
                if (page === 'dictation') {
                    const noThanks = global.stage.key_focus;
                    check('setup shots: Dictation focuses No thanks', noThanks?.label === 'No thanks');
                    if (noThanks?.label === 'No thanks')
                        noThanks.emit('clicked', 1);
                }
            }
        } finally {
            dialog.popModal();
            dialog.destroy();
        }
    }
}

export {setupShots, shots};
