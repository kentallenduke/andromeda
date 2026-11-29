// Extra managers whose sources live in the top bar. Most indicators use the
// stock panel manager; Stash also has a manager for its preview/context menus.
const managers = new Set();
const observers = new Set();

export function registerPanelMenuManager(manager) {
    managers.add(manager);
    for (const observer of observers)
        observer(manager, true);
    return () => {
        managers.delete(manager);
        for (const observer of observers)
            observer(manager, false);
    };
}

export function watchPanelMenuManagers(observer) {
    observers.add(observer);
    for (const manager of managers)
        observer(manager, true);
    return () => observers.delete(observer);
}
