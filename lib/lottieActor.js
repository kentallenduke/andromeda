import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {stable} from './a11y.js';
import {motionTime} from './motion.js';

// The renderer stays display-free for frame/pixel tests. This small adapter owns
// the frame clock and never changes layout or styles from a repaint.
export const LottieActor = GObject.registerClass(class LottieActor extends St.DrawingArea {
    _init() {
        // Fill the CSS-sized 56 dp parent so St's theme scale also applies on
        // HiDPI displays; numeric actor widths would stay at 56 physical pixels.
        super._init({x_expand: true, y_expand: true});
        stable(this);
        this.colours = {};
        this.connect('repaint', () => {
            const cr = this.get_context();
            const [width, height] = this.get_surface_size();
            this.animation?.draw(cr, this.frame, width, height, this.colours);
            this.paintedFrame = this.frame;
            cr.$dispose();
        });
        this.connect('destroy', () => this.stop());
        const settings = St.Settings.get();
        settings.connectObject('notify::enable-animations', () => this._motionChanged(),
            'notify::reduced-motion', () => this._motionChanged(), this);
    }

    get animated() {
        const settings = St.Settings.get();
        return this.mapped && settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    showFrame(animation, frame) {
        this.stop();
        this.animation = animation;
        this.frame = frame;
        this.queue_repaint();
    }

    play(animation, onComplete = null, maxDuration = Infinity) {
        this.showFrame(animation, animation.data.ip);
        this._complete = onComplete;
        const duration = Math.min(adjustAnimationTime(motionTime(animation.duration)), maxDuration);
        if (!this.animated || duration <= 0) {
            this._finish();
            return;
        }
        const timeline = new Clutter.Timeline({actor: this, duration});
        this._timeline = timeline;
        timeline.connectObject('new-frame', (_clock, elapsed) => {
            this.frame = Math.min(animation.data.op,
                animation.data.ip + elapsed / duration * (animation.data.op - animation.data.ip));
            this.queue_repaint();
        }, 'completed', () => this._finish(), this);
        timeline.start();
    }

    _motionChanged() {
        if (this._timeline && !this.animated)
            this._finish();
    }

    _finish() {
        const complete = this._complete;
        this.stop();
        this.frame = this.animation.data.op;
        this.queue_repaint();
        complete?.();
    }

    stop() {
        if (this._timeline) {
            this._timeline.stop();
            this._timeline.disconnectObject(this);
        }
        this._timeline = null;
        this._complete = null;
    }
});
