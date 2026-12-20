// No display, settings or D-Bus: gjs -m tools/phone-notification-sections-test.js
import {findPhoneNotificationLink, splitPhoneNotifications, phoneNotificationApp, foldPhoneNotificationBody,
    phoneNotificationStack} from '../lib/phoneNotificationSections.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const pixel = {id: 'pixel', name: 'Pixel', paired: true, connected: true, battery: {level: 72}};
const tablet = {id: 'tablet', name: 'Tablet', paired: true, connected: false};
const stranger = {id: 'stranger', paired: false};
const description = (id, timestamp, deviceId = null, remoteId = 'remote', isPhoneSource = true) =>
    ({id, timestamp, deviceId, remoteId, isPhoneSource});
const descriptions = [
    description('desktop', 8, 'pixel', 'remote', false),
    description('old-pixel', 1, 'pixel'),
    description('new-tablet', 10, 'tablet'),
    description('pair', 20, 'pixel', 'pair-request'),
    description('unpaired', 30, 'stranger'),
    description('own', 40),
    description('unknown', 50, 'gone'),
    description('new-pixel', 9, 'pixel', 'app|remote|id'),
    description('malformed', 60, 'pixel', ''),
];
const devices = [pixel, stranger, tablet];
const result = splitPhoneNotifications(descriptions, devices);
assert(result.computer.map(item => item.id).join() === 'desktop,pair,unpaired,own,unknown,malformed',
    'only mirrored notifications from our source and a paired device leave the computer, keeping its order');
assert(result.phones.map(section => section.device.id).join() === 'tablet,pixel', 'sections ordered by newest notification, including offline phones');
assert(result.phones[1].notifications.map(item => item.id).join() === 'new-pixel,old-pixel', 'cards newest first, remote ids are not reparsed');
assert(result.phones[1].device === pixel, 'device facts retained');
assert(descriptions[1].id === 'old-pixel' && devices[0] === pixel, 'inputs are not sorted or mutated');
const changed = splitPhoneNotifications(descriptions, [{...pixel, name: 'Renamed', battery: {level: 0}}, {...tablet, paired: false}]);
assert(changed.phones.length === 1 && changed.phones[0].device.name === 'Renamed' &&
    changed.phones[0].device.battery.level === 0 && changed.computer.some(item => item.id === 'new-tablet'),
    'rename, battery and unpair are derived from current facts');
assert(splitPhoneNotifications(descriptions, []).computer.length === descriptions.length, 'disabled or missing device list restores computer notifications');
assert(splitPhoneNotifications([], devices).phones.length === 0, 'no empty phone sections');
const phoneOnly = splitPhoneNotifications([descriptions[1]], devices);
assert(phoneOnly.computer.length === 0 && phoneOnly.phones.length === 1, 'phone-only tray has no empty computer part');
const ties = splitPhoneNotifications([description('one', 1, 'pixel'), description('two', 1, 'tablet'),
    description('three', 1, 'pixel')], devices);
assert(ties.phones.map(section => section.device.id).join() === 'pixel,tablet' &&
    ties.phones[0].notifications.map(item => item.id).join() === 'one,three', 'equal timestamps keep a stable order');
print('Phone notification sections: provenance, pairing, exclusions, order, empty parts and live facts PASS');

for (const [count, plates] of [[0, 0], [1, 0], [2, 1], [3, 2], [9, 2]]) {
    const cards = Array.from({length: count}, (_, i) => ({id: `card-${i}`}));
    const collapsed = phoneNotificationStack(cards);
    const expanded = phoneNotificationStack(cards, true);
    assert(collapsed.plates === plates && collapsed.visible.length === Math.min(1, count) &&
        (!count || collapsed.visible[0] === cards[0]), `${count} cards: collapsed shows only newest and caps plates at two`);
    assert(expanded.plates === 0 && expanded.visible.length === count && expanded.visible.every((card, i) => card === cards[i]),
        `${count} cards: expanded keeps the full order without plates`);
    assert(cards.length === count && expanded.visible !== cards, 'stack helpers never mutate or share the input array');
}
const stackCards = result.phones[1].notifications;
assert(phoneNotificationStack(stackCards).visible[0].id === 'new-pixel' &&
    phoneNotificationStack(stackCards.slice(1)).visible[0].id === 'old-pixel', 'removing newest promotes the next card');
