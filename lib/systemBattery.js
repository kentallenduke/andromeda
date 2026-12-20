import GLib from 'gi://GLib';

function readText(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]).trim();
    } catch {
        return '';
    }
}

export function hasBattery(root = '/sys/class/power_supply') {
    let directory;
    try {
        directory = GLib.Dir.open(root, 0);
    } catch {
        return false;
    }
    try {
        for (let name; (name = directory.read_name()) !== null;) {
            const path = `${root}/${name}`;
            if (readText(`${path}/type`) === 'Battery' && readText(`${path}/scope`) !== 'Device')
                return true;
        }
        return false;
    } finally {
        directory.close();
    }
}
