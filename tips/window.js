import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';
import {TIPS} from '../lib/tipsCatalog.js';
import {RELEASES} from '../lib/whatsNew.js';
import {createArt} from './art.js';
import {FEATURE_KEYS, isNewTip, matchesSearch, NEWEST_RELEASE, pagerNeighbors,
    releaseHistoryText, releaseShortName, shortcutSubtitle, shouldMarkReleaseSeen, STARTER_TIPS, tipDetail, visibleTips} from './model.js';
import {createShortcutReader} from './session.js';

export function installTipsStyle(display) {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(`
.tips-hero { border-radius: 24px; padding: 8px 28px 8px 8px;
  background: color-mix(in srgb, var(--accent-bg-color) 14%, var(--window-bg-color)); }
.tips-card { border-radius: 18px; padding: 10px 16px 10px 10px; }
.tips-new { font-size: 9pt; font-weight: 700; padding: 1px 7px; border-radius: 99px;
  background: var(--accent-bg-color); color: var(--accent-fg-color); }
.tips-done { color: var(--success-color); }
.tips-art { border-radius: 14px; }
.tips-detail-art { border-radius: 28px; }
.tips-icon-tile { background: color-mix(in srgb, var(--accent-bg-color) 14%, var(--window-bg-color));
  color: var(--accent-color); }
.tips-step-num { min-width: 26px; min-height: 26px; border-radius: 99px; font-weight: 700;
  background: color-mix(in srgb, var(--accent-bg-color) 18%, transparent); color: var(--accent-color); }
.tips-pager button { padding: 6px 14px; }
`);
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

function withClasses(widget, ...classes) {
    classes.forEach(name => widget.add_css_class(name));
    return widget;
}

function label(text, classes = [], props = {}) {
    return withClasses(new Gtk.Label({label: text, xalign: 0, wrap: true, ...props}), ...classes);
}

function button(text, onClick, ...classes) {
    const widget = withClasses(new Gtk.Button({label: text}), ...classes);
    widget.connect('clicked', onClick);
    return widget;
}

function column(spacing, props = {}) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing, ...props});
}

function pageBox(spacing, top = 6, bottom = 24) {
    return column(spacing, {margin_top: top, margin_bottom: bottom, margin_start: 18, margin_end: 18});
}

function toolbar(box) {
    const clamp = new Adw.Clamp({maximum_size: 760, child: box});
    const scroll = new Gtk.ScrolledWindow({child: clamp, hscrollbar_policy: Gtk.PolicyType.NEVER});
    const view = new Adw.ToolbarView({content: scroll});
    const header = new Adw.HeaderBar();
    view.add_top_bar(header);
    return {view, header};
}

function searchablePage(tag, title, box, filter, menu = null) {
    const {view, header} = toolbar(box);
    const page = new Adw.NavigationPage({tag, title, child: view});
    const toggle = new Gtk.ToggleButton({icon_name: 'system-search-symbolic', tooltip_text: 'Search'});
    header.pack_start(toggle);
    if (menu)
        header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic', menu_model: menu, tooltip_text: 'Menu'}));
    const entry = new Gtk.SearchEntry({hexpand: true});
    const search = new Gtk.SearchBar({child: entry});
    toggle.bind_property('active', search, 'search-mode-enabled',
        GObject.BindingFlags.BIDIRECTIONAL | GObject.BindingFlags.SYNC_CREATE);
    search.connect_entry(entry);
    search.set_key_capture_widget(page);
    view.add_top_bar(search);
    entry.connect('changed', () => filter(entry.text));
    return page;
}

// Catalog text is plain. GJS doesn't apply constructor properties in the order given, so the text is set
// after use_markup, or "Lock & Login" is parsed as markup and the row shows nothing.
function textRow(RowType, {title, subtitle = '', ...props}) {
    const row = new RowType({use_markup: false, ...props});
    row.title = title;
    row.subtitle = subtitle;
    return row;
}

function shortcutWidget(read) {
    const widget = new Gtk.ShortcutLabel({disabled_text: 'Not set', valign: Gtk.Align.CENTER});
    return {widget, update: () => {
        const accelerator = read();
        widget.accelerator = accelerator;
        if (accelerator)
            widget.remove_css_class('dim-label');
        else
            widget.add_css_class('dim-label');
    }};
}