assert(phoneNotificationStack([descriptions[2], ...stackCards]).visible[0] === descriptions[2], 'arrival becomes newest without expanding');
print('Collapsed phone stack: empty/1/2/3/9 cards, plate cap, newest-only visibility, promotion and arrivals PASS');

for (const [category, app] of [
    ['x-andromeda-phone-app:Messages', 'Messages'],
    ['x-andromeda-phone-app:  Chat: Work · 家族  ', 'Chat: Work · 家族'],
    ['x-andromeda-phone-app:', ''], ['x-andromeda-phone-app:  ', ''],
    ['email.arrived', ''], ['other:x-andromeda-phone-app:Messages', ''],
    [null, ''], [undefined, ''], [42, ''], [['Messages'], ''],
])
    assert(phoneNotificationApp(category) === app, `category parsing: ${category}`);
for (const [body, folded] of [
    ['Googlebook:\n\n 482913\t is your code\r\n', 'Googlebook: 482913 is your code'],
    [' one\u00a0\u2003two\u2028three ', 'one two three'], ['Already one line', 'Already one line'],
    [`New message${' \u034f\u200c\u00a0'.repeat(150)}${'\u2007\u200b'.repeat(20)}`, 'New message'],
    ['\u200c\u200done\u200d\u2029\u200ctwo\u200d\u200c', 'one two'],
    ['👨\u200d👩\u200d👧', '👨\u200d👩\u200d👧'],
    ['می\u200cخواهم', 'می\u200cخواهم'],
    ['', ''], [null, ''], [undefined, ''],
])
    assert(foldPhoneNotificationBody(body) === folded, `phone body folds to ${JSON.stringify(folded)}`);
print('Phone card fields: category parsing, whitespace and filler folding PASS');

const maxLink = `https://example.com/${'a'.repeat(2028)}`;
const exampleLink = 'https://example.com/a';
for (const [title, body, uri, host] of [
    ['New message', 'Look at https://www.reddit.com/r/gnome/comments/abc/', 'https://www.reddit.com/r/gnome/comments/abc/', 'reddit.com'],
    ['www.example.com/a', '', 'https://www.example.com/a', 'example.com'],
    ['', `${exampleLink}.`, exampleLink, 'example.com'],
    ['', `(See ${exampleLink}),`, exampleLink, 'example.com'],
    ['', `“${exampleLink}”`, exampleLink, 'example.com'],
    ['', `<${exampleLink}>`, exampleLink, 'example.com'],
    ['', '(see https://en.wikipedia.org/wiki/Mars_(planet))', 'https://en.wikipedia.org/wiki/Mars_(planet)', 'en.wikipedia.org'],
    ['HTTPS://Example.COM', '', 'HTTPS://Example.COM', 'example.com'],
    ['https://ex\u200bample.com/a', '', exampleLink, 'example.com'],
    [exampleLink, `See ${exampleLink}.`, exampleLink, 'example.com'],
    ['https://bücher.example/', '', 'https://bücher.example/', 'xn--bcher-kva.example'],
    [maxLink, '', maxLink, 'example.com'],
]) {
    const link = findPhoneNotificationLink(title, body);
    assert(link?.uri === uri && link.host === host, 'a single valid web link preserves the URI and gives a safe host label');
}
for (const [title, body] of [
    ['', 'https://x.example/abc…'], ['', '(https://x.example/abc...),'],
    ['', `“${exampleLink}”,“https://example.org/b”`],
    [exampleLink, 'www.example.com/b'], ['', 'ftp://www.example.com/'], ['', 'javascript:https://example.com/'],
    ['', 'file:///home/example.txt'], ['', 'https://localhost/'], ['', 'https://user@bank.example'], ['', 'https://@bank.example'],
    [`${maxLink}a`, ''], ['A regular notification', 'No link here'], ['reddit.com/r/gnome', 'bit.ly/example'],
]) {
    assert(findPhoneNotificationLink(title, body) === null, 'ambiguous, unsupported or truncated links are ignored');
}
print('Phone card links: candidates, trimming, deduplication, IDNA and rejection PASS');
