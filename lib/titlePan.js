import Clutter from 'gi://Clutter';
import St from 'gi://St';

export function animationsEnabled() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

export function panLabel(label, overflow, rtl) {
    label.translation_x = rtl ? -overflow : 0;
    label.ease({translation_x: rtl ? 0 : -overflow, delay: 400,
        duration: Math.max(overflow * 30, 1000),
        mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true});
}
