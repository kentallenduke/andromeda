export function markUsed(settings, id) {
    const used = settings.get_strv('tips-used');
    if (!used.includes(id))
        settings.set_strv('tips-used', [...used, id]);
}
