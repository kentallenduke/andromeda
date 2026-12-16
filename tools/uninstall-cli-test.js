import GLib from 'gi://GLib';

import {createThrobber, main} from '../uninstall-cli.js';

function assertEqual(actual, expected) {
    if (actual !== expected)
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const settings = {};
const path = '/installed/andromeda@kent';
const finished = 'Andromeda is uninstalled\n\nLog out to finish returning to stock GNOME.\n';
const finishedWithRestart = 'Andromeda is uninstalled\n\nRestart your computer to finish returning to stock GNOME.\n';
const restartPrompt = 'Restart now? Unsaved work in open apps will be lost. [y/N] ';
const restartUnavailable = "Restart canceled or unavailable; restart from the system menu when you're ready.\n";
const canceled = 'Uninstall canceled.\n';
const clear = '\r\x1b[K';
const hideCursor = '\x1b[?25l';
const restoreCursor = `${clear}\x1b[?25h`;

async function check(run, {answers = [], output, promptOutput, status, width, terminal = true,
    restartAnswer = null, prompts = 0, restarts = 0, restartResult = 'rebooting'}) {
    const lines = [...answers];
    let text = '';
    let promptText = '';
    let promptCount = 0;
    let restartCount = 0;
    const write = chunk => { text += chunk; };
    const writePrompt = promptOutput === undefined ? undefined : chunk => { promptText += chunk; };
    const throbber = width === undefined ? null : createThrobber(write, width);
    const promptRestart = terminal ? async (question, writeQuestion) => {
        promptCount++;
        writeQuestion(question);
        return restartAnswer;
    } : undefined;
    const restart = async () => {
        restartCount++;
        return restartResult;
    };
    const code = await main({settings, path, readLine: () => lines.length ? lines.shift() : null,
        write, writePrompt, throbber, run, promptRestart, restart});
    assertEqual(code, status);
    assertEqual(throbber ? text.replace(/\d+:\d{2}/g, '0:00') : text, output);
    assertEqual(promptText, promptOutput ?? '');
    assertEqual(lines.length, 0);
    assertEqual(promptCount, prompts);
    assertEqual(restartCount, restarts);
}

await check(async options => {
    assertEqual(options.settings, settings);
    assertEqual(options.path, path);
    options.onProgress(0.02, 'Checking the system…');
    options.onProgress(0.45, 'Restoring your settings…');
    options.onProgress(0.55, 'Restoring your settings…');
    options.onProgress(0.65, 'Restoring your settings…');
    options.onProgress(1, 'Done');
    return {failures: []};
}, {output: `Checking the system…\nRestoring your settings…\nDone\n${finished}`, status: 0});

await check(async () => ({failures: [], restoredExtensions: ['Ubuntu Dock', 'Desktop Icons NG']}), {
    output: `${finished}\nTurned back on Ubuntu Dock, Desktop Icons NG.\n`, status: 0,
});

const accounts = ['Alex', 'Robin'];
const announcement = 'Alex, Robin still use Andromeda on this computer.\n';
const prompt = 'Keep it installed for them (k), remove it for everyone (r), or cancel (c)? [K/r/c] ';
for (const [answers, choice, prompts] of [
    [[''], 'account', 1], [['k'], 'account', 1], [['r'], 'machine', 1],
    [['c'], 'cancel', 1], [[], 'cancel', 1], [['junk', 'r'], 'machine', 2],
]) {
    const result = choice === 'cancel' ? {canceled: true, failures: []} : {failures: []};
    await check(async ({chooseAccounts}) => {
        assertEqual(await chooseAccounts(accounts), choice);
        return result;
    }, {answers, output: `${announcement}${prompt.repeat(prompts)}${result.canceled ? canceled : finished}`,
        status: result.canceled ? 1 : 0});
}

await check(async () => ({failures: ['Disable extension: timed out', 'User state: failed']}), {
    output: 'Uninstall could not finish. These steps failed:\nDisable extension: timed out\nUser state: failed\nYou can run the uninstall again.\n',
    status: 1,
});
await check(async () => ({failures: [], eraseError: 'Could not erase files', removeCommand: 'meson'}), {
    output: `Uninstall could not finish

System file cleanup did not finish. You can run Uninstall again.
Could not erase files

Log out to finish returning to stock GNOME.

To remove the installed files and restore system defaults, run these commands from the checkout.

sudo ninja -C build uninstall
sudo glib-compile-schemas /usr/share/glib-2.0/schemas
`,
    status: 1,
});
await check(async () => ({canceled: true, failures: []}), {output: canceled, status: 1});

const restartable = async () => ({failures: [], restart: true});
await check(async () => ({failures: [], restart: false}), {output: finished, status: 0});
await check(async () => ({failures: [], removeCommand: 'rpm-ostree'}), {
    output: 'Finish uninstalling Andromeda\n\nYour GNOME settings have been restored.\n\nRun sudo rpm-ostree uninstall andromeda, then restart your computer.\n',
    status: 0,
});
await check(restartable, {terminal: false, output: finishedWithRestart, status: 0});
for (const restartAnswer of ['y', 'yes', 'YES', 'Y']) {
    await check(restartable, {restartAnswer, prompts: 1, restarts: 1,
        output: `${finishedWithRestart}${restartPrompt}`, status: 0});
}
await check(restartable, {restartAnswer: 'y', prompts: 1, restarts: 1, restartResult: 'dialog',
    output: `${finishedWithRestart}${restartPrompt}`, status: 0});
for (const restartAnswer of ['', 'n', null, 'yeah']) {
    await check(restartable, {restartAnswer, prompts: 1, output: `${finishedWithRestart}${restartPrompt}`, status: 0});
}
await check(restartable, {restartAnswer: 'yes', prompts: 1, restarts: 1, restartResult: false,
    output: `${finishedWithRestart}${restartPrompt}${restartUnavailable}`, status: 0});
await check(async ({onProgress, chooseAccounts}) => {
    onProgress(0.02, 'Checking the system…');
    assertEqual(await chooseAccounts(accounts), 'machine');
    onProgress(1, 'Done');
    return {failures: [], restart: true};
}, {answers: ['r'], restartAnswer: 'yes', prompts: 1, restarts: 1, restartResult: false,
    output: `Checking the system…\nDone\n${finishedWithRestart}${restartUnavailable}`,
    promptOutput: `${announcement}${prompt}${restartPrompt}`, status: 0});

GLib.setenv('LC_ALL', 'C', true);
GLib.setenv('LANG', 'C.UTF-8', true);
await check(async ({onProgress}) => {
    onProgress(0.02, 'Checking the system…');
    throw new Error('System: timed out');
}, {
    width: 80,
    output: `${hideCursor}${clear}| Checking the system… 0:00${restoreCursor}Checking the system…\nUninstall could not finish. These steps failed:\nSystem: timed out\nYou can run the uninstall again.\n`,
    status: 1,
});

GLib.setenv('LC_ALL', 'C.UTF-8', true);
const waitForRedraw = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const writes = [];
const write = chunk => writes.push(chunk);
const throbber = createThrobber(write, 20);
const status = await main({settings, path, write, throbber,
    readLine: async () => {
        assertEqual(writes.slice(-3).join(''), `${restoreCursor}${announcement}${prompt}`);
        const count = writes.length;
        await waitForRedraw();
        assertEqual(writes.length, count);
        return 'r';
    },
    run: async ({onProgress, chooseAccounts}) => {
        onProgress(0.02, 'Checking the system…');
        await waitForRedraw();
        assertEqual(writes[1].replace(/\d+:\d{2}$/, ''), `${clear}⠋ Checking the `);
        assertEqual(writes[2].replace(/\d+:\d{2}$/, ''), `${clear}⠙ Checking the `);
        onProgress(0.12, 'Restoring the login screen and boot animation…');
        assertEqual(await chooseAccounts(accounts), 'machine');
        assertEqual(writes.at(-1).replace(/\d+:\d{2}$/, ''), `${clear}⠙ Restoring th `);
        onProgress(0.13, 'Restoring the login screen and boot animation…');
        onProgress(1, 'Done');
        return {failures: []};
    },
});
assertEqual(status, 0);
const count = writes.length;
await waitForRedraw();
assertEqual(writes.length, count);
const statusLine = /^\r\x1b\[K(⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏) .* \d+:\d{2}$/;
const statusLines = writes.filter(chunk => statusLine.test(chunk));
assertEqual(statusLines.every(line => [...line.slice(clear.length)].length <= 19), true);
const scrollback = writes.filter(chunk => !statusLine.test(chunk) && chunk !== hideCursor).join('');
assertEqual(scrollback, `${clear}Checking the system…\n${restoreCursor}${announcement}${prompt}${clear}Restoring the login screen and boot animation…\n${restoreCursor}Done\n${finished}`);

print('PASS: uninstall CLI progress, throbber, account choices, finish text, restart prompt and exit codes');
