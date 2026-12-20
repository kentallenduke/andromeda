/* global require, __dirname, module */
const fs = require('fs');
const path = require('path');

function probeSource() {
    const root = path.join(__dirname, 'probe/probe-ext');
    const steps = fs.readdirSync(path.join(root, 'steps'))
        .filter(name => name.endsWith('.js')).sort().map(name => `steps/${name}`);
    return ['extension.js', 'common.js', ...steps]
        .map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
}

module.exports = {probeSource};
