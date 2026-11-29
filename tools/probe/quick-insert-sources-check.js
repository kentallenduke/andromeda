// No display or D-Bus needed. See quick-insert.md for the isolated fixture environment.
import Gio from 'gi://Gio';

import {calculate, dates, discoverSearchProviders, fold, providerTerms,
    providerText} from '../../lib/quickInsertSources.js';

let checks = 0;
function equal(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const providers = await discoverSearchProviders(new Gio.Cancellable());
equal([...providers.keys()].sort(), ['calendar', 'clocks', 'contacts', 'weather']);
for (const [category, provider] of providers) {
    equal(provider.busName, 'org.gnome.Andromeda.QuickInsertProvider');
    equal(provider.objectPath.split('/').at(-1).toLowerCase(), category);
}
equal(providerTerms('clocks', 'time in São Paulo'), ['São', 'Paulo']);
equal(providerTerms('clocks', 'Lisbon time'), ['Lisbon']);
equal(providerTerms('weather', 'weather in Lisbon'), ['Lisbon']);
equal(providerTerms('weather', 'Lisbon weather'), ['Lisbon']);
equal(providerTerms('weather', 'weather', 'Lisbon'), ['Lisbon']);
equal(providerTerms('weather', 'weather'), ['weather']);
equal(providerTerms('contacts', '  Lis   Reed '), ['Lis', 'Reed']);
equal(providerText('calendar', 'Planning', 'Today, 10:00'), 'Planning, Today, 10:00');
equal(providerText('calendar', 'Planning', ''), 'Planning');
equal(providerText('contacts', 'Lis', 'lis@example.test'), 'lis@example.test');
equal(providerText('contacts', 'Lis', '+1 (555) 123-4567'), '+1 (555) 123-4567');
equal(providerText('contacts', 'Lis', 'Phone: +1 (555) 123-4567'), 'Phone: +1 (555) 123-4567');
equal(providerText('contacts', 'Lis', 'Designer'), 'Lis');
equal(providerText('contacts', 'Lis', 'Office 42'), 'Lis');
equal(providerText('clocks', 'Lisbon', '16:05'), 'Lisbon 16:05');
equal(providerText('weather', 'Lisbon', '18°, Sunny'), 'Lisbon 18°, Sunny');
equal(fold('ＣＡＦÉ'), fold('cafe\u0301'));
equal(calculate('12 * 7 + 3'), '87');
equal(calculate('5 km in mi'), '3.106855961 mi');
equal(dates('today', '24h').length, 4);
print(`Drop-in sources: ${checks} checks passed (no D-Bus).`);
