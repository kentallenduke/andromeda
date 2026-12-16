import Mtk from 'gi://Mtk';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export function kickFrame() {
    // Only views with damage emit after-paint. An offscreen, clipped or empty actor
    // can leave a view with no damage, so queue one pixel at each monitor's origin.
    for (const {x, y} of Main.layoutManager.monitors)
        global.stage.queue_redraw_with_clip(new Mtk.Rectangle({x, y, width: 1, height: 1}));
}
