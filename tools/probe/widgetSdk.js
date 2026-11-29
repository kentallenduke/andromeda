import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Run only in the probe's private data/cache roots. Every filesystem operation is
// asynchronous or delegated to the package worker, as in the real install flow.
export async function widgetSdk(ext, check, {out, poll, paintFrame}) {
    const {thirdPartyWidgets} = await import(`file://${ext.path}/lib/widgets/thirdParty.js`);
    const {packageProcess} = await import(`file://${ext.path}/lib/widgets/thirdPartyIO.js`);
    const {io} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const feature = ext.stateObj._features.get('desktop');
    const sample = `${ext.path}/docs/widgets/samples/com.andromeda.sample.Hello`;
    const kind = 'x:com.andromeda.sample.Hello';
    const cache = `${out}/widget-sdk`;
    await thirdPartyWidgets.rescan();
    check('widget SDK: isolated sample id is free', !thirdPartyWidgets.definitions.some(entry => entry.kind === kind));
    const staged = await packageProcess('prepare', [sample, cache]);
    let picker, view, installed;
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const openPicker = async () => {
        picker = feature.openWidgetPicker();
        if (!picker) throw new Error('Widget picker is unavailable');
        picker.connect('destroy', () => { picker = null; });
        await picker.ready;
        if (!await poll(() => !picker || picker._closing || picker.mapped, 3000, 30) || !picker?.mapped || picker._closing)
            throw new Error('Widget picker did not stay open');
    };
    const prepareCard = async path => {
        await picker._prepareInstall(Gio.File.new_for_path(path).get_uri());
        const card = picker && !picker._closing ? picker.grid.get_first_child() : null;
        if (!card) throw new Error('Widget picker closed while preparing the install card');
        return walk(card);
    };
    const installButton = actors => actors.find(actor => actor instanceof St.Button && actor.label === 'Install');
    try {
        await openPicker();
        const card = await prepareCard(staged.folder);
        const developer = card.find(actor => actor.accessible_name === 'Developer mode');
        check('widget SDK: folder card offers an unchecked switch', developer?.child.get_last_child().state === false);
        const install = installButton(card);
        if (!developer || !install) throw new Error('Widget install card is missing its controls');
        developer.emit('clicked', 1);
        check('widget SDK: switch enables developer mode', developer.child.get_last_child().state === true);
        install.emit('clicked', 1);
        const finished = await poll(() => !picker || picker._closing ||
            (!picker._installBusy && thirdPartyWidgets.definitions.some(entry => entry.kind === kind)), 5000, 30);
        installed = thirdPartyWidgets.definitions.find(entry => entry.kind === kind);
        check('widget SDK: linked install is discovered', installed?.linkedTo === staged.folder);
        if (!finished || !picker || picker._closing || !installed)
            throw new Error('Widget picker did not finish the linked install');
        picker.destroy();
        view = installed.create({noteItem: {id: 'sdk-probe-instance', w: 2, h: 1}, config: {}});
        view.set_position(100, 100); view.set_size(384, 192); Main.uiGroup.add_child(view);
        await paintFrame();
        const edited = JSON.stringify({format: 1, layouts: {'2x1': {type: 'text', text: 'Live SDK edit', style: 'title'}}});
        await io(Gio.File.new_for_path(`${staged.folder}/layout.json`), 'replace_contents_bytes_async', 'replace_contents_finish',
            new GLib.Bytes(new TextEncoder().encode(edited)), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        await poll(() => view._document?.layouts['2x1']?.text === 'Live SDK edit', 5000, 30);
        check('widget SDK: directory monitor updates real actors', walk(view).some(actor => actor instanceof St.Label && actor.text === 'Live SDK edit'));
        view.about();
        const about = [...view._dialogs][0];
        check('widget SDK: About names the linked source', walk(about.contentLayout).some(actor => actor instanceof St.Label && actor.text === `Linked to ${staged.folder}`));
        about.destroy();
        view.destroy(); view = null;
        await thirdPartyWidgets.remove(installed); installed = null;
        await thirdPartyWidgets.rescan();
        check('widget SDK: Remove preserves the source folder', !!(await packageProcess('inspect', [staged.folder])).manifest &&
            !thirdPartyWidgets.definitions.some(entry => entry.kind === kind));
        await openPicker();
        const archive = await prepareCard(`${sample}.andromeda-widget`);
        check('widget SDK: archive card hides Developer mode', !!installButton(archive) &&
            !archive.some(actor => actor.accessible_name === 'Developer mode'));
    } finally {
        picker?.destroy(); view?.destroy();
        installed ??= thirdPartyWidgets.definitions.find(entry => entry.kind === kind);
        if (installed) { await thirdPartyWidgets.remove(installed); await thirdPartyWidgets.rescan(); }
        await packageProcess('cleanup', [staged.temporary, cache]);
    }
}