function iconFor(extensionDir, name, size) {
    const file = extensionDir.resolve_relative_path(`icons/${name}.svg`);
    return file.query_exists(null) ? new Gtk.Image({gicon: Gio.FileIcon.new(file), pixel_size: size}) :
        new Gtk.Image({icon_name: name, pixel_size: size});
}

function homePage({art, icon, readShortcut, settings, showTip, showPage, showWhatsNew, menu}) {
    const box = pageBox(14);
    const hero = withClasses(new Gtk.Box({spacing: 20}), 'tips-hero');
    const text = column(6, {valign: Gtk.Align.CENTER, hexpand: true});
    text.append(label('Welcome to Andromeda', ['title-1']));
    text.append(label('Get to know your desktop with these tips and tricks.', ['dim-label']));
    const links = new Gtk.Box({spacing: 8, margin_top: 10});
    links.append(button(`What’s new in ${releaseShortName(NEWEST_RELEASE.version)}`, () => showWhatsNew(),
        'pill', 'suggested-action'));
    links.append(button('Keyboard shortcuts', () => showPage('shortcuts'), 'pill'));
    text.append(links);
    hero.append(text);
    box.append(hero);

    const sectionTitle = title => label(title, ['heading'], {margin_top: 8, margin_start: 4});
    const starterTitle = sectionTitle('Get started');
    const grid = new Gtk.Grid({column_spacing: 12, row_spacing: 12, column_homogeneous: true});
    box.append(starterTitle);
    box.append(grid);
    const moreTitle = sectionTitle('More tips');
    const list = withClasses(new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE}), 'boxed-list');
    box.append(moreTitle);
    box.append(list);
    const empty = new Adw.StatusPage({title: 'No tips found', icon_name: 'system-search-symbolic'});
    box.append(empty);

    const cards = STARTER_TIPS.map((tip, index) => {
        const card = withClasses(new Gtk.Button({hexpand: true}), 'card', 'tips-card');
        card.connect('clicked', () => showTip(tip.id));
        const row = new Gtk.Box({spacing: 14});
        row.append(art(tip.scene, 84, 'tips-art'));
        const details = column(3, {valign: Gtk.Align.CENTER, hexpand: true});
        const head = new Gtk.Box({spacing: 8});
        head.append(label(tip.title, ['heading']));
        const done = withClasses(new Gtk.Image({icon_name: 'object-select-symbolic', pixel_size: 14}), 'tips-done');
        done.update_property([Gtk.AccessibleProperty.LABEL], [new GObject.Value(GObject.TYPE_STRING, 'Used')]);
        head.append(done);
        details.append(head);
        details.append(label(tip.summary, ['dim-label', 'caption'], {lines: 2, ellipsize: Pango.EllipsizeMode.END,
            max_width_chars: 30}));
        row.append(details);
        card.set_child(row);
        grid.attach(card, index % 2, Math.floor(index / 2), 1, 1);
        return {tip, card, done, layout: grid.get_layout_manager().get_layout_child(card)};
    });
    const rows = TIPS.slice(STARTER_TIPS.length).map(tip => {
        const row = textRow(Adw.ActionRow, {title: tip.title, subtitle: tip.summary, activatable: true});
        row.add_prefix(icon(tip.icon, 20));
        const badge = label('New', ['tips-new'], {valign: Gtk.Align.CENTER, wrap: false});
        row.add_suffix(badge);
        const read = readShortcut(tip.shortcut);
        const shortcut = read && shortcutWidget(read);
        if (shortcut)
            row.add_suffix(shortcut.widget);
        row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        row.connect('activated', () => showTip(tip.id));
        list.append(row);
        return {tip, row, badge, shortcut};
    });
    let query = '';
    const update = () => {
        const visible = visibleTips(settings, query);
        const used = settings.get_strv('tips-used');
        const seen = settings.get_string('tips-seen-version');
        let cardCount = 0;
        for (const {tip, card, done, layout} of cards) {
            card.visible = visible.includes(tip);
            if (card.visible) {
                layout.column = cardCount % 2;
                layout.row = Math.floor(cardCount / 2);
                cardCount++;
            }
            done.visible = used.includes(tip.id);
        }
        for (const {tip, row, badge, shortcut} of rows) {
            row.visible = visible.includes(tip);
            badge.visible = isNewTip(tip, seen);
            shortcut?.update();
        }
        hero.visible = !query.trim();
        grid.visible = starterTitle.visible = cardCount > 0;
        list.visible = moreTitle.visible = visible.length > cardCount;
        empty.visible = visible.length === 0;
    };
    const page = searchablePage('home', 'Explore', box, text => {
        query = text;
        update();
    }, menu);
    hero.prepend(art('welcome', 168, 'tips-art', page));
    return {page, update};
}

