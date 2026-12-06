import Gio from 'gi://Gio';

export function launchTips(extensionPath, ...args) {
    return Gio.Subprocess.new(['gjs', '-m', `${extensionPath}/tips/main.js`, ...args], Gio.SubprocessFlags.NONE);
}
