import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    checkClockPill,
    compactHighlight,
    compactHighlightFits,
    expectedTopBarHeights,
    log,
    paintFrame,
    poll,
    probeScale,
    shot,
} from '../common.js';

async function topBarGaps(ext, check) {
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const greeter = Main.sessionMode.currentMode === 'gdm';
    const restoreScale = requested !== 1 && !greeter
        ? await probeScale(check, requested, false, Number.isInteger(requested) && requested > 1 ? 2 : null) : null;
    try {
        await measureTopBarGaps(check);
        const button = Main.panel.statusArea.dateMenu;
        const clock = ext.stateObj._features.get('clock-left')?._clockBox ?? button._clockDisplay;
        checkClockPill('topBarGaps', button, clock, check);
    } finally {
        await restoreScale?.();
        await paintFrame();
    }
}

async function measureTopBarGaps(check) {
    // Adjacent highlights are separated by their side borders. The visual edge inset is 24dp.
    await paintFrame();
    const expected = expectedTopBarHeights();
    const {scale, inset} = expected;
    const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
    const items = Main.panel._rightBox.get_children()
        // The login accessibility button sits in the box itself, without a container.
        .map(actor => actor.has_style_class_name?.('panel-button') ? actor : actor.get_first_child?.() ?? actor)
        .filter(button => button?.visible && button.mapped && button.width > 0 && button.has_style_class_name?.('panel-button'))
        .map(button => {
            const node = button.get_theme_node();
            const [x] = button.get_transformed_position();
            const left = node.get_border_width(St.Side.LEFT), right = node.get_border_width(St.Side.RIGHT);
            const compact = button.has_style_class_name('chromeos-compact-button') &&
                !button.has_style_class_name('axb35-power-indicator');
            return {name: button.constructor.name, classes: button.get_style_class_name(),
                highlight: compact ? compactHighlight(button, expected) : null,
                x1: Math.round(x + left), x2: Math.round(x + button.width - right),
            };
        })
        .sort((a, b) => a.x1 - b.x1);
    log(`topBarGaps: ${JSON.stringify(items)}`);
    // The login screen can show Quick Settings alone; the user session has one-icon buttons.
    const user = Main.sessionMode.currentMode === 'user';
    check('topBarGaps: right side has buttons', items.length > (user ? 1 : 0), {count: items.length});
    const compact = items.filter(item => item.highlight);
    check('topBarGaps: one-icon highlights scale in height and fit their content',
        (compact.length > 0 || !user) && compact.every(({highlight}) => compactHighlightFits(highlight)), compact);
    const gaps = items.slice(1).map((item, index) => ({after: items[index].name, gap: item.x1 - items[index].x2}));
    check('topBarGaps: neighboring highlights are separated by their side borders',
        gaps.every(({gap}) => gap === 2 * inset), gaps);
    const monitor = Main.layoutManager.primaryMonitor;
    const edge = rtl ? items[0].x1 - monitor.x : monitor.x + monitor.width - items.at(-1).x2;
    check('topBarGaps: end highlight 24dp from the screen edge', edge === 24 * scale, {edge});
}

