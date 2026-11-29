import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';

export function writeArtFixture(path, width, height, rectangles) {
    const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
    const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, width, height);
    const cr = new Cairo.Context(surface);
    // Cairo can encode PNG fixtures when the sandbox blocks glycin.
    for (const [x, y, w, h, color] of rectangles) {
        image.new_subpixbuf(x, y, w, h).fill(color);
        cr.setSourceRGB(...[24, 16, 8].map(shift => ((color >>> shift) & 255) / 255));
        cr.rectangle(x, y, w, h);
        cr.fill();
    }
    cr.$dispose();
    surface.writeToPNG(path);
    return image;
}

export function writeMediaArtFixtures(widePath, squarePath) {
    const wide = writeArtFixture(widePath, 1600, 400, [
        [0, 0, 1600, 400, 0xff0000ff],
        [400, 0, 96, 400, 0x00ff00ff],
        [496, 0, 608, 400, 0x0000ffff],
        [1104, 0, 96, 400, 0xffff00ff],
        [0, 0, 1600, 40, 0xffffffff],
        [0, 360, 1600, 40, 0x000000ff],
    ]);
    const square = writeArtFixture(squarePath, 800, 800, [
        [0, 0, 800, 800, 0xff0000ff],
        [0, 128, 800, 72, 0x00ff00ff],
        [0, 200, 800, 400, 0x0000ffff],
        [0, 600, 800, 72, 0xffff00ff],
    ]);
    return [wide, square];
}
