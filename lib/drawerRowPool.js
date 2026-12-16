const LIMIT = 64;
const WEB_ROWS = new Set(['web-header', 'web-query', 'web-prompt', 'web']);
const PREFIXES = ['applications:', 'andromeda-settings:', 'quick-settings:', 'launch:', 'windows:'];

// Only detached rows count against the limit. Taking and returning a row
// moves it to the newest end of the map.
export class DrawerRowPool extends Map {
    accepts(key) {
        return WEB_ROWS.has(key) || PREFIXES.some(prefix => key.startsWith(prefix));
    }

    take(key) {
        const row = this.get(key);
        this.delete(key);
        return row;
    }

    park(key, row) {
        this.set(key, row);
        if (this.size > LIMIT)
            this.take(this.keys().next().value).destroy();
    }

    purge(closed = null) {
        for (const [key, row] of this) {
            if (!closed || key.startsWith('windows:') && closed(row._drawerIdentity))
                this.take(key).destroy();
        }
    }
}
