import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Workspace, WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspace.js';

import {RADIUS as SCREEN_RADIUS} from './screenCorners.js';

// Workspaces are rounded cards in the window picker and in the strip above the app grid.
// Desktop workspace switches stay square.
// GNOME rounds only the window picker's wallpaper; above the app grid it fades the corners out,
// and maximized windows there cover the card's corners anyway.
//
// A true clip would render each card offscreen every frame. Instead, every card sits on the
// overview's solid backdrop, so painting that color into the four corners after the card
// looks the same as clipping it, for four small quads per card.

// GNOME's BACKGROUND_CORNER_RADIUS_PIXELS, for a card as large as the monitor; smaller cards get
// proportionally smaller corners, down to a floor that keeps the app grid's strip rounded.
const RADIUS = 30;
const MIN_RADIUS = 10;
// GNOME's own rounding of the window picker's wallpaper.
const BACKGROUND_RADIUS = 30;

const DECLARATIONS = `
uniform float chromeos_width;
uniform float chromeos_height;
uniform float chromeos_radius;
`;
// The texture coordinates carry the position in the card. Outside the rounded rectangle the
// corner color shows, softened over a pixel.
const SOURCE = `
vec2 chromeos_half = vec2(chromeos_width, chromeos_height) * 0.5;
vec2 chromeos_q = abs(cogl_tex_coord_in[0].st - chromeos_half) - chromeos_half + vec2(chromeos_radius);
float chromeos_distance = length(max(chromeos_q, vec2(0.0))) +
    min(max(chromeos_q.x, chromeos_q.y), 0.0) - chromeos_radius;
cogl_color_out = cogl_color_in * clamp(0.5 + chromeos_distance, 0.0, 1.0);
`;

// Every card copies one pipeline, so Cogl compiles its program once.
let template = null;
let snippet = null;
function cornerPipeline() {
    if (!template) {
        const ctx = global.stage.context.get_backend().get_cogl_context();
        template = Cogl.Pipeline.new(ctx);
        // A layer only to carry texture coordinates; its texels are never used.
        template.set_layer_texture(0, Cogl.Texture2D.new_with_size(ctx, 1, 1));
        template.set_layer_combine(0, 'RGBA = REPLACE(PREVIOUS)');
        snippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, SOURCE);
        template.add_snippet(snippet);
    }
    return template.copy();
}

const CornerMaskEffect = GObject.registerClass(
class CornerMaskEffect extends Clutter.Effect {
    // geometry(actor) returns the card's {x, y, width, height, radius, color} in the actor's
    // coordinates, or null for none.
    constructor(geometry) {
        super();
        this._geometry = geometry;
        this._pipeline = null;
    }

    vfunc_paint_node(node, _paintContext, _flags) {
        const actor = this.get_actor();
        node.add_child(new Clutter.ActorNode(actor, -1));
        const card = this._geometry(actor);
        if (!card)
            return;
        const {x, y, width, height, color} = card;
        if (![x, y, width, height, card.radius].every(Number.isFinite) || width <= 0 || height <= 0)
            return;
        const radius = Math.min(card.radius, width / 2, height / 2);
        if (radius < 0.5)
            return;
        this._pipeline ??= cornerPipeline();
        const pipeline = this._pipeline;
        for (const [name, value] of [['chromeos_width', width], ['chromeos_height', height],
            ['chromeos_radius', radius]])
            pipeline.set_uniform_1f(pipeline.get_uniform_location(name), value);
        const alpha = color.alpha / 255 * actor.get_paint_opacity() / 255;
        const premultiplied = new Cogl.Color();
        premultiplied.init_from_4f(color.red / 255 * alpha, color.green / 255 * alpha,
            color.blue / 255 * alpha, alpha);
        pipeline.set_color(premultiplied);
        const corners = Clutter.PipelineNode.new(pipeline);
        node.add_child(corners);
        for (const left of [0, width - radius]) {
            for (const top of [0, height - radius]) {
                corners.add_texture_rectangle(new Clutter.ActorBox({
                    x1: x + left, y1: y + top, x2: x + left + radius, y2: y + top + radius,
                }), left, top, left + radius, top + radius);
            }
        }
    }
});

const EFFECT_NAME = 'chromeos-workspace-corners';
const loggedMissing = new Set();

const lerp = (from, to, progress) => from + (to - from) * progress;

function scaledRadius(width, monitorWidth) {
    const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
    return scaleFactor * Math.max(RADIUS * width / monitorWidth, MIN_RADIUS);
}

