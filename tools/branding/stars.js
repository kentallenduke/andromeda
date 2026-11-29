// Prints the About page's galaxy as JSON, so the README art matches the app.
import {createStars, starPosition} from '../../prefsGalaxy.js';

const galaxy = animated => createStars(animated).map(star => ({
    ...starPosition(star, 1), radius: star.radius, size: star.size, alpha: star.alpha,
    core: star.core, secondTone: star.secondTone,
}));

print(JSON.stringify({still: galaxy(false), full: galaxy(true)}));
