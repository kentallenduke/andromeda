// Skip elapsed-zero frames without letting their lack of movement hide a hitch on
// the first frame that actually moves. A hitch is a late frame: the timeline is
// time-based, so a long gap is what jumps. Step size alone can't judge it, since the
// ArrowPopup entry curve moves ~53% in one 16.7 ms frame by design.
// One dropped 60 Hz frame under probe load passes; the cold-open stalls were 75-120 ms.
const MAX_FRAME_MS = 40;

export function firstMotionSteps(frames, from, to, value) {
    const warm = frames.findLastIndex(frame => frame.warm);
    const travel = Math.abs(to - from);
    const first = warm < 0 ? -1 : frames.findIndex((frame, i) => i > warm && value(frame) !== from);
    const steps = [];
    if (first >= 0 && travel > 0) {
        let elapsed = 0;
        for (let i = first; i < frames.length; i++) {
            // Include the step crossing 100 ms too: a stall must not escape
            // the check by landing just beyond the early-motion window.
            if (i > first && elapsed >= 100)
                break;
            if (i > first)
                elapsed += frames[i].ms;
            steps.push({frame: i, elapsed, fraction: Math.abs(value(frames[i]) - value(frames[i - 1])) / travel});
        }
    }
    const covered = (steps.at(-1)?.elapsed ?? 0) >= 100;
    return {ok: travel > 0 && warm >= 0 && Math.abs(value(frames[warm]) - from) <= travel * 0.001 &&
        first >= 0 && covered && steps.every(step => !frames[step.frame].warm &&
            (frames[step.frame].paintOpacity ?? 255) > 0 && frames[step.frame].ms <= MAX_FRAME_MS),
    warm, first, from, to, covered, steps};
}