export class WorkspaceCornersFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._actors = new Set();
        this._screenCornersEnabled = this._settings.get_boolean('screen-corners-enabled');
        this._desksEnabled = this._settings.get_boolean('desks-enabled');
        this._injections = new InjectionManager();
        const feature = this;
        // GNOME squares the wallpaper's corners off as the overview closes; they settle at the
        // screen's own rounded corners instead, so the card doesn't turn square on its way out.
        this._override(WorkspaceBackground.prototype, '_updateBorderRadius',
            () => function () {
                const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
                if (!Number.isFinite(this._stateAdjustment.value) || !Number.isFinite(scaleFactor) || scaleFactor <= 0)
                    return;
                this._bgManager.backgroundActor.content.rounded_clip_radius = scaleFactor *
                    lerp(feature._screenRadius(), BACKGROUND_RADIUS, this._stateAdjustment.value);
            });
        this._settings.connectObject('changed::screen-corners-enabled', () => {
            this._screenCornersEnabled = this._settings.get_boolean('screen-corners-enabled');
            this._syncBackgrounds();
        }, this);
        this._settings.connectObject('changed::desks-enabled', () => {
            this._desksEnabled = this._settings.get_boolean('desks-enabled');
            for (const workspace of this._workspaces())
                workspace.queue_redraw();
        }, this);
        this._override(Workspace.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            feature._roundOverviewCard(this);
        });
        for (const workspace of this._workspaces())
            this._roundOverviewCard(workspace);
        this._syncBackgrounds();
    }

    _override(target, name, create) {
        if (typeof target?.[name] !== 'function') {
            if (!loggedMissing.has(name)) {
                loggedMissing.add(name);
                console.warn(`Andromeda workspace corners: missing ${name}; skipping override`);
            }
            return;
        }
        const feature = this;
        this._injections.overrideMethod(target, name, original => {
            const patched = create(original);
            return function (...args) {
                return feature._enabled ? patched.apply(this, args) : original.apply(this, args);
            };
        });
    }

    _workspaces() {
        return Main.overview._overview.controls._workspacesDisplay._workspacesViews
            .map(view => view._workspacesView ?? view)
            .flatMap(view => view._workspaces ?? [view._workspace])
            .filter(workspace => workspace);
    }

    _syncBackgrounds() {
        for (const workspace of this._workspaces())
            workspace?._background?._updateBorderRadius();
    }

    // The display's corner radius while screen corners are on, which a card the size of the
    // monitor rounds to.
    _screenRadius() {
        return this._screenCornersEnabled ? SCREEN_RADIUS : 0;
    }

    _add(actor, geometry) {
        if (!actor || this._actors.has(actor))
            return;
        actor.add_effect_with_name(EFFECT_NAME, new CornerMaskEffect(geometry));
        this._actors.add(actor);
        actor.connectObject('destroy', () => this._actors.delete(actor), this);
    }

    // The card is the workspace background's clipped bin; windows paint over it inside the
    // workspace. Corners grow in as the overview opens, as GNOME's own do, and matter where
    // windows keep their desktop layout: the app grid's strip.
    _roundOverviewCard(workspace) {
        const controls = Main.overview._overview.controls;
        this._add(workspace, () => {
            const value = controls._stateAdjustment.value;
            // Rev 3's WorkspaceBackground paints its own translucent, 28px
            // rounded surface over blurred wallpaper. Solid corner quads would
            // leave visible patches on that wallpaper. Previews are inset, so
            // they cannot cover the background's picker corners.
            if (this._desksEnabled && value <= 1)
                return null;
            const pickerLayout = workspace._container?.layout_manager?.stateAdjustment?.value ?? 0;
            if (![value, pickerLayout, workspace.width, workspace.height].every(Number.isFinite) ||
                workspace.width <= 0 || workspace.height <= 0)
                return null;
            // GNOME rounds the window picker's card itself, and there a hovered preview's
            // close button sits on the window's corner, so these fade out toward that layout.
            const overview = Math.clamp(value, 0, 1);
            const cardFactor = overview * (1 - pickerLayout);
            const screenRadius = this._screenRadius() * (1 - overview);
            if (cardFactor === 0 && screenRadius === 0)
                return null;
            const background = workspace._background;
            const bin = background?._bin;
            const monitor = Main.layoutManager.monitors[background?._monitorIndex];
            if (!bin || !monitor || !Number.isFinite(monitor.width) || monitor.width <= 0)
                return null;
            const outer = background.get_allocation_box();
            const box = bin.get_allocation_box();
            if (![outer.x1, outer.y1, box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) ||
                box.get_width() <= 0 || box.get_height() <= 0)
                return null;
            let [x1, y1] = [outer.x1 + box.x1, outer.y1 + box.y1];
            let [x2, y2] = [x1 + box.get_width(), y1 + box.get_height()];
            const cardWidth = x2 - x1;
            // Between the window picker and the app grid, previews can run a little past the
            // wallpaper; round the outermost edges so the corners never notch a window.
            for (const preview of workspace._container?.get_children() ?? []) {
                const content = preview.windowContainer;
                if (!preview.visible || !content)
                    continue;
                if (![content.width, content.height].every(Number.isFinite) ||
                    content.width <= 0 || content.height <= 0)
                    return null;
                for (const [px, py] of [[0, 0], [content.width, content.height]]) {
                    const point = content.apply_relative_transform_to_point(workspace,
                        new Graphene.Point3D({x: px, y: py, z: 0}));
                    if (![point.x, point.y].every(Number.isFinite))
                        return null;
                    [x1, y1] = [Math.min(x1, point.x), Math.min(y1, point.y)];
                    [x2, y2] = [Math.max(x2, point.x), Math.max(y2, point.y)];
                }
            }
            // Toward the desktop the card grows to fill the monitor, where its corners meet the
            // screen's rounded ones instead of turning square.
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            if (!Number.isFinite(scaleFactor) || scaleFactor <= 0)
                return null;
            const color = Main.layoutManager.overviewGroup.get_theme_node().get_background_color();
            return {
                x: x1, y: y1,
                width: x2 - x1,
                height: y2 - y1,
                radius: scaledRadius(cardWidth, monitor.width) * cardFactor + scaleFactor * screenRadius,
                color,
            };
        });
    }

    disable() {
        this._enabled = false;
        this._settings.disconnectObject(this);
        this._injections.clear();
        this._syncBackgrounds();
        for (const actor of this._actors) {
            actor.disconnectObject(this);
            actor.remove_effect_by_name(EFFECT_NAME);
        }
        this._actors.clear();
        this._injections = null;
        this._actors = null;
    }
}
