import Clutter from 'gi://Clutter';
import St from 'gi://St';

// The native gesture owns timing, touch tracking and cancellation on scroll slop.
// A desktop DnD companion must keep tracking the original sequence until recognition.
export function widgetLongPress(actor, shouldHandle, recognize, startGesture = null) {
    const hold = new Clutter.LongPressGesture({required_button: Clutter.BUTTON_PRIMARY,
        long_press_duration_ms: 400, cancel_threshold: St.Settings.get().drag_threshold});
    if (startGesture)
        hold.can_not_cancel(startGesture);
    hold.connectObject('should-handle-sequence', shouldHandle, 'recognize', () => recognize(hold), actor);
    actor.add_action_full('andromeda-widget-hold', Clutter.EventPhase.CAPTURE, hold);
    return hold;
}
