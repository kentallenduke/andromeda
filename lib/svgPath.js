// Compile SVG path data once and replay it into a Cairo context at any scale.
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const SEPARATOR = /[\t\n\f\r ,]*/y;
const COMMANDS = 'MLHVCSQTAZ';

function arc(emit, x, y, rx, ry, rotation, large, sweep, endX, endY) {
    if (x === endX && y === endY)
        return;
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    if (!rx || !ry) {
        emit('lineTo', endX, endY);
        return;
    }

    // SVG endpoint-to-center conversion in normalized ellipse coordinates.
    const angle = rotation * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const dx = (x - endX) / 2, dy = (y - endY) / 2;
    const localX = cos * dx + sin * dy, localY = -sin * dx + cos * dy;
    const scale = Math.max(1, Math.hypot(localX / rx, localY / ry));
    rx *= scale;
    ry *= scale;
    const px = localX / rx, py = localY / ry;
    const length = px * px + py * py;
    const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / length - 1));
    const cx = factor * py, cy = -factor * px;
    const ax = px - cx, ay = py - cy;
    const bx = -px - cx, by = -py - cy;
    let theta = Math.atan2(ay, ax);
    let delta = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    if (sweep && delta < 0)
        delta += 2 * Math.PI;
    else if (!sweep && delta > 0)
        delta -= 2 * Math.PI;

    const midX = (x + endX) / 2, midY = (y + endY) / 2;
    const point = (u, v) => [midX + cos * rx * (u + cx) - sin * ry * (v + cy),
        midY + sin * rx * (u + cx) + cos * ry * (v + cy)];
    const count = Math.ceil(Math.abs(delta) / (Math.PI / 2));
    const step = delta / count;
    const tangent = 4 / 3 * Math.tan(step / 4);
    for (let i = 0; i < count; i++) {
        const u = Math.cos(theta), v = Math.sin(theta);
        theta += step;
        const nextU = Math.cos(theta), nextV = Math.sin(theta);
        emit('curveTo', ...point(u - tangent * v, v + tangent * u),
            ...point(nextU + tangent * nextV, nextV - tangent * nextU),
            ...(i === count - 1 ? [endX, endY] : point(nextU, nextV)));
    }
}

export function compileSvgPath(d) {
    const ops = [];
    const emit = (method, ...args) => ops.push([method, args]);
    let pos = 0, command = '', previous = '';
    let x = 0, y = 0, startX = 0, startY = 0, controlX = 0, controlY = 0;
    const skip = () => {
        SEPARATOR.lastIndex = pos;
        pos += SEPARATOR.exec(d)[0].length;
    };
    const invalid = () => new Error(`Invalid SVG path at offset ${pos}`);
    const number = () => {
        skip();
        NUMBER.lastIndex = pos;
        const match = NUMBER.exec(d);
        if (!match || !Number.isFinite(Number(match[0])))
            throw invalid();
        pos = NUMBER.lastIndex;
        return Number(match[0]);
    };
    const flag = () => {
        skip();
        if (d[pos] !== '0' && d[pos] !== '1')
            throw invalid();
        return d[pos++] === '1';
    };

    for (skip(); pos < d.length; skip()) {
        if (COMMANDS.includes(d[pos].toUpperCase()))
            command = d[pos++];
        if (!command || (!previous && command.toUpperCase() !== 'M'))
            throw invalid();
        const type = command.toUpperCase();
        const relative = command !== type;
        const nextX = () => number() + (relative ? x : 0);
        const nextY = () => number() + (relative ? y : 0);
        const line = (endX, endY) => {
            emit('lineTo', endX, endY);
            x = endX;
            y = endY;
        };
        const cubic = (x1, y1, x2, y2, endX, endY) => {
            emit('curveTo', x1, y1, x2, y2, endX, endY);
            x = endX;
            y = endY;
        };
        switch (type) {
        case 'M':
            x = startX = nextX();
            y = startY = nextY();
            emit('moveTo', x, y);
            command = relative ? 'l' : 'L';
            break;
        case 'L':
            line(nextX(), nextY());
            break;
        case 'H':
            line(nextX(), y);
            break;
        case 'V':
            line(x, nextY());
            break;
        case 'C':
        case 'S': {
            const reflect = previous === 'C' || previous === 'S';
            const x1 = type === 'C' ? nextX() : reflect ? 2 * x - controlX : x;
            const y1 = type === 'C' ? nextY() : reflect ? 2 * y - controlY : y;
            controlX = nextX();
            controlY = nextY();
            cubic(x1, y1, controlX, controlY, nextX(), nextY());
            break;
        }
        case 'Q':
        case 'T': {
            const reflect = previous === 'Q' || previous === 'T';
            controlX = type === 'Q' ? nextX() : reflect ? 2 * x - controlX : x;
            controlY = type === 'Q' ? nextY() : reflect ? 2 * y - controlY : y;
            const endX = nextX(), endY = nextY();
            cubic(x + (controlX - x) * 2 / 3, y + (controlY - y) * 2 / 3,
                endX + (controlX - endX) * 2 / 3, endY + (controlY - endY) * 2 / 3,
                endX, endY);
            break;
        }
        case 'A': {
            const rx = number(), ry = number(), rotation = number();
            const large = flag(), sweep = flag();
            const endX = nextX(), endY = nextY();
            arc(emit, x, y, rx, ry, rotation, large, sweep, endX, endY);
            x = endX;
            y = endY;
            break;
        }
        case 'Z':
            emit('closePath');
            x = startX;
            y = startY;
            command = '';
            break;
        }
        previous = type;
    }

    return cr => {
        for (const [method, args] of ops)
            cr[method](...args);
    };
}

export function appendSvgPath(cr, d) {
    compileSvgPath(d)(cr);
}
