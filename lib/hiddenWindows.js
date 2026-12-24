// Andromeda's own invisible drag surfaces.
export function isHelperWindow(window) {
    return [window.get_gtk_application_id(), window.get_wm_class()].some(id =>
        /^org\.gnome\.shell\.extensions\.andromeda\.(totedrag|desktopdrop)$/i.test(id || '')) ||
        window.get_wm_class() === 'gjs' &&
        ['Andromeda Stash drag surface', 'Andromeda desktop drop target'].includes(window.get_title());
}
