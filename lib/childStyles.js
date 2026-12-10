import St from 'gi://St';

function setChildPseudoClass(child, name, enabled) {
    if (enabled)
        child.add_style_pseudo_class(name);
    else if (child.has_style_pseudo_class(name))
        child.remove_style_pseudo_class(name);
}

// Seed St's child pseudo-classes while the new subtree is still unmapped.
// Use each child's own visibility, including inside hidden scroll buttons.
// Clear stale flags when the subtree changed in the same turn it is shown,
// before St's idle had a chance to update them.
export function settleChildStyles(parent) {
    const children = parent.get_children();
    if (parent instanceof St.Widget) {
        const first = children.find(child => child.visible);
        const last = children.findLast(child => child.visible);
        for (const child of children) {
            if (child instanceof St.Widget) {
                setChildPseudoClass(child, 'first-child', child === first);
                setChildPseudoClass(child, 'last-child', child === last);
            }
        }
    }
    for (const child of children)
        settleChildStyles(child);
}
