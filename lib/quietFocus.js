import GObject from 'gi://GObject';
import St from 'gi://St';

// These containers hold key focus without styling it. St's key-focus-in
// would add :focus and restyle every widget below the container.
export const QuietFocusWidget = GObject.registerClass(
class QuietFocusWidget extends St.Widget {
    vfunc_key_focus_in() {}
});

export const QuietFocusBoxLayout = GObject.registerClass(
class QuietFocusBoxLayout extends St.BoxLayout {
    vfunc_key_focus_in() {}
});

// The same for a stock container: this runs before St's own handler and stops it.
export function quietFocus(actor, owner) {
    actor.connectObject('key-focus-in',
        () => GObject.signal_stop_emission_by_name(actor, 'key-focus-in'), owner);
}
