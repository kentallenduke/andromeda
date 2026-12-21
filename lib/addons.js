export const ADDONS = [
    {
        id: 'agents',
        pageName: 'agents',
        name: 'Agents',
        title: 'Agents',
        experimental: true,
        subtitle: 'See what Claude Code, Codex and Antigravity are doing, in the top bar',
        icon: 'andromeda-agents-symbolic',
        key: 'addon-agents',
        page: '../settings/addons/agents.js',
    },
];

export function loadAddon(addon) {
    return import(addon.page);
}
