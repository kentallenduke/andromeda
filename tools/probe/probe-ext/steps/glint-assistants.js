import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    log,
    magicPointerDesktop,
    magicPointerUntil,
    magicPointerUsesSystemCursor,
    probeScale,
    wait,
} from '../common.js';

// PROBE_MODE=magic-pointer-assistants: setup and website hand-off, no remote requests.
async function magicPointerAssistants(ext, check) {
    check('assistants: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const restoreScale = await probeScale(check);
    await magicPointerDesktop(ext, check, 'assistants');
    const {ASSISTANTS, WEB_ASSISTANTS} = await import(`file://${ext.path}/lib/assistants.js`);
    check('assistants: exactly three website providers in order',
        WEB_ASSISTANTS.map(provider => provider.id).join(',') === 'gemini,chatgpt,claude' &&
        WEB_ASSISTANTS.every(provider => Object.keys(provider).sort().join(',') === 'id,name,palette,webUrl') &&
        ASSISTANTS.at(-1).id === 'local' && !ASSISTANTS.at(-1).webUrl);
    check('assistants: each provider has four palette colors', ASSISTANTS.every(provider =>
        Array.isArray(provider.palette) && provider.palette.length === 4 &&
        provider.palette.every(color => /^#[0-9a-f]{6}$/i.test(color))));
    const settings = ext.stateObj._settings;
    const enabled = settings.get_boolean('magic-pointer-enabled');
    const wiggle = settings.get_boolean('magic-pointer-wiggle');
    const shake = settings.get_user_value('cursor-shake-enabled');
    const sensitivity = settings.get_int('magic-pointer-sensitivity');
    const setupDone = settings.get_boolean('magic-pointer-setup-done');
    const assistant = settings.get_string('magic-pointer-assistant');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    let buttonDown = false;
    const click = async (root, find, name) => {
        let actor;
        await magicPointerUntil(check, `assistants click: ${name} allocated`, () => {
            actor = walk(root).find(find);
            return actor?.mapped && actor.reactive && actor.has_allocation();
        });
        // Only scroll an ancestor of the target; the prompt's thumbnail scroll
        // view, for example, does not contain its Send button.
        let scroll = actor.get_parent();
        while (scroll && !(scroll instanceof St.ScrollView))
            scroll = scroll.get_parent();
        if (scroll) {
            ensureActorVisibleInScrollView(scroll, actor);
            await wait(200);
        }
        const [ax, ay] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        const x = ax + width / 2, y = ay + height / 2;
        // Repeat the motion to warm up a newly created virtual pointer, as in mp-diag.
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(now(), x, y);
            await wait(80);
        }
        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        check(`assistants click: ${name} receives pointer`, hit === actor || !!hit && actor.contains(hit), {x, y});
        buttonDown = true;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(90);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        buttonDown = false;
        await wait(180);
    };
    let feature = null;
    try {
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        feature = ext.stateObj._features.get('magic-pointer');
        const overlay = feature._overlay;
        const windows = overlay._assistantWindows;
        // Stub only the process launcher: exercise PNG saving, JSON-lines and lifetime.
        let spawned = 0;
        let killed = false;
        // GJS can't read a MemoryOutputStream's buffer (get_data() is a raw pointer): record writes.
        let written = '';
        const sent = {
            write_all_async: (bytes, _priority, _cancellable, callback) => {
                written += new TextDecoder().decode(bytes);
                callback(sent, null);
            },
            write_all_finish: () => [true, 0],
            close_async: (_priority, _cancellable, callback) => callback?.(sent, null),
            close_finish: () => true,
        };
        const spawnWebHelper = windows._spawnWebHelper;
        const paths = [];
        windows._spawnWebHelper = engine => {
            spawned++;
            // Keep the shell's stdout open while cat drains stdin; exec would
            // replace stdout with /dev/null and end the helper's ready stream.
            const ready = engine === 'chromium'
                ? 'printf \'{"engine":"chromium","pid":%s,"browser":"Probe"}\\n\' "$$"'
                : 'printf \'{"webkit":true}\\n\'';
            const stub = Gio.Subprocess.new(['sh', '-c', `${ready}; cat >/dev/null`],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            return {
                get_identifier: () => stub.get_identifier(),
                get_stdin_pipe: () => sent,
                get_stdout_pipe: () => stub.get_stdout_pipe(),
                wait_async: (...args) => stub.wait_async(...args),
                force_exit: () => {
                    killed = true;
                    stub.get_stdin_pipe().close(null);
                    stub.force_exit();
                },
            };
        };
        try {
            for (const [turn, provider] of WEB_ASSISTANTS.entries()) {
                const tag = `assistants setup ${provider.id}`;
                settings.set_boolean('magic-pointer-setup-done', false);
                settings.set_boolean('magic-pointer-wiggle', false);
                settings.set_int('magic-pointer-sensitivity', 2);
                feature.toggle();
                await magicPointerUntil(check, `${tag}: overlay opened`,
                    () => !!overlay._grab && !!overlay._setupFlow?.actor?.mapped && overlay._root.opacity > 0,
                    () => ({root: !!overlay._root, active: feature._active, modals: Main.modalCount}));
                const monitor = overlay._monitor;
                const setup = overlay._setupFlow;
                check(`${tag}: prompt deferred, width and intro`, !overlay._prompt && setup._step === 0 &&
                    setup.actor.width === 396 * overlay._scale && setup._banner._scene === 'pointer');
                await click(setup.actor, actor => actor.label === 'Turn on', `${provider.name} Turn on`);
                check(`${tag}: real Turn on click advances`, setup._step === 1);
                const rows = walk(setup.actor).filter(actor => actor.accessible_role === Atk.Role.RADIO_BUTTON);
                check(`${tag}: exactly three assistant rows`,
                    rows.map(actor => actor.accessible_name).join(',') === WEB_ASSISTANTS.map(item => item.name).join(','));
                check(`${tag}: no credential UI`, walk(setup.actor).every(actor =>
                    !(actor instanceof St.Entry) && !(actor.label ?? '').includes('Get a key')));
                await click(setup.actor, actor => actor.accessible_role === Atk.Role.RADIO_BUTTON &&
                    actor.accessible_name === provider.name, `${provider.name} provider`);
                const selected = rows.filter(actor => actor.has_style_pseudo_class('checked') &&
                    actor.get_accessible().ref_state_set().contains_state(Atk.StateType.CHECKED));
                check(`${tag}: real provider click selects assistant`, setup._provider.id === provider.id &&
                    selected.length === 1 && selected[0].accessible_name === provider.name);
                await click(setup.actor, actor => actor.label === 'Next', `${provider.name} Next`);
                check(`${tag}: Next saves assistant and shows sign-in`, setup._step === 2 &&
                    settings.get_string('magic-pointer-assistant') === provider.id);
                await click(setup.actor, actor => actor.label === 'Skip', `${provider.name} Skip sign-in`);
                // Rev AT paints the provider pill as part of the permission banner's wiggle scene.
                check(`${tag}: Skip shows permission`, setup._step === 3 &&
                    setup._banner?._scene === 'wiggle' && setup._banner._provider.id === provider.id);
                if (turn === 0) {
                    await click(setup.actor, actor => actor.label === "Don't allow", "Don't allow");
                    check(`${tag}: wiggle opt out leaves shake on`, !settings.get_boolean('magic-pointer-wiggle') &&
                        settings.get_boolean('cursor-shake-enabled') && setup._step === 4);
                    await click(setup.actor, actor => actor.label === 'Back', 'Back');
                }
                await click(setup.actor, actor => actor.label === 'Allow', `${provider.name} Allow`);
                check(`${tag}: real Allow click advances to trial`, setup._step === 4 && settings.get_boolean('magic-pointer-wiggle') &&
                    !settings.get_boolean('cursor-shake-enabled') && !!setup._detector &&
                    setup._banner?._scene === 'try' && setup._banner._detector === setup._detector &&
                    setup._banner._provider.id === provider.id);
                const slider = setup._slider;
                await click(setup.actor, actor => actor.accessible_name === 'Decrease sensitivity', `${provider.name} decrease sensitivity`);
                check(`${tag}: sensitivity stored`, slider.level === 1 && settings.get_int('magic-pointer-sensitivity') === 1);
                await click(setup.actor, actor => actor.accessible_name === 'Increase sensitivity', `${provider.name} increase sensitivity`);
                check(`${tag}: sensitivity restored`, slider.level === 2 && settings.get_int('magic-pointer-sensitivity') === 2);
                const body = setup._status.text;
                // Trial clicks suppress the detector for 300ms; use its monotonic clock.
                await wait(320);
                const wiggleStart = now() / 1000;
                setup._detector.reset();
                for (let i = 0; i <= 7; i++)
                    setup._detector.feed(i % 2 * 40, 0, wiggleStart + i * 60, false);
                check(`${tag}: wiggle trial feedback preserves body`, setup._banner._chip?.visible && setup._status.text === body);
                await click(setup.actor, actor => actor.label === 'Done', `${provider.name} Done`);
                await magicPointerUntil(check, `${tag}: Done records completion and selects normally`, () =>
                    settings.get_boolean('magic-pointer-setup-done') && !setup._detector && !overlay._setup &&
                    !!overlay._hint?.visible && overlay._selections.length === 0 &&
                    magicPointerUsesSystemCursor(overlay));
                await overlay._select({x: monitor.x + 40, y: monitor.y + 80, width: 80, height: 80});
                await overlay._select({x: monitor.x + 140, y: monitor.y + 80, width: 40, height: 40}, true);
                // Rev G: the hint's light is on its fill surface and selections keep no light.
                check(`assistants web: provider reaches edge, highlight and hint lights ${provider.id}`,
                    overlay._edges.length === 4 && overlay._selectionRings.length === 2 &&
                    [...overlay._edges, overlay._hoverLight, overlay._hintEnergy.get_actor()].every(actor =>
                        actor.get_effect('andromeda-energy')?.provider.id === provider.id) &&
                    [...overlay._energy].every(effect => effect.provider.id === provider.id) &&
                    overlay._selectionRings.every(ring => !ring.get_effect('andromeda-energy')));
                const promptButtons = walk(overlay._prompt).filter(actor => actor instanceof St.Button);
                check(`assistants web: prompt actions and local comparison chips ${provider.id}`,
                    ['Add selection', 'Collapse and save', 'Clear and close', 'Send',
                        'Compare these', 'What are the differences?', 'Help me choose'].every(name =>
                        promptButtons.some(actor => actor.accessible_name === name)) &&
                    promptButtons.filter(actor => actor.accessible_name === 'Remove selection').length === 2 &&
                    walk(overlay._root).filter(actor => actor instanceof St.Entry).length === 1);
                const sendCheck = `assistants web: send points right ${provider.id}`;
                // Keep this icon check nonfatal so the provider hand-offs still run.
                try {
                    const sendIcon = promptButtons.find(actor => actor.accessible_name === 'Send')?.child;
                    const pointsRight = sendIcon?.gicon?.equal?.(
                        Gio.icon_new_for_string(`${ext.path}/icons/magic-pointer-send-symbolic.svg`)) &&
                        sendIcon.icon_size === 20;
                    log(`${sendCheck}: ${pointsRight ? 'PASS' : 'ERROR'}`);
                } catch (error) {
                    log(`${sendCheck}: ERROR ${error.message}`);
                }
                const question = turn === 2 ? 'Compare these' : turn === 1 ? '' : `Website question ${turn}`;
                await magicPointerUntil(check, `assistants web: question has input focus ${provider.id}`,
                    () => overlay._entry.clutter_text.has_key_focus());
                overlay._entry.set_text(turn === 2 ? 'A chip must replace this draft question' : question);
                await click(overlay._prompt, actor => actor.accessible_name === (turn === 2 ? 'Compare these' : 'Send'), `Send to ${provider.name}`);
                await magicPointerUntil(check, `assistants web: hand-off completed ${provider.id}`,
                    // ''.split() has one element, so turn 0 needs a written line too.
                    () => written.trim() !== '' && written.trim().split('\n').length === turn + 1 && !overlay._root);
                const lines = written.trim().split('\n');
                const request = JSON.parse(lines.at(-1));
                paths.push(...request.images);
                check(`assistants web: JSON hand-off ${provider.id}`, request.provider === provider.id &&
                    request.url === provider.webUrl && request.text === (question || 'What is selected?') &&
                    request.images.length === 2 && lines.length === turn + 1);
                check(`assistants web: private PNGs exist ${provider.id}`, request.images.every(path => {
                    const file = Gio.File.new_for_path(path);
                    const mode = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
                    const pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
                    return path.startsWith(`${GLib.get_user_runtime_dir()}/andromeda/`) &&
                        path.endsWith('.png') && (mode & 0o777) === 0o600 && pixbuf.width > 0 && pixbuf.height > 0;
                }));
                const dirMode = Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/andromeda`)
                    .query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
                check(`assistants web: private directory ${provider.id}`, (dirMode & 0o777) === 0o700);
                check(`assistants web: send closes overlay ${provider.id}`, !feature._active && !overlay._root &&
                    !overlay._setup && windows._helpers.size === 1 && !killed);
                if (turn === 0) {
                    Gio.File.new_for_path(request.images[0]).set_attribute_uint64('time::modified',
                        Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC) - 11 * 60,
                        Gio.FileQueryInfoFlags.NONE, null);
                } else if (turn === 1) {
                    const [old, fresh] = JSON.parse(lines[0]).images;
                    check('assistants web: stale PNG deleted', !Gio.File.new_for_path(old).query_exists(null));
                    check('assistants web: fresh PNG retained', Gio.File.new_for_path(fresh).query_exists(null));
                }
            }
            check('assistants web: helper reused', spawned === 1);
            settings.set_boolean('magic-pointer-enabled', false);
            check('assistants web: disable kills helper', killed && !windows._helpers.size);
        } finally {
            windows._spawnWebHelper = spawnWebHelper;
            for (const helper of windows._helpers.values())
                windows._stopWebHelper(helper);
            for (const path of paths) {
                const file = Gio.File.new_for_path(path);
                if (file.query_exists(null))
                    file.delete(null);
            }
        }
    } finally {
        if (feature?._enabled)
            feature._setActive(false);
        if (buttonDown)
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pointer.run_dispose();
        settings.set_boolean('magic-pointer-enabled', enabled);
        await featureReady(ext);
        settings.set_boolean('magic-pointer-wiggle', wiggle);
        if (shake)
            settings.set_value('cursor-shake-enabled', shake);
        else
            settings.reset('cursor-shake-enabled');
        settings.set_int('magic-pointer-sensitivity', sensitivity);
        settings.set_boolean('magic-pointer-setup-done', setupDone);
        settings.set_string('magic-pointer-assistant', assistant);
        await restoreScale?.();
    }
}

export {magicPointerAssistants};
