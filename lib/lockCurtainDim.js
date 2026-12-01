// The startup cover shares these values without importing the clock or wallpaper blur.
export const BOUNCER_DIM = 0.32;
export const curtainDim = light => light ? 0.24 : BOUNCER_DIM;
// The curtain scrim is a BOUNCER_DIM fill whose opacity sets the dim.
export const curtainScrimOpacity = light => Math.round(255 * curtainDim(light) / BOUNCER_DIM);
