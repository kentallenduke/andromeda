import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export async function appWindowShape(ext, check, {featureReady, motionPreferenceSettled}) {
    const home = GLib.get_home_dir();
    const config = GLib.get_user_config_dir();
    const data = GLib.get_user_data_dir();
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile' &&
        GLib.path_get_basename(home).startsWith('probe-home.') &&
        config === `${home}/.config` && data === `${home}/.local/share`;
    check('app window shape: isolated HOME and settings backend', isolated);
    if (!isolated)
        return;

    const {WINDOW_FILE, RESTORE_FILE, gtk4WindowCss, gtk3WindowCss, restoreGlyphSvg} =
        await import(`file://${ext.path}/lib/appWindowShape.js`);
    const {GTK_FILE, GTK_BLOCK_START, GTK_BLOCK_END, readText} = await import(`file://${ext.path}/lib/appColors.js`);
    const read = path => readText(Gio.File.new_for_path(path));
    const stateFile = Gio.File.new_for_path(`${data}/andromeda/window-shape.json`);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const dark = iface.get_string('color-scheme') === 'prefer-dark' ||
        iface.get_string('gtk-theme').toLowerCase().includes('dark');
    const toolkits = [['gtk-4.0', gtk4WindowCss()], ['gtk-3.0', gtk3WindowCss(dark)]];
    const restoreSvg = restoreGlyphSvg();
    const colorImport = `@import url("${GTK_FILE}");`;
    const windowImport = `@import url("${WINDOW_FILE}");`;
    const block = shape => [GTK_BLOCK_START, colorImport, ...(shape ? [windowImport] : []), GTK_BLOCK_END].join('\n');
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const layoutKey = 'button-layout';
    const shapeKey = 'app-window-shape';
    const appsKey = 'dynamic-color-apps';
    const keys = [shapeKey, appsKey];
    const saved = keys.map(key => settings.get_user_value(key));
    // The probe's isolated keyfile starts with the schema default for this key.
    const original = wm.get_default_value(layoutKey).deep_unpack();
    const feature = await featureReady(ext, 'dynamic-color');
    const checkLayout = phase => {
        check(`app window shape: ${phase} keeps title bar buttons`,
            wm.get_string(layoutKey) === original && wm.get_user_value(layoutKey) === null);
        check(`app window shape: ${phase} leaves no layout journal`, !stateFile.query_exists(null));
    };
    const toggle = async (key, enabled) => {
        settings.set_boolean(key, enabled);
        await feature.whenIdle();
        checkLayout(`${key} ${enabled ? 'on' : 'off'}`);
    };
    const checkStylesheets = async phase => {
        for (const [toolkit, css] of toolkits) {
            check(`app window shape: ${phase} ${toolkit} stylesheet matches`,
                await read(`${config}/${toolkit}/${WINDOW_FILE}`) === css);
            check(`app window shape: ${phase} ${toolkit} restore glyph matches`,
                await read(`${config}/${toolkit}/${RESTORE_FILE}`) === restoreSvg);
            check(`app window shape: ${phase} ${toolkit} imports colors before windows`,
                (await read(`${config}/${toolkit}/gtk.css`))?.includes(block(true)));
        }
    };

    await feature.whenIdle();
    check('app window shape: on by default', keys.every(key => settings.get_boolean(key)));
    try {
        checkLayout('on by default');
        await checkStylesheets('on by default');

        await toggle(shapeKey, false);
        for (const [toolkit] of toolkits) {
            check(`app window shape: off removes ${toolkit} stylesheet`, await read(`${config}/${toolkit}/${WINDOW_FILE}`) === null);
            check(`app window shape: off removes ${toolkit} restore glyph`,
                await read(`${config}/${toolkit}/${RESTORE_FILE}`) === null);
            const css = await read(`${config}/${toolkit}/gtk.css`);
            check(`app window shape: off keeps the ${toolkit} colors import`,
                css?.includes(block(false)) && !css.includes(windowImport));
        }
        await toggle(shapeKey, true);
        await checkStylesheets('back on');

        await toggle(appsKey, false);
        for (const [toolkit] of toolkits) {
            check(`app window shape: Color apps off removes ${toolkit} stylesheet`,
                await read(`${config}/${toolkit}/${WINDOW_FILE}`) === null);
            check(`app window shape: Color apps off removes ${toolkit} restore glyph`,
                await read(`${config}/${toolkit}/${RESTORE_FILE}`) === null);
        }
    } finally {
        for (const [i, key] of keys.entries()) {
            if (saved[i])
                settings.set_value(key, saved[i]);
            else
                settings.reset(key);
        }
        await feature.whenIdle();
        await motionPreferenceSettled(ext);
    }
    checkLayout('after settings are restored');
}
