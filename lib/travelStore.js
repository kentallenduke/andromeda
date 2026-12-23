import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectory, io} from './desktopStore.js';
import {plausibleSeconds, validCoordinates} from './travelTime.js';

const VERSION = 1;
const SERVICES = ['address', 'car', 'transit'];
const integer = value => Number.isSafeInteger(value) && value >= 0;
const entries = object => object && typeof object === 'object' && !Array.isArray(object) ? Object.entries(object) : [];
const dictionary = (object, keep) => Object.assign(Object.create(null), Object.fromEntries(entries(object).filter(keep)));

export function emptyTravelData() {
    return {version: VERSION, cleared: 0, places: Object.create(null), misses: Object.create(null),
        cars: Object.create(null), counts: null, waits: Object.create(null)};
}

export function clearTravelPlaces(data, cleared) {
    data.cleared = cleared;
    data.places = Object.create(null);
    data.misses = Object.create(null);
    data.cars = Object.create(null);
}

export function readTravelData(text) {
    try {
        const data = JSON.parse(text);
        if (data?.version > VERSION)
            return null;
        if (data?.version !== VERSION)
            return emptyTravelData();
        const {counts} = data;
        return {
            version: VERSION, cleared: integer(data.cleared) ? data.cleared : 0,
            places: dictionary(data.places, ([, place]) => validCoordinates(place) && typeof place.name === 'string' && place.name),
            misses: dictionary(data.misses, ([, expiry]) => integer(expiry)),
            cars: dictionary(data.cars, ([, car]) => typeof car?.place === 'string' &&
                integer(car.expiry) && plausibleSeconds(car.seconds)),
            counts: typeof counts?.day === 'string' && integer(counts.address) && integer(counts.route) ? counts : null,
            waits: dictionary(data.waits, ([service, wait]) => SERVICES.includes(service) && wait?.steps >= 1 &&
                wait.steps <= 4 && integer(wait.steps) && integer(wait.until) && integer(wait.offUntil)),
        };
    } catch {
        return emptyTravelData();
    }
}

// A replacement source in the same process loads after the previous source's final save.
let pending = Promise.resolve();

export function travelStore(path = `${GLib.get_user_data_dir()}/andromeda/travel.json`) {
    const file = Gio.File.new_for_path(path);
    return {
        load() {
            const loaded = pending.then(async () => {
                try {
                    const [bytes] = await io(file, 'load_bytes_async', 'load_bytes_finish', null);
                    return readTravelData(new TextDecoder().decode(bytes.get_data()));
                } catch (error) {
                    return error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)
                        ? emptyTravelData() : null;
                }
            });
            pending = loaded;
            return loaded;
        },
        save(data) {
            const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(data)));
            pending = pending.then(async () => {
                try {
                    await ensureDirectory(file.get_parent());
                    await io(file, 'replace_contents_bytes_async', 'replace_contents_finish', bytes, null, false,
                        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                    return true;
                } catch {
                    // Never log saved travel data or a filesystem error that might contain it.
                    return false;
                }
            });
            return pending;
        },
    };
}
