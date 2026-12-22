import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';

import {PreferencesPages} from '../prefsPages.js';
import {ASSISTANTS} from './assistants.js';
import {SETTINGS_INDEX, settingsDestination} from './settingsIndex.js';

export function fillLegacyPreferencesWindow(prefs, window) {
    const settings = prefs.getSettings();
    window.set_default_size(640, 760);
    window.search_enabled = true;
    const pages = new PreferencesPages({path: prefs.path, uuid: prefs.uuid,
        metadata: prefs.metadata, assistants: ASSISTANTS});
    const preferencesPages = pages.createPreferencesPages(settings);
    for (const page of preferencesPages)
        window.add(page);
    let focusRow = null;
    let mappedSignal = 0;
    let focusTick = 0;
    let cancelRowWait = null;
    let searchMappedSignal = 0;
    let searchIdle = 0;
    let aboutSubpage = null;
    let navigationView = null;
    let poppedSignal = 0;
    const cancelFocus = () => {
        cancelRowWait?.();
        cancelRowWait = null;
        if (mappedSignal)
            focusRow.disconnect(mappedSignal);
        if (focusTick)
            focusRow.remove_tick_callback(focusTick);
        focusRow = null;
        mappedSignal = 0;
        focusTick = 0;
    };
    const cancelSearch = () => {
        if (searchMappedSignal)
            window.disconnect(searchMappedSignal);
        if (searchIdle)
            GLib.Source.remove(searchIdle);
        searchMappedSignal = 0;
        searchIdle = 0;
    };
    const findSearchWidgets = () => {
        const find = (widget, predicate) => {
            if (predicate(widget))
                return widget;
            for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
                const match = find(child, predicate);
                if (match)
                    return match;
            }
            return null;
        };
        const toggle = find(window,
            widget => widget instanceof Gtk.ToggleButton && widget.icon_name === 'edit-find-symbolic');
        let entry = null;
        // Pages have their own hidden entries; the window's entry is near its toggle.
        for (let parent = toggle?.get_parent(); parent && !entry; parent = parent.get_parent())
            entry = find(parent, widget => widget instanceof Gtk.SearchEntry);
        return {toggle, entry};
    };
    const showAbout = () => {
        if (aboutSubpage)
            return aboutSubpage;
        if (pages.removingAddonPage())
            return null;
        pages.popAgentAccessPage();
        // Ctrl+F or typing would otherwise search the hidden pages behind About.
        cancelSearch();
        const {toggle} = findSearchWidgets();
        if (toggle)
            toggle.active = false;
        window.search_enabled = false;
        aboutSubpage = pages.createAboutSubpage();
        window.push_subpage(aboutSubpage);
        if (!navigationView) {
            navigationView = aboutSubpage.get_parent();
            poppedSignal = navigationView.connect('popped', (_view, page) => {
                if (page === aboutSubpage) {
                    cancelFocus();
                    pages.closeAboutSubpage();
                    aboutSubpage = null;
                    window.search_enabled = true;
                }
            });
        }
        return aboutSubpage;
    };
    const {toggle: searchToggle} = findSearchWidgets();
    const searchToggleSignal = searchToggle?.connect('notify::active', () => {
        if (!searchToggle.active)
            return;
        if (pages.removingAddonPage())
            searchToggle.active = false;
        else
            pages.popAgentAccessPage();
    });
    let header = searchToggle?.get_parent();
    while (header && !(header instanceof Adw.HeaderBar))
        header = header.get_parent();
    const aboutAction = header ? new Gio.SimpleAction({name: 'about'}) : null;
    const aboutSignal = aboutAction?.connect('activate', showAbout);
    if (header) {
        const actions = new Gio.SimpleActionGroup();
        actions.add_action(aboutAction);
        window.insert_action_group('win', actions);
        const menu = new Gio.Menu();
        menu.append('About Andromeda', 'win.about');
        header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic',
            tooltip_text: 'Main Menu', menu_model: menu}));
    }
    const showRequestedSearch = () => {
        const query = settings.get_string('prefs-initial-search');
        if (!query)
            return;
        settings.reset('prefs-initial-search');
        if ((aboutSubpage && pages.refuseFirmwareClose()) || pages.removingAddonPage())
            return;
        cancelFocus();
        cancelSearch();
        pages.popAgentAccessPage();
        if (aboutSubpage) {
            pages.closeFirmwarePage();
            window.pop_subpage();
        }
        window.search_enabled = true;
        const searchWhenMapped = () => {
            if (searchMappedSignal)
                window.disconnect(searchMappedSignal);
            searchMappedSignal = 0;
            searchIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                searchIdle = 0;
                if (pages.removingAddonPage())
                    return GLib.SOURCE_REMOVE;
                const {toggle, entry} = findSearchWidgets();
                if (toggle && entry) {
                    toggle.active = true;
                    entry.text = query;
                    entry.set_position(-1);
                    entry.grab_focus();
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        // The window is presented after fillPreferencesWindow returns.
        if (window.get_mapped())
            searchWhenMapped();
        else
            searchMappedSignal = window.connect('map', searchWhenMapped);
    };
    const findRow = (title, widget, expanders = [], byName = false) => {
        if (byName && widget.visible === false)
            return null;
        if (widget instanceof Adw.PreferencesRow && (byName ? widget.name : widget.title) === title)
            return {row: widget, expanders};
        const parents = widget instanceof Adw.ExpanderRow ? [...expanders, widget] : expanders;
        for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
            const target = findRow(title, child, parents, byName);
            if (target)
                return target;
        }
        return null;
    };
    const showRequestedPage = () => {
        const initial = settings.get_string('prefs-initial-page');
        if (!initial)
            return;
        settings.reset('prefs-initial-page');
        settings.reset('prefs-initial-search');
        if ((aboutSubpage && pages.refuseFirmwareClose()) || pages.removingAddonPage())
            return;
        cancelFocus();
        cancelSearch();
        const {toggle} = findSearchWidgets();
        if (toggle)
            toggle.active = false;
        const [pageName, rowId] = settingsDestination(initial);
        const entry = SETTINGS_INDEX.find(candidate => candidate.id === rowId && candidate.page === pageName);
        if (aboutSubpage && entry?.aboutSection !== 'firmware')
            pages.closeFirmwarePage();
        pages.popAgentAccessPage();
        let page;
        if (pageName === 'about') {
            page = showAbout();
        } else {
            page = preferencesPages.find(candidate => candidate.name === pageName);
            if (!page)
                return;
            if (aboutSubpage)
                window.pop_subpage();
            window.set_visible_page_name(pageName);
        }
        if (entry?.aboutSection === 'firmware') {
            void pages.openFirmwarePage();
            return;
        }
        const build = pages.loadAddonGroups(pageName);
        if (!entry)
            return;
        const featureRow = pages.addonHeaderRow(pageName);
        if (featureRow) {
            if (!build || rowId === featureRow.name) {
                focusTarget({row: featureRow, expanders: []});
            } else {
                let active = true;
                cancelRowWait = () => active = false;
                build.then(() => {
                    if (!active)
                        return;
                    cancelRowWait = null;
                    focusTarget(findRow(entry.id, page, [], true) ?? findRow(entry.title, page) ??
                        {row: featureRow, expanders: []});
                });
            }
            return;
        }
        if (entry.aboutSection) {
            let active = true;
            cancelRowWait = () => active = false;
            Promise.resolve(pages.whenAboutReady(entry.aboutSection)).then(() => {
                if (!active)
                    return;
                cancelRowWait = null;
                const target = entry.aboutSection === 'updates'
                    ? findRow(entry.title, page) ?? findRow('update-status', page, [], true)
                    : findRow('publish-update', page, [], true) ?? findRow('Developer mode', page);
                focusTarget(target);
            });
            return;
        }
        const target = findRow(entry.id, page, [], true) ?? findRow(entry.title, page);
        if (!target)
            return;
        if (entry.focusFallback) {
            cancelRowWait = pages.wifiDirectAccess.whenReady(() => {
                cancelRowWait = null;
                const fallback = SETTINGS_INDEX.find(candidate => candidate.id === entry.focusFallback);
                focusTarget(target.row.visible ? target : findRow(fallback.title, page));
            });
        } else {
            focusTarget(target);
        }
    };
    const focusTarget = target => {
        if (!target)
            return;
        for (const expander of target.expanders) {
            if (expander.enable_expansion)
                expander.expanded = true;
        }
        const {row} = target;
        focusRow = row;
        const focusWhenMapped = () => {
            if (!row.get_mapped())
                return;
            if (mappedSignal)
                row.disconnect(mappedSignal);
            mappedSignal = 0;
            // Ticks precede layout, so a newly mapped row may need another frame.
            let opening = false;
            focusTick = row.add_tick_callback(() => {
                if (!row.get_mapped() || row.get_width() <= 0 || row.get_height() <= 0)
                    return GLib.SOURCE_CONTINUE;
                // While a fold-out opens the page is still growing, and its last frame needs a layout too.
                const waited = opening;
                opening = false;
                for (let parent = row.get_parent(); parent; parent = parent.get_parent())
                    opening ||= parent instanceof Gtk.Revealer && parent.reveal_child && !parent.child_revealed;
                if (opening || waited)
                    return GLib.SOURCE_CONTINUE;
                focusTick = 0;
                focusRow = null;
                let viewport = row.get_parent();
                while (viewport && !(viewport instanceof Gtk.Viewport))
                    viewport = viewport.get_parent();
                // Center the row: scroll_to() only makes it barely visible, which can
                // leave it under the page switcher at the bottom of the window.
                const adjustment = viewport?.vadjustment;
                const [ok, point] = viewport?.get_child()
                    ? row.compute_point(viewport.get_child(), new Graphene.Point({x: 0, y: 0})) : [false];
                if (adjustment && ok) {
                    const top = point.y - (adjustment.page_size - row.get_height()) / 2;
                    adjustment.value = Math.max(adjustment.lower,
                        Math.min(top, adjustment.upper - adjustment.page_size));
                } else {
                    viewport?.scroll_to?.(row, null);
                }
                row.grab_focus();
                return GLib.SOURCE_REMOVE;
            });
        };
        if (row.get_mapped())
            focusWhenMapped();
        else
            mappedSignal = row.connect('map', focusWhenMapped);
    };
    showRequestedPage();
    showRequestedSearch();
    // The Shell presents an already open window instead of building a new one, so
    // a later request (e.g. a notification's "Open settings") must switch pages here.
    const pageSignal = settings.connect('changed::prefs-initial-page', showRequestedPage);
    const searchSignal = settings.connect('changed::prefs-initial-search', showRequestedSearch);
    const visiblePageSignal = window.connect('notify::visible-page-name', () => {
        const removing = pages.removingAddonPage();
        if (removing && window.visible_page_name !== removing)
            window.set_visible_page_name(removing);
    });
    window.connect('close-request', () => {
        if ((aboutSubpage && pages.refuseFirmwareClose()) || pages.removingAddonPage())
            return true;
        settings.disconnect(pageSignal);
        settings.disconnect(searchSignal);
        window.disconnect(visiblePageSignal);
        if (searchToggle)
            searchToggle.disconnect(searchToggleSignal);
        navigationView?.disconnect(poppedSignal);
        if (aboutAction) {
            aboutAction.disconnect(aboutSignal);
            window.insert_action_group('win', null);
        }
        cancelFocus();
        cancelSearch();
        pages.destroy();
        return false;
    });
}
