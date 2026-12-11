import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {barSizeFor, effectiveBarSetting} from '../../lib/barSize.js';

export function expectedTopBarHeights(settings, monitor = Main.layoutManager.primaryMonitor) {
    const size = settings === null ? 'normal' : barSizeFor(effectiveBarSetting(settings, Main.sessionMode.currentMode), monitor);
    const compact = size === 'compact';
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const textScale = desktop.get_double('text-scaling-factor');
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const minimum = compact ? 20 : 24;
    const inset = (compact ? 4 : 6) * scale;
    const highlight = Math.round(minimum * Math.max(1, textScale)) * scale;
    return {compact, textScale, scale, highlight, inset, bar: highlight + 2 * inset};
}