function pagerButton(pager, previous, showTip) {
    const align = previous ? Gtk.Align.START : Gtk.Align.END;
    const glyph = new Gtk.Image({icon_name: previous ? 'go-previous-symbolic' : 'go-next-symbolic'});
    const text = column(0);
    const xalign = previous ? 0 : 1;
    text.append(label(previous ? 'Previous tip' : 'Next tip', ['caption', 'dim-label'], {xalign}));
    const title = label('', ['heading'], {xalign});
    text.append(title);
    const row = new Gtk.Box({spacing: 10});
    row.append(previous ? glyph : text);
    row.append(previous ? text : glyph);
    const widget = withClasses(new Gtk.Button({child: row, halign: align, hexpand: !previous}), 'flat');
    let neighbor;
    widget.connect('clicked', () => showTip(neighbor.id));
    pager.append(widget);
    return tip => {
        neighbor = tip;
        widget.visible = !!tip;
        title.label = tip?.title ?? '';
    };
}

function detailPage(tip, {art, icon, readShortcut, settings, session, showTip, openPrefs}) {
    const box = pageBox(16, 8, 18);
    const top = new Gtk.Box({spacing: 28});
    if (tip.scene) {
        top.append(art(tip.scene, 260, 'tips-detail-art'));
    } else {
        const tile = new Gtk.CenterBox({center_widget: icon(tip.icon, 96), width_request: 260, height_request: 260,
            halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
        top.append(withClasses(tile, 'tips-detail-art', 'tips-icon-tile'));
    }
    const col = column(8, {valign: Gtk.Align.CENTER, hexpand: true});
    const heading = new Gtk.Box({spacing: 8});
    heading.append(label(tip.title, ['title-1']));
    const beta = label('Beta', ['tips-new'], {valign: Gtk.Align.CENTER});
    heading.append(beta);
    col.append(heading);
    const body = label('', ['dim-label']);
    col.append(body);
    const actions = new Gtk.Box({spacing: 8, margin_top: 12});
    const tryIt = tip.tryIt && button('Try it', () => session.tryIt(tip.tryIt).catch(logError), 'pill', 'suggested-action');
    if (tryIt)
        actions.append(tryIt);
    const prefs = tip.prefsPage && button('', () => openPrefs(tip.prefsPage), 'pill');
    if (prefs)
        actions.append(prefs);
    col.append(actions);
    top.append(col);
    box.append(top);

    const inner = column(14, {margin_top: 18, margin_bottom: 18, margin_start: 18, margin_end: 18});
    inner.append(label('How it works', ['heading']));
    const steps = tip.steps.map((step, index) => {
        const row = new Gtk.Box({spacing: 14});
        row.append(label(String(index + 1), ['tips-step-num'], {xalign: 0.5, wrap: false, valign: Gtk.Align.START}));
        const text = label('', [], {hexpand: true, valign: Gtk.Align.CENTER});
        row.append(text);
        const read = readShortcut(step.shortcut);
        const shortcut = read && shortcutWidget(read);
        if (shortcut)
            row.append(shortcut.widget);
        inner.append(row);
        return {text, shortcut};
    });
    const card = withClasses(column(0, {margin_top: 6}), 'card');
    card.append(inner);
    box.append(card);

    const pager = withClasses(new Gtk.Box({spacing: 8, margin_top: 4}), 'tips-pager');
    const previous = pagerButton(pager, true, showTip);
    const next = pagerButton(pager, false, showTip);
    box.append(pager);

    const update = tips => {
        const state = tipDetail(tip, settings);
        beta.visible = state.experimental;
        body.label = state.body;
        if (tryIt)
            tryIt.visible = session.available;
        if (prefs) {
            prefs.label = state.settingsLabel;
            if (state.off)
                prefs.add_css_class('suggested-action');
            else
                prefs.remove_css_class('suggested-action');
        }
        actions.visible = !!(tryIt?.visible || prefs);
        steps.forEach(({text, shortcut}, index) => {
            text.label = state.steps[index].text;
            shortcut?.update();
        });
        const neighbors = pagerNeighbors(tips, tip.id);
        previous(neighbors.previous);
        next(neighbors.next);
        pager.visible = !!neighbors.next;
    };
    return {view: toolbar(box).view, update};
}

function whatsNewPage({art, icon, showTip, settings, openPrefs}) {
    const box = pageBox(18);
    const hero = withClasses(new Gtk.Box({spacing: 20}), 'tips-hero');
    const text = column(4, {valign: Gtk.Align.CENTER});
    const version = label('', ['title-1']);
    const status = label('', ['dim-label']);
    text.append(version);
    text.append(status);
    hero.append(text);
    box.append(hero);

    const groups = column(18);
    box.append(groups);
    const {view} = toolbar(box);
    const page = new Adw.NavigationPage({tag: 'new', title: 'What’s new', child: view});
    hero.prepend(art('welcome', 120, 'tips-art', page));
    const links = [];
    let currentReleases;
    const update = () => {
        const tips = visibleTips(settings);
        for (const {id, link} of links)
            link.visible = tips.some(tip => tip.id === id);
    };
    const setReleases = releases => {
        if (releases === currentReleases)
            return;
        currentReleases = releases;
        const [latest, ...older] = releases ?? RELEASES;
        version.label = latest.version;
        status.label = releases ? 'Available to install' : latest.date ? `Updated ${latest.date}` : '';
        status.visible = !!status.label;

        while (groups.get_first_child())
            groups.remove(groups.get_first_child());
        links.length = 0;
        const newest = new Adw.PreferencesGroup({title: releases ? 'New in this update' : 'New in this version'});
        for (const item of latest.items) {
            const row = textRow(Adw.ActionRow, {title: item.title, subtitle: item.subtitle});
            // Resolve icon names only within the installed icon catalog.
            if (item.icon && /^[a-zA-Z0-9_-]+$/.test(item.icon))
                row.add_prefix(icon(item.icon, 20));
            if (item.tip) {
                const link = button('See tip', () => showTip(item.tip));
                link.valign = Gtk.Align.CENTER;
                row.add_suffix(link);
                links.push({id: item.tip, link});
            }
            // An update's notes can name a setting this version doesn't have yet.
            if (item.prefs && !releases) {
                const open = button('Open Settings', () => openPrefs(item.prefs));
                open.valign = Gtk.Align.CENTER;
                row.add_suffix(open);
            }
            newest.add(row);
        }
        groups.append(newest);
        if (older.length) {
            const {title, rows} = releaseHistoryText(older, !!releases);
            const earlier = new Adw.PreferencesGroup({title});
            for (const {title, subtitle, items} of rows) {
                const row = textRow(Adw.ExpanderRow, {title, subtitle});
                for (const item of items)
                    row.add_row(textRow(Adw.ActionRow, {title: item.title, subtitle: item.subtitle}));
                earlier.add(row);
            }
            groups.append(earlier);
        }
        view.content.vadjustment.value = 0;
        update();
    };

    const markSeen = () => {
        if (!currentReleases && shouldMarkReleaseSeen(settings.get_string('tips-seen-version')))
            settings.set_string('tips-seen-version', NEWEST_RELEASE.version);
    };
    page.connect('showing', markSeen);
    setReleases(null);
    return {page, update, setReleases, markSeen};
}

function shortcutsPage({readShortcut, settings, openPrefs}) {
    const box = pageBox(18);
    const sections = SHORTCUT_GROUPS.flatMap(({title, rows}) => {
        const group = new Adw.PreferencesGroup({title});
        const entries = rows.flatMap(binding => {
            const read = readShortcut(binding);
            if (!read)
                return [];
            const row = textRow(Adw.ActionRow, {title: binding.title});
            const shortcut = shortcutWidget(read);
            row.add_suffix(shortcut.widget);
            group.add(row);
            return [{binding, row, shortcut}];
        });
        if (!entries.length)
            return [];
        box.append(group);
        return [{group, entries}];
    });
    const empty = new Adw.StatusPage({title: 'No shortcuts found', icon_name: 'system-search-symbolic'});
    box.append(empty);
    const change = button('Change shortcuts', () => openPrefs('keyboard'), 'pill');
    change.halign = Gtk.Align.START;
    box.append(change);
    let query = '';
    const update = () => {
        for (const {group, entries} of sections) {
            for (const {binding, row, shortcut} of entries) {
                row.subtitle = shortcutSubtitle(binding, settings);
                row.visible = matchesSearch(query, binding.title, row.subtitle);
                shortcut.update();
            }
            group.visible = entries.some(({row}) => row.visible);
        }
        empty.visible = !sections.some(({group}) => group.visible);
    };
    const page = searchablePage('shortcuts', 'Keyboard shortcuts', box, text => {
        query = text;
        update();
    });
    return {page, update};
}

export function createTipsWindow(application, {extensionDir, settings, session, height = 800}) {
    const nav = new Adw.NavigationView();
    const window = new Adw.ApplicationWindow({application, title: 'Explore', default_width: 860,
        default_height: height, content: nav});
    const signals = [];
    const watch = (object, signal, callback) => signals.push([object, object.connect(signal, callback)]);
    const art = createArt(window, watch);
    const icon = (name, size) => iconFor(extensionDir, name, size);
    let detail;
    let detailTip;

    const updateDetail = () => {
        if (!detail)
            return;
        const tips = visibleTips(settings);
        if (nav.visible_page === detailNav && !tips.includes(detailTip))
            nav.pop();
        detail.update(tips);
    };
    const updateShortcuts = () => {
        home.update();
        shortcuts.update();
        updateDetail();
    };
    const {readShortcut, localShortcutKeys} = createShortcutReader(settings,
        instance => watch(instance, 'changed', updateShortcuts));
    const showPage = tag => {
        const current = nav.visible_page;
        if (current.tag === tag)
            return;
        if (tag === 'home' || nav.get_previous_page(current)?.tag === tag) {
            nav.pop_to_tag(tag);
            return;
        }
        if (current.tag !== 'home')
            nav.pop_to_tag('home');
        nav.push_by_tag(tag);
    };
    const showWhatsNew = (releases = null) => {
        news.setReleases(releases);
        if (nav.visible_page === news.page)
            news.markSeen();
        else
            showPage('new');
    };
    const showTip = id => {
        const tips = visibleTips(settings);
        const tip = tips.find(candidate => candidate.id === id);
        if (!tip)
            return;
        if (tip !== detailTip) {
            detail = detailPage(tip, context);
            detailTip = tip;
            detailNav.title = tip.title;
            detailNav.child = detail.view;
        }
        detail.update(tips);
        if (nav.visible_page !== detailNav)
            nav.push_by_tag('detail');
        if (tip.tryIt)
            session.refresh();
    };
    const openPrefs = page => session.openPrefs(page).catch(logError);
    window.add_action(settings.create_action('tips-nudges'));
    const about = new Gio.SimpleAction({name: 'about'});
    about.connect('activate', () => openPrefs('about'));
    window.add_action(about);
    const menu = new Gio.Menu();
    menu.append('Show tips while I work', 'win.tips-nudges');
    menu.append('About Andromeda', 'win.about');

    const context = {art, icon, readShortcut, settings, session, showTip, showPage, showWhatsNew, openPrefs, menu};
    const detailNav = new Adw.NavigationPage({tag: 'detail'});
    const home = homePage(context);
    const news = whatsNewPage(context);
    const shortcuts = shortcutsPage(context);
    for (const page of [home.page, detailNav, news.page, shortcuts.page])
        nav.add(page);

    watch(settings, 'changed', (_settings, key) => {
        if (FEATURE_KEYS.has(key)) {
            home.update();
            news.update();
            updateDetail();
        } else if (key === 'tips-used' || key === 'tips-seen-version') {
            home.update();
        } else if (key === 'rambler-enabled' || key === 'glance-travel' || key === 'cursor-shake-enabled') {
            updateDetail();
        } else if (localShortcutKeys.has(key)) {
            updateShortcuts();
        }
        if (key === 'window-tiling-quarters')
            shortcuts.update();
    });
    window.connect('close-request', () => {
        session.close();
        for (const [object, id] of signals)
            object.disconnect(id);
        signals.length = 0;
        return false;
    });
    home.update();
    shortcuts.update();
    session.start(updateDetail);
    return {window, showTip, showPage, showWhatsNew};
}
