import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import St from 'gi://St';

export async function glintLocalProbe(ext, check, {featureReady, magicPointerDesktop, magicPointerUntil, probeScale, shot, wait}) {
    const {delta, loopbackServer, requestJson, sendChunks, sendJson} =
        await import(`file://${ext.path}/tools/local-model-fixture.js`);
    const settings = ext.stateObj._settings;
    const keys = ['magic-pointer-enabled', 'magic-pointer-assistant', 'magic-pointer-setup-done',
        'magic-pointer-vision-device', 'local-model-server', 'local-model-name', 'local-model-ready'];
    const saved = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const variable = 'ANDROMEDA_LOCAL_MODEL_PROBE_URL';
    const previousFixture = GLib.getenv(variable);
    const requests = [];
    const messages = [];
    let stopped, repeated, serverOffline = false;
    const {server, url} = loopbackServer((message, path) => {
        if (serverOffline) {
            message.set_status(404, null);
        } else if (path === '/api/v0/models') {
            sendJson(message, {data: [{id: 'qwen3-vl:fixture', type: 'vlm'}]});
        } else if (path === '/v1/chat/completions') {
            const request = requestJson(message);
            requests.push(request);
            if (request.messages.at(-1).content === 'Stop this answer') {
                stopped = sendChunks(message, 'text/event-stream', [delta('Partial answer')], {keepOpen: true});
            } else if (request.messages.at(-1).content === 'Repeat yourself') {
                repeated = sendChunks(message, 'text/event-stream',
                    Array(40).fill(delta('So the answer is 7. But why? Let me read the loop again. '.repeat(4))), {keepOpen: true});
            } else if (request.messages.at(-1).content === 'Tell me more') {
                sendChunks(message, 'text/event-stream', [delta('## Two things\n\n1. A **bold** word and `code`\n' +
                    '2. A longer line that has to wrap because it does not fit in the window\n\n' +
                    '```js\nconst answer = 42;\n```\n\nThat is all.'), 'data: [DONE]\n\n'], {interval: 85});
            } else {
                sendChunks(message, 'text/event-stream',
                    [delta('**Fixture** '), delta('answer 🌍'), 'data: [DONE]\n\n'], {interval: 85});
            }
        } else {
            message.set_status(404, null);
        }
    });
    let overlay, windows, startHelper, webRequest, restoreScale;
    const paths = [];
    try {
        check('local Glint: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        restoreScale = await probeScale(check);
        await magicPointerDesktop(ext, check, 'local Glint');
        GLib.unsetenv(variable);
        settings.set_boolean('magic-pointer-enabled', true);
        settings.set_boolean('magic-pointer-setup-done', false);
        settings.set_string('magic-pointer-assistant', 'gemini');
        settings.set_string('local-model-server', '');
        settings.set_string('local-model-name', '');
        settings.set_string('magic-pointer-vision-device', 'off');
        await featureReady(ext, 'magic-pointer');
        const feature = ext.stateObj._features.get('magic-pointer');
        overlay = feature._overlay;
        const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
        const open = async () => {
            feature.toggle();
            await magicPointerUntil(check, 'local Glint: overlay opened', () => overlay._root?.opacity === 255 && overlay._grab);
        };
        const assistantStep = async () => {
            await open();
            const setup = overlay._setupFlow;
            setup._screen(1);
            const localRow = () => walk(setup.actor).find(actor =>
                actor.accessible_role === Atk.Role.RADIO_BUTTON && actor.accessible_name === 'Local model');
            return {setup, localRow};
        };
        const offline = await assistantStep();
        await wait(750);
        check('local Glint: local model and desk actions are unavailable without a server', !offline.localRow() &&
            !settings.get_boolean('local-model-ready'));
        feature.toggle();

        GLib.setenv(variable, url, true);
        const online = await assistantStep();
        await magicPointerUntil(check, 'local Glint: a usable model adds Local model and enables desk actions',
            () => online.localRow() && settings.get_boolean('local-model-ready'));
        online.localRow().emit('clicked', 1);
        check('local Glint: setup names local privacy', walk(online.setup.actor).some(actor =>
            actor instanceof St.Label && actor.text === 'Your selections stay on this computer'));
        walk(online.setup.actor).find(actor => actor instanceof St.Button && actor.label === 'Next').emit('clicked', 1);
        check('local Glint: choosing Local model skips sign-in', settings.get_string('magic-pointer-assistant') === 'local' &&
            online.setup._step === 3);
        feature.toggle();
        settings.set_boolean('magic-pointer-setup-done', true);

        windows = overlay._assistantWindows;
        startHelper = windows._startWebHelper;
        windows._startWebHelper = function (...args) {
            const helper = startHelper.apply(this, args);
            if (!helper.localProbe) {
                helper.localProbe = true;
                const finish = helper.input.read_line_finish_utf8.bind(helper.input);
                helper.input.read_line_finish_utf8 = result => {
                    const value = finish(result);
                    if (value[0])
                        messages.push(JSON.parse(value[0]));
                    return value;
                };
            }
            return helper;
        };
        webRequest = overlay._webRequest;
        overlay._webRequest = async function (...args) {
            const request = await webRequest.apply(this, args);
            paths.push(...request.images);
            return request;
        };
        const localWindow = () => global.display.list_all_windows().find(window =>
            window.get_gtk_application_id() === 'org.gnome.Andromeda.MagicPointer.Local');
        const send = async text => {
            await open();
            const monitor = overlay._monitor;
            await overlay._select({x: monitor.x + 40, y: monitor.y + 80, width: 80, height: 80});
            const placement = windows._webWindowRect(monitor, true);
            await overlay._send(text);
            return placement;
        };
        await open();
        check('local Glint: overlay hint names the local model', overlay._hintText.text === 'Point and select to ask your local model');
        feature.toggle();
        const placement = await send('What is selected?');
        await magicPointerUntil(check, 'local Glint: mapped and focused in hand-off place', () => {
            const window = localWindow();
            if (!window || global.display.focus_window !== window)
                return false;
            const frame = window.get_frame_rect();
            return ['x', 'y', 'width', 'height'].every(key => Math.abs(frame[key] - placement[key]) <= 1);
        });
        const window = localWindow();
        const helper = windows._helpers.get('local');
        check('local Glint: overlay closes and uses the local engine', !overlay._root && helper.engine === 'local');
        check('local Glint: capture hand-off files deleted', paths.length === 1 &&
            paths.every(path => !Gio.File.new_for_path(path).query_exists(null)));
        await magicPointerUntil(check, 'local Glint: complete streamed answer', () => messages.some(message =>
            message.stage === 'answer' && !message.error && message.text === '**Fixture** answer 🌍'));

        const command = data => helper.output.write_all(new TextEncoder().encode(`${JSON.stringify(data)}\n`), null);
        command({probeAction: 'follow-up', text: 'Tell me more'});
        await magicPointerUntil(check, 'local Glint: follow-up carries the conversation and PNG', () => {
            const history = requests[1]?.messages;
            return history?.[1]?.content.some(part => part.image_url?.url.startsWith('data:image/png;base64,')) &&
                history[2]?.content === '**Fixture** answer 🌍' && history[3]?.content === 'Tell me more' &&
                messages.filter(message => message.stage === 'answer').length >= 2;
        });
        await wait(400);
        await shot('glint-local-answer', window.get_compositor_private(), 0);
        command({probeAction: 'follow-up', text: 'Stop this answer'});
        await magicPointerUntil(check, 'local Glint: model is streaming before Stop', () => Boolean(stopped));
        command({probeAction: 'stop'});
        await magicPointerUntil(check, 'local Glint: Stop disconnects the stream', () =>
            stopped() && messages.some(message => message.stage === 'answer-stopped'));
        command({probeAction: 'follow-up', text: 'Repeat yourself'});
        await magicPointerUntil(check, 'local Glint: a repeating answer stops and frees the server', () => repeated?.() &&
            messages.some(message => message.stage === 'answer' && message.error === 'repeating' && message.text.length < 4000));
        await wait(400);
        await shot('glint-local-repeating', window.get_compositor_private(), 0);

        serverOffline = true;
        command({probeAction: 'follow-up', text: 'Is the server still there?'});
        await magicPointerUntil(check, 'local Glint: server gone shows failure', () =>
            messages.some(message => message.stage === 'answer' && message.error === 'no-server') &&
            !settings.get_boolean('local-model-ready'));
        await wait(400);
        await shot('glint-local-no-server', window.get_compositor_private(), 0);
        check('local Glint: follow-ups keep one window and one helper', localWindow() === window && windows._helpers.get('local') === helper);
        window.delete(global.get_current_time());
        await magicPointerUntil(check, 'local Glint: the standalone window and helper close', () => !localWindow() && helper.exited);

        serverOffline = false;
        const previous = messages.length;
        await send('What did Glint select?');
        await magicPointerUntil(check, 'local Glint: a new selection opens a fresh Glint window', () =>
            localWindow()?.get_compositor_private()?.mapped &&
            messages.slice(previous).some(message => message.stage === 'answer' && !message.error));
        check('local Glint: the new window consumes the selection and sends its PNG to the model',
            requests.at(-1).messages[1].content.some(part => part.image_url?.url.startsWith('data:image/png;base64,')) &&
            paths.every(path => !Gio.File.new_for_path(path).query_exists(null)));
    } finally {
        if (startHelper)
            windows._startWebHelper = startHelper;
        if (webRequest)
            overlay._webRequest = webRequest;
        overlay?.close(false);
        const helper = windows?._helpers.get('local');
        if (helper)
            windows._stopWebHelper(helper);
        server.disconnect();
        if (previousFixture === null)
            GLib.unsetenv(variable);
        else
            GLib.setenv(variable, previousFixture, true);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
        for (const path of paths) {
            const file = Gio.File.new_for_path(path);
            if (file.query_exists(null))
                file.delete(null);
        }
    }
}
