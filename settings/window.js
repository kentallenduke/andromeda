import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {buttonSide} from '../lib/buttonLayout.js';
import {compareNames} from '../lib/drawerLayout.js';
import {requirementsMet, SEARCH_REQUIREMENT_KEYS, SETTINGS_INDEX, settingsDestination, settingsSearchItems} from '../lib/settingsIndex.js';
import {matchIndex} from '../lib/textMatch.js';
import {hasNautilusPythonAsync} from '../lib/toteScripts.js';

const TITLE = 'Andromeda Settings';

function findRow(title, widget, expanders = [], byName = false) {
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
}

export const SettingsWindow = GObject.registerClass(
class SettingsWindow extends Adw.ApplicationWindow {
    _init(application, settings, pages) {
        super._init({application, title: TITLE, default_width: 1080, default_height: 760,
            width_request: 360, height_request: 294});
        this._settings = settings;
        this._pages = pages;
        this._searchIndex = settingsSearchItems(false);
        this._searchedText = '';
        this._pageRows = new Map();
        this._about = null;
        this._closed = false;
        this._focusRow = null;
        this._focusMappedSignal = 0;
        this._focusTick = 0;
        this._cancelRowWait = null;
        this._searchMappedSignal = 0;
        this._searchIdle = 0;

        const preferences = pages.createPreferencesPages(settings);
        // In the collapsed layout, each page can use its own minimum width.
        this._contentStack = new Gtk.Stack({hhomogeneous: false, transition_type: Gtk.StackTransitionType.NONE});
        for (const page of preferences)
            this._contentStack.add_named(page, page.name);
        const contentView = new Adw.ToolbarView({content: this._contentStack});
        contentView.add_top_bar(new Adw.HeaderBar());
        this._contentPage = new Adw.NavigationPage({title: preferences[0].title, tag: 'settings-page', child: contentView});
        this._contentNavigation = new Adw.NavigationView();
        this._contentNavigation.add(this._contentPage);
        const content = new Adw.NavigationPage({tag: 'content', child: this._contentNavigation});
        this._contentPage.bind_property('title', content, 'title', GObject.BindingFlags.SYNC_CREATE);
        this._split = new Adw.NavigationSplitView({
            sidebar: this._buildSidebar(preferences), content,
            min_sidebar_width: 260, max_sidebar_width: 300, sidebar_width_fraction: 0.25,
        });
        this._overlay = new Adw.ToastOverlay({child: this._split});
        this.content = this._overlay;
        this._split.connect('notify::show-content', () => {
            if (!this._split.show_content && pages.removingAddonPage())
                this._split.show_content = true;
        });
        const breakpoint = new Adw.Breakpoint({condition: Adw.BreakpointCondition.parse('max-width: 640sp')});
        breakpoint.add_setter(this._split, 'collapsed', true);
        this.add_breakpoint(breakpoint);

        this._pageList.select_row(this._pageRows.get(preferences[0].name));
        this._showRequestedPage();
        this._showRequestedSearch();
        this._settingsSignals = [
            settings.connect('changed::prefs-initial-page', () => this._showRequestedPage()),
            settings.connect('changed::prefs-initial-search', () => this._showRequestedSearch()),
        ];
        const gtkSettings = Gtk.Settings.get_default();
        const layoutSignal = gtkSettings.connect('notify::gtk-decoration-layout', () => this._syncSidebarTitle(gtkSettings));
        this._syncSidebarTitle(gtkSettings);
        for (const key of SEARCH_REQUIREMENT_KEYS)
            this._settingsSignals.push(settings.connect(`changed::${key}`, () => this._refreshSearch()));
        const cancellable = new Gio.Cancellable();
        this.connect('close-request', () => {
            if (pages.refuseFirmwareClose() || pages.removingAddonPage())
                return true;
            this._closed = true;
            cancellable.cancel();
            for (const signal of this._settingsSignals)
                settings.disconnect(signal);
            this._settingsSignals = [];
            gtkSettings.disconnect(layoutSignal);
            this._cancelFocus();
            this._cancelSearch();
            pages.destroy();
            return false;
        });
        hasNautilusPythonAsync(cancellable).then(found => {
            if (found && !this._closed) {
                this._searchIndex = settingsSearchItems(true);
                this._refreshSearch();
            }
        }).catch(() => {});
    }

    add_toast(toast) {
        this._overlay.add_toast(toast);
    }

    // Window buttons on the left share the sidebar's header, where the full title doesn't fit.
    _syncSidebarTitle(gtkSettings) {
        const left = buttonSide(gtkSettings.gtk_decoration_layout) === 'left';
        this._split.sidebar.title = left ? 'Settings' : TITLE;
        this._split.min_sidebar_width = left ? 290 : 260;
    }

    _buildSidebar(preferences) {
        this._pageList = new Gtk.ListBox();
        this._results = new Gtk.ListBox();
        this._sidebarStack = new Gtk.Stack();
        for (const [name, list] of [['pages', this._pageList], ['results', this._results]]) {
            list.add_css_class('navigation-sidebar');
            this._sidebarStack.add_named(new Gtk.ScrolledWindow({child: list, vexpand: true,
                hscrollbar_policy: Gtk.PolicyType.NEVER}), name);
        }
        const empty = new Adw.StatusPage({title: 'No Results', icon_name: 'edit-find-symbolic'});
        empty.add_css_class('compact');
        this._sidebarStack.add_named(empty, 'empty');

        for (const page of preferences)
            this._addPageRow(page.name, page.title, page.icon_name);
        this._addPageRow('about', 'About', 'help-about-symbolic');
        this._pageList.connect('row-selected', (_list, row) => {
            if (row)
                this._showPage(row._pageName);
        });
        this._pageList.connect('row-activated', (_list, row) => this._selectPage(row._pageName));
        this._results.connect('row-activated', (_list, row) => this._navigateTo(row._destination));

        this._searchEntry = new Gtk.SearchEntry({placeholder_text: 'Search settings', hexpand: true});
        this._searchBar = new Gtk.SearchBar({child: this._searchEntry, key_capture_widget: this});
        this._searchBar.connect_entry(this._searchEntry);
        this._searchEntry.connect('search-changed', () => this._refreshSearch());
        this._searchEntry.connect('activate', () => {
            if (this._searchEntry.text.trim() !== this._searchedText)
                this._refreshSearch();
            if (this._sidebarStack.visible_child_name !== 'results')
                return;
            const row = this._results.get_selected_row();
            if (row)
                this._navigateTo(row._destination);
        });
        const search = Gio.SimpleAction.new_stateful('search', null, new GLib.Variant('b', false));
        search.connect('activate', () => {
            this._searchBar.search_mode_enabled = !this._searchBar.search_mode_enabled;
        });
        this.add_action(search);
        this._searchBar.connect('notify::search-mode-enabled', () => {
            const searching = this._searchBar.search_mode_enabled;
            if (searching && (this._pages.refuseFirmwareClose() || this._pages.removingAddonPage())) {
                this._searchBar.search_mode_enabled = false;
                return;
            }
            search.set_state(new GLib.Variant('b', searching));
            if (searching) {
                this._pages.closeFirmwarePage();
                this._pages.popAgentAccessPage();
                this._cancelFocus();
                if (this._split.collapsed)
                    this._split.show_content = false;
                this._searchEntry.grab_focus();
            } else {
                this._pageList.select_row(this._pageRows.get(this._contentStack.visible_child_name));
            }
            this._refreshSearch();
        });

        const about = new Gio.SimpleAction({name: 'about'});
        about.connect('activate', () => this._navigateTo('about'));
        this.add_action(about);
        const menu = new Gio.Menu();
        menu.append('About Andromeda', 'win.about');
        const header = new Adw.HeaderBar();
        header.pack_start(new Gtk.ToggleButton({icon_name: 'edit-find-symbolic',
            tooltip_text: 'Search', action_name: 'win.search'}));
        header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic',
            tooltip_text: 'Main Menu', menu_model: menu}));

        const view = new Adw.ToolbarView({content: this._sidebarStack});
        view.add_top_bar(header);
        view.add_top_bar(this._searchBar);
        return new Adw.NavigationPage({title: TITLE, tag: 'sidebar', child: view});
    }

    _addPageRow(name, title, iconName) {
        const box = new Gtk.Box({spacing: 12, margin_top: 4, margin_bottom: 4});
        box.append(new Gtk.Image({icon_name: iconName}));
        box.append(new Gtk.Label({label: title, xalign: 0, hexpand: true}));
        const row = new Gtk.ListBoxRow({child: box});
        row._pageName = name;
        this._pageRows.set(name, row);
        this._pageList.append(row);
    }

    _showPage(name) {
        const previous = this._contentStack.visible_child_name;
        if (name === previous)
            return;
        if (this._pages.refuseFirmwareClose() || this._pages.removingAddonPage()) {
            this._pageList.select_row(this._pageRows.get(previous));
            return;
        }
        this._cancelFocus();
        this._pages.closeFirmwarePage();
        this._pages.popAgentAccessPage();
        if (name === 'about' && !this._about) {
            this._about = this._pages.createAboutPage();
            this._contentStack.add_named(this._about, 'about');
        }
        this._contentStack.visible_child_name = name;
        this._pages.releaseAddonGroups(previous);
        this._contentPage.title = this._contentStack.visible_child.title;
        if (name !== 'about' && this._about) {
            this._pages.closeAboutSubpage();
            this._contentStack.remove(this._about);
            this._about = null;
        }
    }

    _selectPage(name) {
        this._pageList.select_row(this._pageRows.get(name));
        // An initial request arrives before the breakpoint is applied.
        if (this._split.collapsed || !this.get_mapped())
            this._split.show_content = true;
    }

    _refreshSearch() {
        const text = this._searchEntry.text.trim();
        this._searchedText = text;
        if (!this._searchBar.search_mode_enabled || !text) {
            this._sidebarStack.visible_child_name = 'pages';
            return;
        }
        const matches = matchIndex(this._searchIndex, text, 50, (a, b) => compareNames(a.name, b.name, a.id, b.id))
            .filter(({andromeda: entry}) => requirementsMet(entry, this._settings));
        this._results.remove_all();
        for (const {andromeda: entry} of matches) {
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2,
                margin_top: 6, margin_bottom: 6});
            box.append(new Gtk.Label({label: entry.title, xalign: 0, ellipsize: Pango.EllipsizeMode.END}));
            const subtitle = new Gtk.Label({label: entry.pageTitle, xalign: 0, ellipsize: Pango.EllipsizeMode.END});
            subtitle.add_css_class('caption');
            subtitle.add_css_class('dim-label');
            box.append(subtitle);
            const row = new Gtk.ListBoxRow({child: box});
            row._destination = `${entry.page}/${entry.id}`;
            this._results.append(row);
        }
        this._sidebarStack.visible_child_name = matches.length ? 'results' : 'empty';
        if (matches.length) {
            this._pageList.select_row(this._pageRows.get(matches[0].andromeda.page));
            this._results.select_row(this._results.get_row_at_index(0));
        }
    }

    _showRequestedPage() {
        const initial = this._settings.get_string('prefs-initial-page');
        if (!initial)
            return;
        this._settings.reset('prefs-initial-page');
        this._navigateTo(initial, true);
    }

    _navigateTo(initial, clearSearchRequest = false) {
        const [name, rowId] = settingsDestination(initial);
        if (!this._pageRows.has(name))
            return;
        if (this._pages.refuseFirmwareClose() || this._pages.removingAddonPage())
            return;
        if (clearSearchRequest)
            this._settings.reset('prefs-initial-search');
        this._cancelFocus();
        this._cancelSearch();
        this._searchBar.search_mode_enabled = false;
        this._pages.popAgentAccessPage();
        this._selectPage(name);
        const page = this._contentStack.visible_child;
        const entry = SETTINGS_INDEX.find(candidate => candidate.id === rowId && candidate.page === name);
        if (entry?.aboutSection === 'firmware') {
            void this._pages.openFirmwarePage();
            return;
        }
        this._pages.closeFirmwarePage();
        const build = this._pages.loadAddonGroups(name);
        if (!entry)
            return;
        const header = this._pages.addonHeaderRow(name);
        if (header) {
            if (!build || rowId === header.name) {
                this._focusTarget({row: header, expanders: []});
            } else {
                let active = true;
                this._cancelRowWait = () => active = false;
                build.then(() => {
                    if (!active)
                        return;
                    this._cancelRowWait = null;
                    this._focusTarget(findRow(entry.id, page, [], true) ?? findRow(entry.title, page) ??
                        {row: header, expanders: []});
                });
            }
            return;
        }
        if (entry.aboutSection) {
            let active = true;
            this._cancelRowWait = () => active = false;
            Promise.resolve(this._pages.whenAboutReady(entry.aboutSection)).then(() => {
                if (!active)
                    return;
                this._cancelRowWait = null;
                const target = entry.aboutSection === 'updates'
                    ? findRow(entry.title, page) ?? findRow('update-status', page, [], true)
                    : findRow('publish-update', page, [], true) ?? findRow('Developer mode', page);
                this._focusTarget(target);
            });
            return;
        }
        const target = findRow(entry.id, page, [], true) ?? findRow(entry.title, page);
        if (!target)
            return;
        if (entry.focusFallback) {
            this._cancelRowWait = this._pages.wifiDirectAccess.whenReady(() => {
                this._cancelRowWait = null;
                const fallback = SETTINGS_INDEX.find(candidate => candidate.id === entry.focusFallback);
                this._focusTarget(target.row.visible ? target : findRow(fallback.title, page));
            });
        } else {
            this._focusTarget(target);
        }
    }

    _focusTarget(target) {
        if (!target)
            return;
        for (const expander of target.expanders) {
            if (expander.enable_expansion)
                expander.expanded = true;
        }
        const {row} = target;
        this._focusRow = row;
        const focusWhenMapped = () => {
            if (!row.get_mapped())
                return;
            if (this._focusMappedSignal)
                row.disconnect(this._focusMappedSignal);
            this._focusMappedSignal = 0;
            // Ticks precede layout, so a newly mapped row may need another frame.
            let opening = false;
            this._focusTick = row.add_tick_callback(() => {
                if (!row.get_mapped() || row.get_width() <= 0 || row.get_height() <= 0)
                    return GLib.SOURCE_CONTINUE;
                // While a fold-out opens the page is still growing, and its last frame needs a layout too.
                const waited = opening;
                opening = false;
                for (let parent = row.get_parent(); parent; parent = parent.get_parent())
                    opening ||= parent instanceof Gtk.Revealer && parent.reveal_child && !parent.child_revealed;
                if (opening || waited)
                    return GLib.SOURCE_CONTINUE;
                this._focusTick = 0;
                this._focusRow = null;
                let viewport = row.get_parent();
                while (viewport && !(viewport instanceof Gtk.Viewport))
                    viewport = viewport.get_parent();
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
            this._focusMappedSignal = row.connect('map', focusWhenMapped);
    }

    _cancelFocus() {
        this._cancelRowWait?.();
        this._cancelRowWait = null;
        if (this._focusMappedSignal)
            this._focusRow.disconnect(this._focusMappedSignal);
        if (this._focusTick)
            this._focusRow.remove_tick_callback(this._focusTick);
        this._focusRow = null;
        this._focusMappedSignal = 0;
        this._focusTick = 0;
    }

    _showRequestedSearch() {
        const query = this._settings.get_string('prefs-initial-search');
        if (!query)
            return;
        this._settings.reset('prefs-initial-search');
        if (this._pages.refuseFirmwareClose() || this._pages.removingAddonPage())
            return;
        this._pages.closeFirmwarePage();
        this._pages.popAgentAccessPage();
        this._cancelFocus();
        this._cancelSearch();
        const searchWhenMapped = () => {
            if (this._searchMappedSignal)
                this.disconnect(this._searchMappedSignal);
            this._searchMappedSignal = 0;
            this._searchIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._searchIdle = 0;
                if (this._pages.refuseFirmwareClose() || this._pages.removingAddonPage())
                    return GLib.SOURCE_REMOVE;
                this._searchBar.search_mode_enabled = true;
                this._searchEntry.text = query;
                this._searchEntry.set_position(-1);
                this._searchEntry.grab_focus();
                return GLib.SOURCE_REMOVE;
            });
        };
        if (this.get_mapped())
            searchWhenMapped();
        else
            this._searchMappedSignal = this.connect('map', searchWhenMapped);
    }

    _cancelSearch() {
        if (this._searchMappedSignal)
            this.disconnect(this._searchMappedSignal);
        if (this._searchIdle)
            GLib.Source.remove(this._searchIdle);
        this._searchMappedSignal = 0;
        this._searchIdle = 0;
    }
});
