import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {loadSettings} from '../tips/session.js';
import {NEWEST_RELEASE, updateReleases} from '../tips/model.js';
import {createTipsWindow, installTipsStyle} from '../tips/window.js';

const [theme, view, output, settingsRoot] = ARGV;
if (GLib.getenv('GDK_BACKEND') !== 'broadway' || GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('Run this helper through tools/tips-shots.sh');
const width = 860;
const height = 768;
const extensionDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const app = new Adw.Application({application_id: 'org.gnome.Andromeda.Tips.Shot', flags: Gio.ApplicationFlags.NON_UNIQUE});
let status = 1;

function* widgets(parent) {
    yield parent;
    for (let child = parent.get_first_child(); child; child = child.get_next_sibling())
        yield* widgets(child);
}

function checkWindow({window, showTip, showPage}, settings) {
    const nav = window.content;
    const home = nav.visible_page;
    const entry = [...widgets(home)].find(widget => widget instanceof Gtk.SearchEntry);
    const row = title => [...widgets(home)].find(widget => widget instanceof Adw.ActionRow && widget.title === title);
    const assert = (value, message) => { if (!value) throw new Error(message); };
    assert(home.tag === 'home' && ['detail', 'new', 'shortcuts'].every(tag => nav.find_page(tag)), 'Tips page tags');
    settings.set_boolean('clipboard-enabled', false);
    assert(!row('Clipboard history').visible, 'Turning off Clipboard hides its tip');
    showTip('clipboard');
    assert(nav.visible_page === home, 'A hidden tip cannot be opened directly');
    settings.set_boolean('clipboard-enabled', true);
    assert(row('Clipboard history').visible, 'Turning on Clipboard restores its tip');
    entry.text = 'without DRAGGING';
    assert(row('Snap windows to quarters').visible && !row('Clipboard history').visible, 'Home search filters live rows');
    entry.text = 'no matching tip';
    assert([...widgets(home)].some(widget => widget instanceof Adw.StatusPage && widget.visible), 'Home shows an empty result');
    entry.text = '';

    const nudges = window.lookup_action('tips-nudges');
    settings.set_boolean('tips-nudges', false);
    assert(!nudges.get_state().get_boolean(), 'The menu reflects external settings changes');
    nudges.activate(null);
    assert(settings.get_boolean('tips-nudges'), 'The menu toggles the shared setting');
    showPage('new');
    assert(nav.visible_page.tag === 'new' && settings.get_string('tips-seen-version') === NEWEST_RELEASE.version,
        'Opening What’s new marks the newest release seen');
    settings.reset('tips-seen-version');
    showPage('shortcuts');
    const shortcuts = [...widgets(nav.visible_page)];
    const search = shortcuts.find(widget => widget instanceof Gtk.SearchEntry);
    search.text = 'clipboard history';
    const matching = shortcuts.filter(widget => widget instanceof Adw.ActionRow && widget.visible);
    assert(matching.length === 1 && matching[0].title === 'Clipboard history', 'Keyboard shortcut search filters rows');
    showPage('home');
    print('PASS: Tips window navigation, live settings and search');
}

app.connect('startup', () => {
    Adw.StyleManager.get_default().color_scheme = theme === 'dark' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
    Gtk.Settings.get_default().gtk_enable_animations = false;
    installTipsStyle(Gdk.Display.get_default());
});
app.connect('activate', () => {
    // Isolated Gio.Settings memory backend and a Shell service stand-in keep the shots reproducible.
    const settings = loadSettings(Gio.File.new_for_path(settingsRoot));
    settings.set_boolean('drawer-web-suggestions', true);
    settings.set_boolean('rambler-enabled', false);
    settings.set_strv('tips-used', ['glint', 'web-suggestions']);
    const session = {available: true, start() {}, refresh() {}, close() {}};
    const tips = createTipsWindow(app, {extensionDir, settings, session, height});
    const {window, showTip, showPage} = tips;
    if (view === 'home' && theme === 'light')
        checkWindow(tips, settings);
    if (view === 'detail' || ['dictation', 'time-to-leave'].includes(view)) {
        showTip(view === 'detail' ? 'glint' : view);
    } else if (view === 'update') {
        // A fictional update carries a newer release and extra notes for the installed version.
        const addedItem = {title: 'One more change for this version'};
        const releases = updateReleases({schema: 1, target: 'a'.repeat(40), releases: [
            {version: 'nightly-12312099', date: 'December 31, 2099', items: NEWEST_RELEASE.items},
            {...NEWEST_RELEASE, items: [...NEWEST_RELEASE.items, addedItem]},
        ]});
        if (releases?.length !== 2 || releases[1].items.length !== 1 || releases[1].items[0] !== addedItem)
            throw new Error('Update notes keep new items from the installed version alongside newer releases');
        tips.showWhatsNew(releases);
        if (window.content.visible_page.tag !== 'new' || settings.get_string('tips-seen-version'))
            throw new Error('Update notes open What’s new without marking a release seen');
    } else if (view !== 'home') {
        showPage(view);
    }

    const paintable = new Gtk.WidgetPaintable({widget: window});
    window.present();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        if (!window.get_mapped() || !window.get_width() || !window.get_height())
            return GLib.SOURCE_CONTINUE;
        const snapshot = new Gtk.Snapshot();
        paintable.snapshot(snapshot, window.get_width(), window.get_height());
        const node = snapshot.to_node();
        if (!node)
            return GLib.SOURCE_CONTINUE;
        const renderer = new Gsk.CairoRenderer();
        try {
            if (window.get_width() !== width || window.get_height() !== height)
                throw new Error(`Unexpected window size: ${window.get_width()}×${window.get_height()}`);
            renderer.realize_for_display(window.get_display());
            const bounds = new Graphene.Rect().init(0, 0, width, height);
            const texture = renderer.render_texture(node, bounds);
            if (!texture.save_to_png(output))
                throw new Error(`Cannot save ${output}`);
            print(`PASS: ${output} ${texture.get_width()}×${texture.get_height()}`);
            status = 0;
        } finally {
            if (renderer.is_realized())
                renderer.unrealize();
            window.close();
            app.quit();
        }
        return GLib.SOURCE_REMOVE;
    });
});
app.run([]);
System.exit(status);
