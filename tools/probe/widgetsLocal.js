import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Part B fixtures never access a user's recents, address books or photo albums.
// Real actor code, texture decoding and pointer input run in Claude's probe shell.
export async function widgetsLocal(ext, check, {wait, paintFrame, poll, shot, probeScale, mode, out, pointer, log}) {
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {DesktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const feature = ext.stateObj._features.get('desktop');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_value('color-scheme');
    const originalItems = feature._store.items;
    const fixture = new DesktopStore(Gio.File.new_for_path(`${out}/widgets-local-notes.json`));
    await fixture.load();
    fixture.notes.notes = [];
    const note = fixture.createNote();
    fixture.updateNote(note.id, {title: 'Ideas for the weekend', text: 'A walk by the river and a visit to the market'});
    const file = (name, mime, extra = {}) => ({name, mime, uri: `file://${out}/${name}`, size: 1024, modified: 100,
        date: +new Date(2024, 10, 11, 12) / 1000, icon: Gio.content_type_get_icon(mime), ...extra});
    const photos = ['River trail', 'Evening hills'].map((name, i) => {
        const path = `${out}/${name}.png`;
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 640, 480);
        const cr = new Cairo.Context(surface);
        cr.setSourceRGB(...(i ? [0.17, 0.25, 0.38] : [0.48, 0.71, 0.83])); cr.paint();
        cr.setSourceRGB(0.98, 0.8, 0.42); cr.arc(470, 105, 54, 0, Math.PI * 2); cr.fill();
        for (let layer = 0; layer < 3; layer++) {
            cr.setSourceRGB(0.12 + layer * 0.035, 0.24 + layer * 0.07, 0.27 + layer * 0.04);
            cr.moveTo(0, 200 + layer * 80); cr.lineTo(180, 120 + layer * 100); cr.lineTo(370, 260 + layer * 60);
            cr.lineTo(640, 150 + layer * 100); cr.lineTo(640, 480); cr.lineTo(0, 480); cr.closePath(); cr.fill();
        }
        surface.writeToPNG(path); cr.$dispose();
        return file(`${name}.png`, 'image/png', {uri: Gio.File.new_for_path(path).get_uri()});
    });
    const records = [file('Project outline.pdf', 'application/pdf'), ...photos,
        file('A long document name that should end with an ellipsis.txt', 'text/plain')];
    const active = new Set();
    const provider = (records, props = {}) => ({records, loading: false, error: '', ...props,
        ref(callback) { active.add(callback); callback(); return () => active.delete(callback); }});
    const recent = provider(records), empty = provider([]);
    const folders = provider([file('Holiday', 'inode/directory', {directory: true}), ...records]);
    const photoSource = provider(photos);
    const contacts = provider([
        {id: 'alex', name: 'Alex Rivera', email: 'alex@example.com', phone: '+15551234', favorite: true,
            avatar: new Gio.FileIcon({file: Gio.File.new_for_uri(photos[0].uri)})},
        {id: 'sam', name: 'Sam Chen', email: 'sam@example.com', favorite: true},
        {id: 'morgan', name: 'Morgan Johnson', phone: '+15554321', favorite: true},
        {id: 'jules', name: 'Jules', email: 'jules@example.com', favorite: true},
    ], {available: true});
    const today = new Date(2026, 10, 11, 9);
    const event = {summary: 'Design review with the team', date: new Date(2026, 10, 11, 10), end: new Date(2026, 10, 11, 11)};
    const listeners = new Set();
    const events = {hasCalendars: true, connectObject(_signal, callback, owner) { listeners.add(owner); },
        disconnectObject(owner) { listeners.delete(owner); },
        requestRange(begin, end) { this._curRequestBegin = begin; this._curRequestEnd = end; }, getEvents() { return [event]; }};
    const weather = {available: true, hasLocation: true,
        info: {is_valid: () => true, get_forecast_list: () => [], get_value_conditions: () => [false, 0, 0], get_value_temp: () => [true, 21],
            get_value_temp_min: () => [true, 16], get_value_temp_max: () => [true, 24],
            get_conditions: () => 'Clear', get_sky: () => 'Clear', get_icon_name: () => 'weather-clear', get_symbolic_icon_name: () => 'weather-clear-symbolic',
            get_location: () => ({get_city_name: () => 'Springfield'})},
        _listeners: new Map(), connectObject(_signal, callback, owner) { active.add(callback); this._listeners.set(owner, callback); },
        disconnectObject(owner) { active.delete(this._listeners.get(owner)); this._listeners.delete(owner); }, update() {} };
    const opened = [];
    const context = {saveConfig() {}, noteStore: fixture, eventSource: events, calendarAccounts: {connected: true, settled: true, ref: () => () => {}}, now: () => today, contactsSource: contacts,
        filesSource: (folder, options) => options?.photos ? photoSource : folder ? folders : recent,
        uriHandler: () => true, openUri: uri => opened.push(uri),
        openCalendar: date => opened.push(date), searchFiles: () => opened.push('search'), client: weather};
    let board, restoreScale;
    const luminance = color => {
        const rgb = [color.red, color.green, color.blue].map(x => x / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const verify = (actor, name) => {
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [x, y] = actor.get_transformed_position(), [w, h] = actor.get_transformed_size();
        const headerActions = actor._header?.get_children().filter(child => child.mapped && child instanceof St.Button)
            ?? (actor._choose ? [actor._choose] : []);
        for (const action of headerActions) {
            const [aw, ah] = action.get_transformed_size();
            check(`widgets: ${name} header action is compact`, aw <= 48 * s + 1 && ah <= 48 * s + 1 && Math.abs(aw - ah) <= 1,
                JSON.stringify({aw, ah, scale: s}));
        }
        // At Large Text the title may ellipsize (32 Rev 37); widgetLargeText checks that it fits the card.
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        if (name === 'recent files' && textScale === 1) {
            check('widgets: small Recent files title is complete', actor._title.text === 'Recent files' &&
                !actor._title.clutter_text.get_layout().is_ellipsized());
        }
        // Up next lost its scroll view in 32 Rev 33 (fixed rows); its pills are checked by the walk below.
        if (actor._scroll && (name === 'recent files' || name === 'Up next')) {
            const [sx] = actor._scroll.get_transformed_position(), [sw] = actor._scroll.get_transformed_size();
            check(`widgets: ${name} viewport respects content padding`, sx >= x + 12 * s - 1 && sx + sw <= x + w - 12 * s + 1,
                JSON.stringify({sx, sw, x, w, scale: s}));
        }
        const walk = (child, clipped = false) => {
            if (!child.mapped || !child.visible) return;
            const [cx, cy] = child.get_transformed_position(), [cw, ch] = child.get_transformed_size();
            if (!clipped) check(`widgets: ${name} ${child.constructor.name} stays inside card`,
                cx >= x - 1 && cy >= y - 1 && cx + cw <= x + w + 1 && cy + ch <= y + h + 1,
                JSON.stringify({cx, cy, cw, ch, x, y, w, h}));
            if (child instanceof St.Label) {
                let parent = child, background;
                while (parent) {
                    const color = parent instanceof St.Widget ? parent.get_theme_node().get_background_color() : null;
                    if (color?.alpha > 0) {
                        // A translucent photo scrim is checked over white, its
                        // worst-case image background for white caption text.
                        const alpha = color.alpha / 255;
                        background = {red: color.red * alpha + 255 * (1 - alpha), green: color.green * alpha + 255 * (1 - alpha),
                            blue: color.blue * alpha + 255 * (1 - alpha)};
                        break;
                    }
                    parent = parent.get_parent();
                }
                if (background) {
                    const fg = luminance(child.get_theme_node().get_foreground_color()), bg = luminance(background);
                    const contrast = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
                    check(`widgets: ${name} text contrast >=4.5`, contrast >= 4.5, `${child.text}: ${contrast}`);
                }
                return;
            }
            child.get_children().forEach(nested => walk(nested, clipped || child.clip_to_allocation || child instanceof St.ScrollView));
        };
        actor.get_children().forEach(child => walk(child));
    };
    const clear = async () => {
        board?.destroy(); board = null;
        feature._store.items = []; feature._changed();
        await paintFrame(); await paintFrame();
    };
    const makeBoard = (width, height, light) => {
        board?.destroy();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: width * s, height: height * s,
            style_class: light ? 'andromeda-widget-light' : '', style: `background-color: ${light ? '#f1f3f4' : '#202124'}; border-radius: 16px;`});
        board.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.uiGroup.add_child(board);
        board.set_position(area.x + (area.width - board.width) / 2, area.y + (area.height - board.height) / 2);
        return s;
    };
    const put = (kind, x, y, width, height, s, extra = {}) => {
        const actor = widgetDefinition(kind).create({...context, config: {}, ...extra});
        actor.add_style_class_name('andromeda-widget-in-preview');
        actor.set_position(x * s, y * s); actor.set_size(width * s, height * s); board.add_child(actor);
        return actor;
    };
    const click = async actor => {
        // Rows rendered by the previous click can still wait for St's idle restyle and
        // its relayout; an unallocated row reports a stale or preferred-size box.
        for (let i = 0; i < 20 && !actor.has_allocation(); i++) await paintFrame();
        const [x, y] = actor.get_transformed_position(), [w, h] = actor.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
        await wait(40);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(100);
    };
    const gallery = async (name, light, actors) => {
        // As in widgetsMore: St's idle restyle of new cards can queue one relayout after
        // the first two frames, so paint until the board is allocated again.
        await paintFrame(); await paintFrame();
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        for (let i = 0; i < 20 && !actors.every(([actor]) => actor.has_allocation() && actor._scroll?.has_allocation() !== false); i++)
            await paintFrame();
        for (const [actor, title] of actors) verify(actor, title);
        if (mode === 'shots') {
            await shot(`widgets-${name}-${light ? 'light' : 'dark'}`, board, 0);
            if (!light) await shot(`widgets-${name}`, board, 0);
        }
    };
    try {
        for (const kind of ['up-next', 'recent-files', 'file-actions', 'file-collections', 'contacts-favorites', 'photos', 'photos-on-this-day', 'at-a-glance']) {
            await clear();
            const definition = widgetDefinition(kind), create = definition.create;
            try {
                definition.create = host => create({...host, ...context, saveConfig: host.saveConfig});
                check(`widgets: add ${kind} through desktop host`, feature.addWidget(definition));
                await poll(() => !feature._widgetAdd, 3000, 20);
                const item = feature._store.items.find(item => item.kind === kind);
                const actor = feature._actors.get(item)?._content;
                check(`widgets: ${kind} maps with saved default span`, actor?.mapped && item.w === definition.spans[0] && item.h === definition.spans[1]);
                if (actor) verify(actor, kind);
                await feature.remove(item);
                await wait(220);
                check(`widgets: ${kind} removes from store`, !feature._store.items.includes(item));
            } finally { definition.create = create; }
        }
        await clear();
        restoreScale = await probeScale(check, 1.667);
        if (!restoreScale && Main.layoutManager.monitors.length > 1)
            log('widgets: SKIP part B galleries use scale 1.667; scale configuration unsupported');
        else
            check('widgets: part B galleries use scale 1.667', !!restoreScale && Math.abs(restoreScale.scale - 1.667) < 0.01,
                {requested: 1.667, applied: restoreScale?.scale});
        if (!restoreScale || Math.abs(restoreScale.scale - 1.667) >= 0.01) return;
        for (const light of [true, false]) {
            iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
            await ext.stateObj._features.get('dynamic-color')?.whenIdle(); await wait(200);
            let s = makeBoard(592, 400, light);
            const recents = put('recent-files', 16, 16, 176, 272, s);
            const collections = put('file-collections', 208, 16, 368, 272, s);
            const actions = put('file-actions', 16, 304, 368, 80, s);
            await gallery('files', light, [[recents, 'recent files'], [collections, 'collections'], [actions, 'file actions']]);
            await click(recents._body.get_first_child());
            check('widgets: recent file pointer opens its URI', opened.at(-1) === records[0].uri);
            await click(actions._buttons[3]);
            check('widgets: File actions search opens drawer search callback', opened.at(-1) === 'search');
            await click(collections._body.get_first_child().get_first_child());
            check('widgets: collection pointer drills into folder', !!collections._folder && collections._back.visible);
            const nested = collections._body.get_first_child(), nestedName = nested.accessible_name; await click(nested);
            check('widgets: nested folder row continues drill-down', collections._folder === folders.records[0].uri,
                JSON.stringify({folder: collections._folder, want: folders.records[0].uri, nested: nestedName}));
            // 32 Rev 25: Individual contact is removed; only Favorite contacts stays.
            s = makeBoard(592, 112, light);
            const favorites = put('contacts-favorites', 16, 16, 560, 80, s);
            await gallery('contacts', light, [[favorites, 'favorite contacts']]);
            check('widgets: Favorites uses four real fixture contacts', favorites._selected().length === 4);
            // 32 Rev 48: empty contact cards read in full, with no scrollbar; collections can be removed.
            s = makeBoard(592, 304, light);
            const unchosen = put('contacts-favorites', 16, 16, 560, 80, s, {config: {contactIds: []}});
            const person = put('contact', 16, 112, 176, 176, s);
            const fewer = put('file-collections', 208, 112, 368, 176, s, {config: {hidden: ['documents', 'images']}});
            await gallery('contacts-empty', light, [[unchosen, 'empty favorites'], [person, 'empty contact'], [fewer, 'fewer collections']]);
            check('widgets: empty Favorites shows its message as the title, no scroll', !unchosen._scroll.visible &&
                unchosen._title.visible && unchosen._title.text === 'Choose contacts to show here' &&
                !unchosen._title.clutter_text.get_layout().is_ellipsized(), {text: unchosen._title.text});
            const [, nameHeight] = person._personName.get_transformed_size();
            check('widgets: empty contact prompt wraps instead of ellipsizing', person._personName.text === 'Choose a contact' &&
                person._personName.maxLines === 3 && nameHeight > 0, {nameHeight});
            check('widgets: hidden default collections stay out', fewer._groups.map(group => group.id).join() === 'pictures,downloads',
                fewer._groups.map(group => group.id));
            s = makeBoard(400, 208, light);
            const mixer = put('volume-mixer', 16, 16, 368, 176, s, {preview: true, noteItem: {w: 4, h: 2}});
            await gallery('mixer', light, [[mixer, 'volume mixer']]);
            check('widgets: mixer has no +N chip', !mixer._more);
            s = makeBoard(592, 304, light);
            const photo = put('photos', 16, 16, 272, 272, s, {filesSource: () => photoSource});
            const memory = put('photos-on-this-day', 304, 16, 272, 272, s, {filesSource: () => photoSource});
            await poll(() => photo._images[0]?._texture.content && memory._images[0]?._texture.content, 3000, 30);
            await gallery('photos', light, [[photo, 'local photos'], [memory, 'On this day']]);
            check('widgets: On this day selects same-date earlier-year files', memory._records.length === 2 && memory._date.text.includes('File date'));
            photo._index = 1; photo._showPhoto(true);
            check('widgets: next photo cross-fades with two owned images', photo._images.length === 2 && photo._images[1].opacity === 0);
            photo.hide(); await paintFrame();
            check('widgets: hidden photo stops rotation and IO', !photo._timer && !photo._unref);
            photo.show(); await paintFrame();
            s = makeBoard(736, 208, light);
            const glance = put('at-a-glance', 16, 16, 704, 80, s);
            const compact = put('at-a-glance', 16, 112, 368, 80, s);
            await gallery('glance', light, [[glance, 'At a Glance'], [compact, 'compact glance']]);
            check('widgets: glance shares live weather and next event', glance._event === event && glance._temperature.text.includes('°'));
            await click(glance._eventButton);
            check('widgets: glance event opens its actual date', +opened.at(-1) === +event.date);
            s = makeBoard(880, 400, light);
            const dashboard = put('up-next', 16, 16, 272, 368, s);
            const setup = put('up-next', 304, 16, 272, 368, s, {noteStore: null, filesSource: () => empty,
                eventSource: {...events, getEvents: () => []}, calendarAccounts: {connected: false, ref: () => () => {}}});
            const quiet = put('up-next', 592, 16, 272, 368, s, {eventSource: {...events, getEvents: () => []}});
            await gallery('upnext', light, [[dashboard, 'Up next'], [setup, 'Up next setup'], [quiet, 'Up next quiet week']]);
            check('widgets: Up next names both empty weeks', setup._eventTitle.text === 'Nothing coming up' &&
                setup._countdown.number === '11' && quiet._eventTitle.text === 'No events' && quiet._openWeek,
            {setup: setup._eventTitle.text, quiet: quiet._eventTitle.text});
            check('widgets: Up next combines events, part A notes and local recents', dashboard._state.events.length === 1 &&
                dashboard._store.notes.notes.length === 1 && dashboard._files.records.length === 4);
        }
        // 32 Rev 48: the Choose toggles check sits centered on its row, at the row's right padding.
        makeBoard(400, 208, false);
        const toggles = put('quick-toggles', 16, 16, 368, 176, St.ThemeContext.get_for_stage(global.stage).scale_factor);
        await paintFrame();
        toggles.chooseToggles();
        const chooser = toggles._chooser;
        try {
            await poll(() => chooser?.state === 0, 2000, 20); // ModalDialog.State.OPENED
            await wait(300);
            let boxes = [];
            const find = actor => {
                if (actor.has_style_class_name?.('check-box')) boxes.push(actor);
                actor.get_children().forEach(find);
            };
            // Rows waiting for a layout report their natural width, which puts the checks outside them.
            await poll(() => {
                boxes = [];
                if (chooser) find(chooser.contentLayout);
                return boxes.length > 0 && boxes.every(box => box.get_parent().has_allocation() && box._box.has_allocation());
            }, 2000, 20);
            const offsets = boxes.slice(0, 4).map(box => {
                const row = box.get_parent(), bin = box._box;
                const [, ry] = row.get_transformed_position(), [rw, rh] = row.get_transformed_size();
                const [bx, by] = bin.get_transformed_position(), [bw, bh] = bin.get_transformed_size();
                const [rx] = row.get_transformed_position();
                return {dy: Math.round(by + bh / 2 - (ry + rh / 2)), right: Math.round(rx + rw - (bx + bw))};
            });
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            check('widgets: Choose toggles checks are centered at the row padding', offsets.length > 0 &&
                offsets.every(({dy, right}) => Math.abs(dy) <= 1 && Math.abs(right - 16 * s) <= 1), offsets);
            if (mode === 'shots') await shot('widgets-toggle-chooser', chooser.dialogLayout._dialog, 0);
        } finally { chooser?.destroy(); }
    } finally {
        board?.destroy();
        feature._store.items = []; feature._changed();
        await paintFrame();
        check('widgets: part B teardown releases file/contact/weather/event watches', !active.size && !listeners.size);
        fixture.flush();
        iface.set_value('color-scheme', scheme);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        if (restoreScale) await restoreScale();
        feature._store.items = originalItems; feature._changed(); await paintFrame();
    }
}