async function panelOverflow(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const feature = ext.stateObj._features.get('panel-overflow');
    if (!feature) {
        log('panel-overflow: SKIP feature disabled');
        return;
    }
    const panel = Main.panel;
    const direction = panel.get_text_direction();
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const lightBarClass = 'chromeos-status-bar-light';
    const savedBarInk = panel.has_style_class_name(lightBarClass);
    const setBarInk = light => {
        if (light)
            panel.add_style_class_name(lightBarClass);
        else
            panel.remove_style_class_name(lightBarClass);
    };
    const ink = actor => actor.get_theme_node().get_foreground_color();
    const fixtures = [];
    const until = async (name, predicate) => check(`panel-overflow: ${name}`, await poll(predicate, 3000, 25));
    try {
        for (let i = 0; i < 2; i++) {
            const button = new PanelMenu.Button(0.5, `Overflow fixture ${i + 1}`);
            const contents = new St.BoxLayout();
            contents.add_accessible_state(Atk.StateType.HORIZONTAL);
            // The bar can still have the width of the last step's display scale, so be wider than any scale makes it.
            contents.add_child(new St.Label({text: `Overflow fixture ${i + 1}`, width: 4 * panel.width}));
            contents.add_child(new St.Icon({icon_name: 'preferences-system-symbolic', style_class: 'system-status-icon'}));
            button.add_child(contents);
            button.menu.addMenuItem(new PopupMenu.PopupMenuItem('Fixture action'));
            fixtures.push(button);
            panel.addToStatusArea(`andromeda-overflow-probe-${i}`, button);
        }
        for (const rtl of [false, true]) {
            const label = rtl ? 'RTL' : 'LTR';
            panel.set_text_direction(rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
            panel.queue_relayout();
            // The hidden list may be identical in both directions. Its presence
            // alone cannot tell us that the RTL allocation has happened yet.
            await paintFrame();
            await until(`${label} whole items hide`, () => fixtures.every(button =>
                feature._hidden.includes(button.container) && button.container.opacity === 0 && !button.reactive) &&
                feature._dots.container.visible && !feature._syncLater);
            check(`panel-overflow: ${label} Quick Settings stays`,
                !feature._hidden.includes(panel.statusArea.quickSettings.container));
            const dots = feature._dots.container.allocation;
            const dotCenter = (dots.x1 + dots.x2) / 2;
            check(`panel-overflow: ${label} hidden sources allocated at dots`, fixtures.every(button => {
                const rect = button.container.allocation;
                return button.has_allocation() && Math.abs((rect.x1 + rect.x2) / 2 - dotCenter) < 1;
            }));
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const edge = panel._rightBox.allocation.x1 + (rtl ? dots.x2 : dots.x1);
            const left = panel._leftBox.allocation;
            check(`panel-overflow: ${label} workspace gap`, rtl ? edge <= left.x1 - 16 * scale + 1 :
                edge >= left.x2 + 16 * scale - 1);
            feature._dots.menu.open({animate: false});
            await until(`${label} clone targets open`, () => feature._dots.menu.actor.mapped &&
                feature._targets.length === feature._hidden.length && feature._targets.every(({item, button}) =>
                button.mapped && Math.abs(button.height - 40 * scale) < 1 &&
                Math.abs(button.width - Math.max(40 * scale, Math.min(280 * scale,
                    item.get_preferred_width(-1)[1]))) < 1 &&
                button.get_child().get_first_child() instanceof Clutter.Clone));
            await shot(`panel-overflow-${label.toLowerCase()}`, feature._dots.menu.actor, 80);
            const target = feature._targets.find(({item}) => item === fixtures[0].container);
            feature._key(target.item, {get_key_symbol: () => Clutter.KEY_Return});
            await until(`${label} keyboard opens item menu`, () => fixtures[0].menu.isOpen &&
                fixtures[0].menu.actor.contains(global.stage.key_focus) && !feature._dots.menu.isOpen);
            fixtures[0].menu.close({animate: false});
            await until(`${label} focus returns to dots`, () => global.stage.key_focus === feature._dots);
        }
        const [label, icon] = fixtures[0].get_first_child().get_children();
        const menu = feature._dots.menu;
        for (const light of [false, true]) {
            const scheme = light ? 'light' : 'dark';
            desktop.set_string('color-scheme', `prefer-${scheme}`);
            // The first switch to a style builds its palette, which takes seconds on a busy machine.
            check(`panel-overflow: ${scheme} popup style ready`, await poll(() => isLightShell() === light &&
                Main.uiGroup.has_style_class_name('andromeda-menus-light') === wantsLightClass(), 12000, 25));
            menu.open({animate: false});
            await paintFrame();
            for (const lightBar of [false, true]) {
                setBarInk(lightBar);
                const popupInk = ink(menu.box).to_string();
                const labelInk = ink(label).to_string();
                const iconInk = ink(icon).to_string();
                check(`panel-overflow: ${scheme} popup ink with ${lightBar ? 'black' : 'white'} bar ink`,
                    menu.actor.mapped && feature._hidden.includes(fixtures[0].container) &&
                    ink(menu.box).red < 128 === light && labelInk === popupInk && iconInk === popupInk, {popupInk, labelInk, iconInk});
            }
            menu.close({animate: false});
        }
        label.width = 16;
        fixtures[1].hide();
        panel._rightBox.set_child_below_sibling(fixtures[0].container, panel.statusArea.quickSettings.container);
        await until('shorter items return to the bar', () => !feature._hidden.includes(fixtures[0].container) &&
            fixtures[0].container.opacity === 255 && fixtures[0].reactive);
        for (const lightBar of [false, true]) {
            setBarInk(lightBar);
            const channel = lightBar ? 0 : 255;
            const colors = [ink(label), ink(icon)];
            check(`panel-overflow: restored label and icon use ${lightBar ? 'black' : 'white'} bar ink`,
                !fixtures[0].container.has_style_class_name('andromeda-overflow-source') &&
                colors.every(({red, green, blue, alpha}) =>
                    red === channel && green === channel && blue === channel && alpha === 255),
                colors.map(color => color.to_string()));
        }
    } finally {
        feature._dots.menu.close({animate: false});
        for (const fixture of fixtures)
            fixture.destroy();
        if (savedScheme)
            desktop.set_value('color-scheme', savedScheme);
        else
            desktop.reset('color-scheme');
        setBarInk(savedBarInk);
        panel.set_text_direction(direction);
        panel.queue_relayout();
        await poll(() => !feature._syncLater, 1000, 25);
    }
}

export {panelOverflow, topBarGaps};
