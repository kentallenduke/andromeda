import {durationText, phaseLabel, remainingText, stepDuration} from '../focusModel.js';

export const focusWidgetWide = span => span >= 4;

export function focusWidgetStrings(model, minutes, time, endingTitle) {
    if (model.state === 'inactive')
        return {state: 'ready', title: 'Focus', secondary: `Until ${time}`,
            name: `Focus, ${durationText(minutes, true)}`};
    if (model.state === 'ending')
        return {state: 'ending', title: endingTitle, name: endingTitle,
            secondary: 'You can add more time, or end your focus session'};

    const {phase, round, rounds, pomodoro, remaining} = model;
    if (pomodoro && phase !== 'focus') {
        const title = phaseLabel(model);
        return {state: 'break', title, secondary: `Back to focus at ${time}`,
            tomato: `Round ${round % rounds + 1} of ${rounds} next`,
            name: `${title}, ${remainingText(remaining, true)} left`};
    }
    return {state: 'running', title: 'Focus is on', secondary: `Until ${time}`,
        tomato: pomodoro ? `Round ${round} of ${rounds} · break next` : '',
        name: `Focus is on, ${remainingText(remaining, true)} left`};
}

const START = {name: 'Start Focus', label: 'Start', icon: 'media-playback-start-symbolic', method: 'start', filled: true};
const FINISH = {name: 'Finish Focus', label: 'Finish', icon: 'media-playback-stop-symbolic', method: 'finish'};
const STOP = {name: 'Stop Focus', label: 'Stop', icon: 'media-playback-stop-symbolic', method: 'finish'};
const SKIP = {name: 'Skip break', label: 'Skip', method: 'skip'};
const DONE = {name: 'Done', label: 'Done', method: 'finish'};

export function focusWidgetControls(state, wide, minutes, duration) {
    const extend = {name: 'Add 10 minutes', label: '+10 min', icon: 'list-add-symbolic', method: 'extend',
        disabled: duration >= 300};
    const dial = state === 'ending' ? DONE : {name: 'Show Focus settings', method: 'openSettings'};
    if (!wide) {
        const corner = {ready: START, running: FINISH, break: STOP, ending: extend}[state];
        return {dial, steps: [], actions: [corner]};
    }
    if (state === 'ready') {
        const steps = [false, true].map(up => {
            const delta = Math.abs(stepDuration(minutes, up) - minutes);
            return {name: up ? `Add ${durationText(delta, true)}` : `Reduce ${durationText(delta, true)}`,
                icon: up ? 'list-add-symbolic' : 'list-remove-symbolic', up, disabled: delta === 0};
        });
        return {dial, steps, actions: [START]};
    }
    const [first, last] = {running: [extend, FINISH], break: [SKIP, STOP], ending: [extend, DONE]}[state];
    return {dial, steps: [], actions: [first, {...last, filled: true}]};
}
