import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, magicPointerDesktop, magicPointerUntil, out, wait} from '../common.js';

async function magicPointerVision(ext, check) {
    check('magic-pointer-vision: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    await magicPointerDesktop(ext, check, 'magic-pointer-vision');
    const settings = ext.stateObj._settings;
    const savedActions = settings.get_user_value('glint-actions');
    const saved = settings.get_boolean('magic-pointer-enabled');
    const setup = settings.get_boolean('magic-pointer-setup-done');
    const device = settings.get_string('magic-pointer-vision-device');
    const assistant = settings.get_string('magic-pointer-assistant');
    const {visionSubtitle} = await import(`file://${ext.path}/lib/magicPointerVision.js`);
    for (const reason of [
        'Intel NPU found, but this OpenVINO build has no NPU support',
        "Intel NPU found, but its compiler isn't installed", 'No NPU on this device']) {
        check(`magic-pointer-vision: honest fallback ${reason}`, visionSubtitle({ready: true, requested: 'npu',
            fallback: true, reason, device: 'CPU'}, 'npu') === `${reason}. Using CPU`);
    }
    const report = `${out}/magic-pointer-vision.json`;
    const classification = `${out}/magic-pointer-classification.json`;
    const classifyWith = (category, delay = 80, staleKey = false) =>
        GLib.file_set_contents(classification, JSON.stringify({category, delay, staleKey}));
    const monitor = Main.layoutManager.primaryMonitor;
    const rect = {x: Math.floor(monitor.width / 2) - 40, y: Math.floor(monitor.height / 2) - 20,
        width: 80, height: 40};
    const x = monitor.x + rect.x + 40;
    const y = monitor.y + rect.y + 20;
    const accessible = {x: x - 80, y: y - 40, width: 160, height: 80};
    let accessibleRect = accessible;
    let unavailable = false;
    let frame = 0;
    let feature = null;
    let overlay = null;
    let spawn, queryElement, windowAt, writeVision;
    const sent = [];
    const classified = [];
    const paint = global.stage.connect('after-paint', () => frame++);
    const seat = global.stage.context.get_backend().get_default_seat();
    let pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const until = (name, predicate) => magicPointerUntil(check, `magic-pointer-vision: ${name}`, predicate,
        () => ({hover: overlay?._hoverRect, encoded: overlay?._visionEncoded,
            query: overlay?._visionQuery, ready: overlay?._visionHelper?.ready,
            chipTimeout: overlay?._chipTimeout, classified, sent}));
    const same = (a, b) => a && ['x', 'y', 'width', 'height'].every(key => a[key] === b[key]);
    const readReport = () => {
        try {
            const [, bytes] = GLib.file_get_contents(report);
            return JSON.parse(new TextDecoder().decode(bytes));
        } catch (error) {
            return [];
        }
    };
    try {
        settings.set_boolean('glint-actions', false);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_string('magic-pointer-vision-device', 'npu');
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        feature = ext.stateObj._features.get('magic-pointer');
        overlay = feature._overlay;
        spawn = overlay._spawnVisionHelper;
        queryElement = overlay._queryElement;
        windowAt = overlay._windowAt;
        writeVision = overlay._writeVision;
        let spawned = 0;
        overlay._spawnVisionHelper = () => {
            spawned++;
            return Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/magic-pointer-vision.js`,
                report, JSON.stringify(rect), String(unavailable), classification],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        };
        const item = {frame: {...monitor}};
        overlay._windowAt = () => item;
        overlay._queryElement = () => {
            overlay._elementItem = item;
            overlay._elementRect = accessibleRect;
            overlay._updateHover();
        };
        overlay._writeVision = function (helper, request) {
            if (request.op === 'segment')
                sent.push({frame, ...request});
            if (request.op === 'classify')
                classified.push(request);
            return writeVision.call(this, helper, request);
        };
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(80);
        feature.toggle();
        await until('overlay and encoding ready', () => !!overlay._grab && overlay._visionEncoded);
        overlay._hoverAt(x, y);
        await until('vision box wins over larger accessible', () => same(overlay._hoverRect,
            {...rect, x: monitor.x + rect.x, y: monitor.y + rect.y}));
        const captures = readReport().filter(entry => entry.op === 'encode');
        check('magic-pointer-vision: private monitor PNG read by helper', captures.length === 1 &&
            captures[0].mode === 0o600 && captures[0].width > 0 && captures[0].height > 0 &&
            captures[0].path.startsWith(`${GLib.get_user_runtime_dir()}/andromeda/`));
        check('magic-pointer-vision: encoded PNG deleted', captures.every(entry =>
            !Gio.File.new_for_path(entry.path).query_exists(null)) && !overlay._visionFile);
        accessibleRect = {x: x - 10, y: y - 10, width: 20, height: 20};
        overlay._hoverAt(x, y);
        check('magic-pointer-vision: smaller accessible wins', same(overlay._hoverRect, accessibleRect));
        accessibleRect = accessible;
        const previous = sent.length;
        for (let i = 0; i < 100; i++)
            overlay._hoverAt(x + 1 + i % 3, y);
        check('magic-pointer-vision: burst deferred to frame', sent.length === previous && !!overlay._visionLater);
        await until('burst sends newest point', () => sent.length > previous && !overlay._visionQuery);
        check('magic-pointer-vision: coalesced newest point', sent.length === previous + 1 &&
            sent.at(-1).x === x + 1 - monitor.x);
        check('magic-pointer-vision: at most one segment per frame',
            new Set(sent.map(request => request.frame)).size === sent.length);
        // The fixture delays replies. Moving outside its box while one is pending must
        // discard that result and submit only the newest point after it completes.
        overlay._hoverAt(x + 2, y);
        await until('stale request in flight', () => !!overlay._visionQuery);
        overlay._hoverAt(x + 60, y);
        await until('newest request completed', () => !overlay._visionQuery &&
            sent.at(-1).x === x + 60 - monitor.x);
        check('magic-pointer-vision: stale/outside vision falls back to accessible', same(overlay._hoverRect, accessible));
        check('magic-pointer-vision: invalid boxes rejected',
            overlay._mapVision({...rect, width: 11}) === null &&
            overlay._mapVision({x: 0, y: 0, width: monitor.width, height: monitor.height}) === null);
        check('magic-pointer-vision: requested NPU keeps CPU inference on', overlay._visionHelper.hello.ready &&
            overlay._visionHelper.hello.requested === 'npu' && overlay._visionHelper.hello.fallback &&
            visionSubtitle(overlay._visionHelper.hello, 'npu') ===
                'Intel NPU found, but this OpenVINO build has no NPU support. Using CPU');
        const selection = {...rect, x: monitor.x + rect.x, y: monitor.y + rect.y};
        const chips = () => overlay._chips.get_children();
        const labels = () => chips().map(chip => chip.child.get_last_child().text);
        const generic = () => labels().join('/') === 'What is this?/Explain this/Find similar';
        classifyWith('picture');
        settings.set_string('magic-pointer-assistant', 'gemini');
        await overlay._select(selection, false, {x, y});
        check('magic-pointer-vision: chips reserve space while hidden and unreactive', chips().length === 3 &&
            chips().every(chip => chip.opacity === 0 && !chip.reactive && !chip.can_focus) && !!overlay._chipTimeout);
        const chipHeight = overlay._prompt.get_preferred_height(overlay._prompt.width)[1];
        const firstRequest = classified.at(-1);
        check('magic-pointer-vision: classify uses monitor-logical rect', classified.length === 1 &&
            same(firstRequest, rect) && firstRequest.id === overlay._visionCaptureId);
        const firstTimeout = overlay._chipTimeout;
        overlay._refreshPrompt();
        check('magic-pointer-vision: refresh reuses pending classification and cancels previous wait',
            classified.length === 1 && !!overlay._chipTimeout &&
            !GLib.MainContext.default().find_source_by_id(firstTimeout));
        await until('picture classification answered', () => overlay._selections[0].category === 'picture' && !overlay._chipTimeout);
        check('magic-pointer-vision: Gemini picture starts with Nano Banana',
            labels().join('/') === 'Edit this with Nano Banana/What is this?/Find similar' &&
            chips().every(chip => chip.reactive && chip.can_focus && chip.accessible_name === chip.child.get_last_child().text));
        check('magic-pointer-vision: revealing labels keeps prompt height',
            chipHeight === overlay._prompt.get_preferred_height(overlay._prompt.width)[1]);
        let sentQuestion = null;
        const sendQuestion = overlay._send;
        try {
            overlay._send = question => sentQuestion = question;
            chips()[0].emit('clicked', 1);
            check('magic-pointer-vision: click sends the current chip label', sentQuestion === 'Edit this with Nano Banana');
        } finally {
            overlay._send = sendQuestion;
        }
        settings.set_string('magic-pointer-assistant', 'claude');
        overlay._refreshPrompt();
        check('magic-pointer-vision: Claude picture has no Nano Banana and refresh uses cache',
            labels().join('/') === 'Describe this in detail/What is this?/Find similar' &&
            classified.length === 1 && !overlay._chipTimeout);
        overlay._collapse();
        feature.toggle();
        await until('draft restored and encoded', () => !!overlay._grab && overlay._visionEncoded);
        check('magic-pointer-vision: restored draft reveals cached chips without a request',
            labels()[0] === 'Describe this in detail' && classified.length === 1 && !overlay._chipTimeout);
        classifyWith('math', 450);
        await overlay._select(selection, false, {x, y});
        await until('unanswered selection asked', () => classified.length === 2);
        overlay._collapse();
        feature.toggle();
        await until('unanswered draft restored and encoded', () => !!overlay._grab && overlay._visionEncoded);
        await wait(120);
        check('magic-pointer-vision: unanswered draft stays generic and is not classified against the new capture',
            generic() && overlay._selections[0].category === undefined && classified.length === 2 && !overlay._chipTimeout);
        classifyWith('math');
        await overlay._select(selection, false, {x, y});
        await until('math classification answered', () => overlay._selections[0].category === 'math' && !overlay._chipTimeout);
        check('magic-pointer-vision: math solution chips',
            labels().join('/') === "What's the solution?/Solve this step by step/Explain how this works");
        let before = classified.length;
        await overlay._select(selection, true, {x, y});
        await wait(120);
        check('magic-pointer-vision: two selections keep Compare chips and send no classify',
            labels().join('/') === 'Compare these/What are the differences?/Help me choose' &&
            classified.length === before && !overlay._chipTimeout);
        classifyWith(null);
        await overlay._select(selection, false, {x, y});
        await until('null classification answered', () => overlay._selections[0].category === null && !overlay._chipTimeout);
        before = classified.length;
        overlay._refreshPrompt();
        check('magic-pointer-vision: null is a cached answer', generic() && classified.length === before && !overlay._chipTimeout);
        classifyWith('math', 450);
        await overlay._select(selection, false, {x, y});
        const slowItem = overlay._selections[0];
        await until('300 ms chip timeout reveals generic', () => !overlay._chipTimeout && chips().every(chip => chip.reactive));
        check('magic-pointer-vision: slow reply has not arrived at reveal', generic() && slowItem.category === undefined);
        await until('late reply cached on still-selected item', () => slowItem.category === 'math');
        check('magic-pointer-vision: late reply leaves revealed generic chips unchanged', generic());
        before = classified.length;
        overlay._refreshPrompt();
        check('magic-pointer-vision: next refresh can use late cached answer',
            labels()[0] === "What's the solution?" && classified.length === before && !overlay._chipTimeout);
        classifyWith('code', 20, true);
        await overlay._select(selection, false, {x, y});
        const staleRequest = classified.at(-1);
        await until('stale-key request read', () => readReport().some(entry => entry.op === 'classify' && entry.key === staleRequest.key));
        await wait(60);
        check('magic-pointer-vision: stale key leaves chips hidden and unanswered',
            overlay._selections[0].category === undefined && !!overlay._chipTimeout &&
            chips().every(chip => chip.opacity === 0 && !chip.reactive && !chip.can_focus));
        await until('stale-key wait expires', () => !overlay._chipTimeout);
        check('magic-pointer-vision: stale key falls back to generic', generic());
        const helper = overlay._visionHelper;
        classifyWith('picture', 450);
        await overlay._select(selection, false, {x, y});
        const closeTimeout = overlay._chipTimeout;
        feature._setActive(false);
        check('magic-pointer-vision: close clears capture, frame source and chip timeout',
            !overlay._visionFile && !overlay._visionLater && !overlay._visionEncoded &&
            !!closeTimeout && !overlay._chipTimeout && !GLib.MainContext.default().find_source_by_id(closeTimeout));
        feature.toggle();
        await until('helper reused and new capture encoded', () => !!overlay._grab && overlay._visionEncoded);
        check('magic-pointer-vision: helper reused', overlay._visionHelper === helper && spawned === 1);
        await overlay._select(selection, false, {x, y});
        check('magic-pointer-vision: waiting before helper stop', !!overlay._chipTimeout);
        overlay._visionFailed(helper, 'Probe helper stopped during classification');
        check('magic-pointer-vision: helper death reveals generic and removes wait',
            generic() && !overlay._chipTimeout && chips().every(chip => chip.reactive && chip.can_focus));
        feature._setActive(false);
        overlay._stopVision();
        await until('stopped helper exited', () => helper.exited);
        settings.set_string('magic-pointer-vision-device', 'off');
        before = classified.length;
        feature.toggle();
        await until('vision-off overlay has pixels', () => !!overlay._grab && !!overlay._capture && !!overlay._visionBytes);
        await overlay._select(selection, false, {x, y});
        check('magic-pointer-vision: vision off reveals generic chips at once', generic() &&
            !overlay._chipTimeout && classified.length === before && !overlay._visionHelper &&
            chips().every(chip => chip.reactive && chip.can_focus));
        feature._setActive(false);
        settings.set_string('magic-pointer-vision-device', 'npu');
        unavailable = true;
        overlay._visionUnavailable = false;
        feature.toggle();
        await until('unavailable helper falls back', () => !!overlay._grab && overlay._visionUnavailable && !overlay._visionHelper);
        overlay._hoverAt(x, y);
        check('magic-pointer-vision: ready=false preserves accessible selection', same(overlay._hoverRect, accessible));
        before = classified.length;
        await overlay._select(selection, false, {x, y});
        check('magic-pointer-vision: unavailable helper reveals generic chips at once',
            generic() && !overlay._chipTimeout && classified.length === before &&
            chips().every(chip => chip.reactive && chip.can_focus));
        feature._setActive(false);
        unavailable = false;
        overlay._visionUnavailable = false;
        feature.toggle();
        await until('helper started before disable', () => !!overlay._grab && overlay._visionEncoded);
        const disabledHelper = overlay._visionHelper;
        await overlay._select(selection, false, {x, y});
        const disableTimeout = overlay._chipTimeout;
        settings.set_boolean('magic-pointer-enabled', false);
        await until('disable kills helper', () => disabledHelper.exited);
        check('magic-pointer-vision: disable removes sources and PNGs', !overlay._visionHelper &&
            !overlay._visionLater && !overlay._visionTimeout && !overlay._visionQueryTimeout &&
            !overlay._visionEncodeTimeout && !overlay._visionFile && !overlay._root &&
            !!disableTimeout && !overlay._chipTimeout && !GLib.MainContext.default().find_source_by_id(disableTimeout) &&
            readReport().filter(entry => entry.path).every(entry => !Gio.File.new_for_path(entry.path).query_exists(null)));
    } finally {
        if (feature?._enabled)
            feature._setActive(false);
        overlay?._stopVision();
        if (overlay && spawn) {
            overlay._spawnVisionHelper = spawn;
            overlay._queryElement = queryElement;
            overlay._windowAt = windowAt;
            overlay._writeVision = writeVision;
        }
        global.stage.disconnect(paint);
        pointer.run_dispose();
        pointer = null;
        settings.set_string('magic-pointer-vision-device', device);
        settings.set_string('magic-pointer-assistant', assistant);
        settings.set_boolean('magic-pointer-setup-done', setup);
        settings.set_boolean('magic-pointer-enabled', saved);
        if (savedActions)
            settings.set_value('glint-actions', savedActions);
        else
            settings.reset('glint-actions');
        await featureReady(ext);
    }
}

export {magicPointerVision};
