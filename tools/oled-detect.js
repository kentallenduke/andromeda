#!/usr/bin/env -S gjs -m
import {readDisplayEdids} from '../lib/oledDetect.js';

const displays = await readDisplayEdids();
for (const {connector, vendor, product, name, oled, signal} of displays) {
    const id = product === null ? 'unknown' : `0x${product.toString(16).padStart(4, '0')}`;
    print(`${connector}: vendor=${vendor ?? 'unknown'} product=${id} name=${name ?? 'unknown'} — ` +
        `${oled ? 'OLED' : 'not OLED'} (${signal ?? 'no OLED signal'})`);
}
