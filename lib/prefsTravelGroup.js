import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {forgetSavedTravelPlaces, searchStartingAddress} from './travelSettings.js';

export function createTravelGroup(settings, pages, {Adw, Gtk}) {
    const enabled = pages._switch(settings, 'glance-travel', 'Time to leave',
        "Sends your location and the event's address to a routing service");
    const mode = pages._choice(settings, 'glance-travel-mode', 'Travel by', '', [['car', 'Car'], ['transit', 'Public transit']]);
    const start = pages._choice(settings, 'glance-travel-start', 'Start from', '',
        [['location', 'Current location'], ['address', 'An address']]);
    const addressKey = 'glance-travel-start-address', placeKey = 'glance-travel-start-place';
    const address = new Adw.EntryRow({title: 'Starting address', text: settings.get_string(addressKey), show_apply_button: true});
    const reply = new Adw.ActionRow({visible: false, use_markup: false});
    const showReply = text => {
        reply.subtitle = text;
        reply.visible = address.visible && !!text;
    };
    const savedAddress = () => settings.get_value(placeKey).deep_unpack()[0];
    const clear = new Adw.ActionRow({title: 'Clear saved places'});
    const clearButton = new Gtk.Button({label: 'Clear', valign: Gtk.Align.CENTER});
    clear.add_suffix(clearButton);
    clear.activatable_widget = clearButton;
    const links = new Adw.ActionRow({title: 'Map and transit links',
        subtitle: `<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a> · <a href="https://transitous.org/sources">Transit data sources</a>`});

    let pending = null;
    const sync = () => {
        if (enabled.active && !settings.get_boolean('glance-travel-asked'))
            settings.set_boolean('glance-travel-asked', true);
        mode.visible = start.visible = clear.visible = links.visible = enabled.active;
        address.visible = enabled.active && start.selected === 1;
        if (!address.visible)
            pending?.cancel();
        showReply(savedAddress());
    };
    enabled.connect('notify::active', sync);
    start.connect('notify::selected', sync);
    address.connect('changed', () => showReply(address.text === settings.get_string(addressKey) ? savedAddress() : ''));
    sync();
    address.connect('apply', async () => {
        if (pending || !address.visible)
            return;
        const text = address.text.trim();
        if (!text || Array.from(text).length > 200) {
            showReply("Couldn't find this address");
            return;
        }
        const request = new Gio.Cancellable();
        const window = address.get_root();
        let closed = false;
        const closeId = window.connect('close-request', () => {
            closed = true;
            request.cancel();
            window.disconnect(closeId);
            return false;
        });
        pending = request;
        address.sensitive = clearButton.sensitive = false;
        showReply('Looking up this address…');
        const [kind, match] = await searchStartingAddress(text, request);
        pending = null;
        if (closed)
            return;
        window.disconnect(closeId);
        address.sensitive = clearButton.sensitive = true;
        if (request.is_cancelled() || kind === 'cancelled') {
            showReply(savedAddress());
            return;
        }
        if (kind === 'match' && settings.set_string(addressKey, text) &&
            settings.set_value(placeKey, new GLib.Variant('(sdd)', match))) {
            showReply(match[0]);
        } else {
            showReply(kind === 'no-address' ? "Couldn't find this address"
                : kind === 'offline' ? "You're offline" : "Travel times aren't available right now");
        }
    });
    clearButton.connect('clicked', async () => {
        const window = clear.get_root();
        let closed = false;
        const closeId = window.connect('close-request', () => {
            closed = true;
            window.disconnect(closeId);
            return false;
        });
        clearButton.sensitive = address.sensitive = false;
        const cleared = await forgetSavedTravelPlaces(settings);
        if (!closed)
            window.disconnect(closeId);
        if (cleared) {
            settings.reset(addressKey);
            settings.reset(placeKey);
        }
        if (closed)
            return;
        if (cleared) {
            address.text = '';
            showReply('');
        }
        clear.subtitle = cleared ? 'Saved places cleared' : "Couldn't clear saved places";
        clearButton.sensitive = address.sensitive = true;
    });
    const description = ['When you press Travel time on an event, its address goes to OpenStreetMap Nominatim. So does a starting address you enter here.',
        "Before events at places you've looked up, your rounded location and the place go to routing.openstreetmap.de for driving or to Transitous for public transit.",
        'These services see your IP address and may keep logs for a few days.',
        'Nothing is sent while this is off or the screen is locked.'].join(' ');
    return pages._group('Time to leave', [enabled, mode, start, address, reply, clear, links], description);
}
