import {STOCK_WALLPAPER_URI, setStockAnimationSource, stockSlideshowChanged} from './wallpaperSlides.js';

// Reports the stock slideshow GNOME has parsed for the primary monitor. This
// only reads Shell's state: GNOME's queued background loads look their cache up
// again when they run, so nothing here may remove or replace what it holds.
export function trackStockSlideshow(layout) {
    const owner = {};
    let manager = null;
    let animation = null;

    const sync = () => {
        const primary = layout._bgManagers?.[layout.primaryIndex] ?? null;
        if (manager !== primary) {
            manager?.disconnectObject(owner);
            manager = primary;
            manager?.connectObject('loaded', sync, 'changed', sync, owner);
        }
        const background = manager?.backgroundActor?.content?.background;
        // A background that is still loading has no answer yet. Keep the last
        // one: without it consumers would read the file in today's time zone.
        if (background && !background.isLoaded)
            return;
        const current = background?._animation;
        const next = current?.file?.get_uri() === STOCK_WALLPAPER_URI ? current : null;
        if (animation !== next) {
            animation = next;
            stockSlideshowChanged();
        }
    };

    setStockAnimationSource(() => animation);
    layout.connectObject('monitors-changed', sync, owner);
    sync();
    return () => {
        setStockAnimationSource(null);
        layout.disconnectObject(owner);
        manager?.disconnectObject(owner);
    };
}
