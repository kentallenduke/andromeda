import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {call} from '../calendarWrite.js';
import {sourceRegistry} from './contactsData.js';
import {nextOccurrence, setTaskCompletion, taskIcal, taskKey, taskOccurrence, taskRecord} from './remindersData.js';

const loadEDS = () => Promise.all([import('gi://EDataServer?version=1.2'), import('gi://ECal?version=2.0'),
    import('gi://ICalGLib?version=3.0')]);
const RETRY_MINUTES = [1, 5, 30];
const ALL_TASKS = '#t';

export class RemindersSource {
    constructor({load = loadEDS, registry = sourceRegistry, now = () => GLib.DateTime.new_now_local()} = {}) {
        this._load = load;
        this._registry = registry;
        this.now = now;
        this._users = new Set();
        this._session = null;
        this.lists = [];
        this.records = [];
        this.loading = false;
    }

    ref(update) {
        this._users.add(update);
        if (this._users.size === 1)
            this._start();
        update();
        return () => {
            if (this._users.delete(update) && !this._users.size)
                this._stop();
        };
    }

    async _start() {
        const session = this._session = {lists: new Map(), pending: new Map(), registry: null, signals: [],
            idle: 0, timer: 0, stopped: false};
        this.loading = true;
        try {
            const [{default: EDataServer}, {default: ECal}, {default: ICal}] = await this._load();
            if (session.stopped)
                return;
            const registry = await this._registry(EDataServer);
            if (session.stopped)
                return;
            Object.assign(session, {registry, ECal, ICal, extension: EDataServer.SOURCE_EXTENSION_TASK_LIST});
            session.signals = ['source-added', 'source-removed', 'source-enabled', 'source-disabled', 'source-changed']
                .map(signal => registry.connect(signal, () => this._sync(session)));
            this._sync(session);
            this._armMinute(session);
        } catch {
            if (!session.stopped)
                this._queue(session);
        }
    }

