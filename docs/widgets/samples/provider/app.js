#!/usr/bin/env -S gjs -m
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

const NAME = 'org.andromeda.SampleCounter';
const PATH = '/org/gnome/Andromeda/WidgetProvider';
const XML = `<node><interface name="org.gnome.Andromeda.WidgetProvider1">
<method name="GetLayout"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="(ii)" direction="in"/><arg type="a{sv}" direction="in"/><arg type="s" direction="out"/></method>
<method name="Activate"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="InstanceAdded"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="InstanceRemoved"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
<method name="Configure"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
</interface></node>`;
const states = new Map();
const value = (config, key, fallback) => config[key]?.deep_unpack() ?? fallback;
function stateFor(instance, config = {}) {
    let state = states.get(instance);
    if (!state) { state = {count: 0, step: 1}; states.set(instance, state); }
    state.step = Math.max(1, Math.min(100, value(config, 'step', state.step)));
    return state;
}
function layout(state) {
    const title = {type: 'text', text: 'Sample Counter', style: 'title'};
    const count = {type: 'text', id: 'count', text: String(state.count), style: 'display', color: 'primary'};
    const buttons = {type: 'row', spacing: 8, children: [
        {type: 'button', label: '−', action: {type: 'activate', id: 'minus'}, style: 'tonal'},
        {type: 'button', label: '+', action: {type: 'activate', id: 'plus'}}]};
    return JSON.stringify({format: 1, layouts: {
        '2x1': {type: 'row', padding: 16, spacing: 12, children: [count, buttons]},
        '2x2': {type: 'column', padding: 16, spacing: 8, children: [title, count, buttons]},
        '4x3': {type: 'column', padding: 24, spacing: 16, children: [title, count,
            {type: 'text', text: `Step size: ${state.step}`, style: 'body'}, buttons]},
    }});
}
function push(connection, instance, state) {
    connection.call('org.gnome.Andromeda.Widgets', '/org/gnome/Andromeda/Widgets', 'org.gnome.Andromeda.Widgets1',
        'Update', new GLib.Variant('(ss)', [instance, layout(state)]), null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null,
        (bus, result) => { try { bus.call_finish(result); } catch (error) { console.warn(error.message); } });
}

const Counter = GObject.registerClass(
class Counter extends Adw.Application {
    _init() { super._init({application_id: NAME, flags: Gio.ApplicationFlags.FLAGS_NONE}); this._dialogs = new Set(); }

    vfunc_dbus_register(connection, path) {
        if (!super.vfunc_dbus_register(connection, path)) return false;
        this._export = Gio.DBusExportedObject.wrapJSObject(XML, {
            GetLayout: (_widget, instance, _spans, config) => layout(stateFor(instance, config)),
            InstanceAdded: (_widget, instance, config) => {
                if (!states.has(instance)) this.hold();
                stateFor(instance, config);
            },
            InstanceRemoved: (_widget, instance) => { if (states.delete(instance)) this.release(); },
            Activate: (_widget, instance, id, params) => {
                const state = stateFor(instance, params);
                state.count += (id === 'minus' ? -1 : 1) * state.step;
                push(connection, instance, state);
                // Configure presents a window; +/- only updates the widget.
                this.lastActivationToken = value(params, 'activation-token', '');
            },
            ConfigureAsync: ([_widget, instance], invocation) => this._configure(instance, invocation),
        });
        this._export.export(connection, PATH);
        return true;
    }

    vfunc_dbus_unregister(connection, path) {
        this._export?.unexport(); this._export = null;
        super.vfunc_dbus_unregister(connection, path);
    }

    _configure(instance, invocation) {
        const state = stateFor(instance);
        const window = new Adw.ApplicationWindow({application: this, title: 'Customize counter', default_width: 320, default_height: 200});
        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 16,
            margin_top: 24, margin_bottom: 24, margin_start: 24, margin_end: 24});
        content.append(new Gtk.Label({label: 'Step size'}));
        const step = Gtk.SpinButton.new_with_range(1, 100, 1); step.value = state.step; content.append(step);
        const save = new Gtk.Button({label: 'Save', css_classes: ['suggested-action']}); content.append(save);
        window.set_content(content);
        let answered = false;
        save.connect('clicked', () => { state.step = step.get_value_as_int(); window.close(); });
        window.connect('close-request', () => {
            if (!answered) {
                answered = true;
                invocation.return_value(new GLib.Variant('(a{sv})', [{step: new GLib.Variant('i', state.step)}]));
            }
            this._dialogs.delete(window);
            return false;
        });
        this._dialogs.add(window); window.present();
    }

    vfunc_activate() {
        const window = new Adw.ApplicationWindow({application: this, title: 'Sample Counter', default_width: 360, default_height: 180});
        window.set_content(new Gtk.Label({label: 'Add Counter from Andromeda’s widget picker.\nUse +/− or Customize in its item menu.'}));
        window.present();
    }
});
new Counter().run(ARGV);
