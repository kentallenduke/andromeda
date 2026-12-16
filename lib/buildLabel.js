import Gio from 'gi://Gio';

import {readBuildCommit} from './updateState.js';

// extension.js loads this module at startup, before an update can replace build-info.json under the running code.
export const runningCommit = readBuildCommit(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path());

export function buildLabelText(versionName, commit) {
    const nightly = /^nightly-(\d{8}(?:-\d+)?)$/.exec(versionName);
    if (!nightly)
        return null;
    const name = `Andromeda Nightly ${nightly[1]}`;
    return commit ? `${name} · ${commit.slice(0, 9)}` : name;
}

export function runningBuildLabel(metadata) {
    return buildLabelText(metadata['version-name'], runningCommit);
}