    // Due times and midnight only matter on the minute, so wake once a minute, just after it turns.
    _armMinute(session) {
        session.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60 - this.now().get_second(), () => {
            this._armMinute(session);
            this._minute(session);
            return GLib.SOURCE_REMOVE;
        });
    }

    _minute(session) {
        let retry = false;
        for (const list of session.lists.values()) {
            if (list.closed && --list.wait <= 0)
                retry = true;
        }
        if (retry)
            this._sync(session);
        else
            this._queue(session);
    }

    _stop() {
        const session = this._session;
        this._session = null;
        session.stopped = true;
        if (session.timer)
            GLib.source_remove(session.timer);
        if (session.idle)
            GLib.source_remove(session.idle);
        for (const signal of session.signals)
            session.registry.disconnect(signal);
        for (const list of session.lists.values())
            this._closeList(list);
        session.lists.clear();
        this.lists = [];
        this.records = [];
        this.loading = false;
    }

    _sync(session) {
        const enabled = session.registry.list_enabled(session.extension);
        const ids = new Set(enabled.map(source => source.uid));
        for (const [id, list] of session.lists) {
            if (!ids.has(id)) {
                this._closeList(list);
                session.lists.delete(id);
            }
        }
        for (const source of enabled) {
            const backend = source.get_extension(session.extension).get_backend_name();
            const id = source.uid, local = backend === 'local', google = backend === 'gtasks';
            const name = id === 'system-task-list' && local ? 'On this computer'
                : google ? `${source.display_name} (Google)` : source.display_name;
            const existing = session.lists.get(id);
            if (existing && existing.backend === backend && !(existing.closed && existing.wait <= 0)) {
                existing.name = name;
                continue;
            }
            if (existing)
                this._closeList(existing);
            // Minutes until a failed list is opened again; a list that loads starts over at the shortest wait.
            const tries = existing?.backend === backend ? existing.tries + 1 : 0;
            const list = {id, name, backend, tries, wait: RETRY_MINUTES[Math.min(tries, RETRY_MINUTES.length - 1)], local, google, client: null, view: null, signals: [],
                clientSignals: [], objects: new Map(), zones: new Map(), operations: 1, closed: false,
                failed: false, ready: false, cancellable: new Gio.Cancellable()};
            session.lists.set(id, list);
            this._openList(session, list, source);
        }
        this._queue(session);
    }

    async _openList(session, list, source) {
        const {ECal, ICal} = session;
        try {
            list.client = await call(ECal.Client, 'connect', source, ECal.ClientSourceType.TASKS, 5, list.cancellable);
            if (list.closed)
                return;
            const [ok, view] = await call(list.client, 'get_view', ALL_TASKS, list.cancellable);
            list.view = view;
            if (list.closed)
                return;
            if (!ok || !view)
                throw new Error('Could not watch reminder list');
            const fail = () => {
                list.failed = true;
                this._queue(session);
            };
            const update = (_view, components) => {
                if (list.closed)
                    return;
                for (const component of components ?? []) {
                    const uid = component.get_uid();
                    if (!uid)
                        continue;
                    const rid = ECal.util_component_get_recurid_as_string(component) ?? '';
                    list.objects.set(taskKey(list.id, uid, rid), component);
                    const prop = component.get_first_property(ICal.PropertyKind.DUE_PROPERTY);
                    const tzid = prop?.get_parameter_as_string('TZID');
                    if (tzid && !list.zones.has(tzid) && !ICal.Timezone.get_builtin_timezone_from_tzid(tzid) &&
                        !ICal.Timezone.get_builtin_timezone(tzid))
                        this._loadZone(session, list, tzid);
                }
                if (list.ready)
                    this._queue(session);
            };
            list.signals = [view.connect('objects-added', update), view.connect('objects-modified', update),
                view.connect('objects-removed', (_view, ids) => {
                    for (const id of ids ?? [])
                        list.objects.delete(taskKey(list.id, id.get_uid(), id.get_rid() ?? ''));
                    this._queue(session);
                }), view.connect('complete', (_view, error) => {
                    if (error)
                        fail();
                    else {
                        list.ready = true;
                        list.tries = 0;
                        list.wait = RETRY_MINUTES[0];
                        this._queue(session);
                    }
                })];
            list.clientSignals = [list.client.connect('backend-died', fail),
                list.client.connect('notify::readonly', () => this._queue(session))];
            view.start();
        } catch {
            if (!list.closed) {
                list.failed = true;
                this._queue(session);
            }
        } finally {
            list.operations--;
            if (list.closed)
                this._disposeList(list);
        }
    }

    async _loadZone(session, list, id) {
        list.zones.set(id, null);
        list.operations++;
        try {
            const [ok, zone] = await call(list.client, 'get_timezone', id, list.cancellable);
            if (ok && !list.closed) {
                list.zones.set(id, zone);
                this._queue(session);
            }
        } catch { /* Use local wall time if the backend cannot resolve the timezone. */ }
        finally {
            list.operations--;
            if (list.closed)
                this._disposeList(list);
        }
    }

    // A list whose backend died stays in the session, closed, until its next try.
    _closeList(list) {
        if (list.closed)
            return;
        list.closed = true;
        list.cancellable.cancel();
        for (const signal of list.clientSignals)
            list.client.disconnect(signal);
        if (list.view) {
            for (const signal of list.signals)
                list.view.disconnect(signal);
            try { list.view.stop(); } catch { /* The backend may have gone away. */ }
            list.view.run_dispose();
            list.view = null;
        }
        list.objects.clear();
        list.zones.clear();
        this._disposeList(list);
    }

    _disposeList(list) {
        // Let async finish callbacks leave the client before closing it. Dispose on the main
        // loop while we still hold the wrappers, so a later GC has no live proxies to close.
        if (list.operations)
            return;
        if (list.view) {
            list.view.run_dispose();
            list.view = null;
        }
        if (list.client) {
            list.client.run_dispose();
            list.client = null;
        }
    }

    _queue(session) {
        if (session.stopped || session.idle)
            return;
        session.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            session.idle = 0;
            for (const list of session.lists.values()) {
                if (list.failed && !list.closed)
                    this._closeList(list);
            }
            this._publish(session);
            return GLib.SOURCE_REMOVE;
        });
    }

    _publish(session) {
        const {ECal, ICal} = session;
        const lists = [...session.lists.values()].filter(list => list.ready && !list.closed);
        this.loading = [...session.lists.values()].some(list => !list.ready && !list.closed && !list.tries);
        this.lists = lists.map(list => ({id: list.id, name: list.name, local: list.local, google: list.google,
            writable: !list.client.is_readonly()})).sort((a, b) => a.name.localeCompare(b.name));
        const records = [];
        for (const list of lists) {
            const detached = new Map();
            for (const component of list.objects.values()) {
                const rid = ECal.util_component_get_recurid_as_string(component);
                if (rid) {
                    const uid = component.get_uid();
                    if (!detached.has(uid))
                        detached.set(uid, new Set());
                    detached.get(uid).add(rid);
                }
            }
            for (let component of list.objects.values()) {
                let occurrence = null;
                const master = !ECal.util_component_get_recurid_as_string(component) && ECal.util_component_has_recurrences(component);
                if (master) {
                    occurrence = nextOccurrence(component, ICal, detached.get(component.get_uid()) ?? new Set());
                    if (occurrence)
                        component = taskOccurrence(component, occurrence, ICal);
                    else {
                        const start = component.get_dtstart();
                        if (start && start.is_valid_time() && !start.is_null_time())
                            continue;
                    }
                }
                const record = taskRecord(component, list.id, ICal, id => list.zones.get(id));
                if (record) {
                    const pending = session.pending.get(record.id);
                    records.push({...record, occurrence,
                        writable: !list.client.is_readonly() && !pending && (!master || !!occurrence), ...pending});
                }
            }
        }
        this.records = records;
        for (const update of [...this._users])
            update();
    }

    async toggle(id, failed) {
        const session = this._session;
        const record = this.records.find(row => row.id === id);
        if (!session || !record?.writable)
            return;
        const list = session.lists.get(record.list);
        if (!list || list.closed || session.pending.has(id))
            return;
        const {ECal, ICal} = session, now = this.now(), done = !record.done;
        const previous = list.objects.get(id);
        session.pending.set(id, {pending: true, wasDone: record.done, done, completed: done ? {instant: now.to_unix()} : null});
        list.operations++;
        this._publish(session);
        try {
            const component = await this._componentForWrite(list, record, ECal, ICal);
            if (list.closed)
                return;
            if (!component)
                throw new Error('Reminder is missing');
            setTaskCompletion(component, done, now, ICal);
            const saved = await call(list.client, 'modify_object', component,
                ECal.ObjModType.THIS, ECal.OperationFlags.NONE, list.cancellable);
            if (list.closed)
                return;
            if (!saved)
                throw new Error('Reminder did not save');
            // The view may have delivered the authoritative update before the method reply.
            if (list.objects.get(id) === previous)
                list.objects.set(id, component);
        } catch {
            if (!list.closed)
                failed();
        } finally {
            session.pending.delete(id);
            list.operations--;
            if (list.closed)
                this._disposeList(list);
            else
                this._publish(session);
        }
    }

    async _componentForWrite(list, record, ECal, ICal) {
        // Fetch the latest version, including properties outside the widget's model.
        if (!record.occurrence) {
            const [ok, original] = await call(list.client, 'get_object', record.uid, record.rid || null, list.cancellable);
            return !list.closed && ok && original ? original.clone() : null;
        }
        const [ok, series] = await call(list.client, 'get_objects_for_uid', record.uid, list.cancellable);
        if (list.closed || !ok)
            return null;
        let master = null;
        for (const entry of series ?? []) {
            const component = entry.get_icalcomponent();
            const rid = ECal.util_component_get_recurid_as_string(component);
            if (rid === record.rid)
                return component.clone();
            if (!rid)
                master = component;
        }
        // Materialize a detached copy before changing its completion fields. The
        // master, including its recurrence rules, is never sent to modify_object.
        return master ? taskOccurrence(master, record.occurrence, ICal) : null;
    }

    async add(id, task) {
        const session = this._session;
        const list = session?.lists.get(id);
        if (!list?.ready || list.closed || list.client.is_readonly())
            return false;
        const text = taskIcal({...task, time: list.local ? task.time : null}, {now: this.now(), uid: GLib.uuid_string_random()});
        if (!text)
            return false;
        const {ECal, ICal} = session;
        const component = ICal.Component.new_from_string(text);
        list.operations++;
        try {
            const [ok, uid] = await call(list.client, 'create_object', component, ECal.OperationFlags.NONE, list.cancellable);
            return !list.closed && ok && !!uid;
        } catch {
            return false;
        } finally {
            list.operations--;
            if (list.closed)
                this._disposeList(list);
        }
    }
}

export const remindersSource = new RemindersSource();
