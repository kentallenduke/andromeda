import St from 'gi://St';

// St 51's trough and handle are siblings. Mirror the handle's state on their
// scrollbar so CSS can widen both, including while dragging outside the card.
export function bindCardScrollbar(scrollView) {
    const bindings = [];
    for (const bar of scrollView.get_children()) {
        if (!(bar instanceof St.ScrollBar))
            continue;
        const handle = bar.get_children().find(child => child.has_style_class_name('vhandle'));
        if (!handle)
            continue;
        const sync = () => {
            if (handle.has_style_pseudo_class('hover') || handle.has_style_pseudo_class('active'))
                bar.add_style_pseudo_class('wide');
            else
                bar.remove_style_pseudo_class('wide');
        };
        handle.connectObject('notify::pseudo-class', sync, scrollView);
        bindings.push({bar, handle});
        sync();
    }
    // A borrowed stock scroll view survives the feature that styled it.
    return () => {
        for (const {bar, handle} of bindings) {
            handle.disconnectObject(scrollView);
            bar.remove_style_pseudo_class('wide');
        }
    };
}
