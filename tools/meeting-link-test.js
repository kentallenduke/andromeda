import {meetingLink} from '../lib/meetingLink.js';

let checks = 0;
function equal(value, expected, message) {
    if (value !== expected)
        throw new Error(`${message}: expected ${expected}, got ${value}`);
    checks++;
}

const meet = 'https://meet.google.com/abc-defg-hij';
const zoom = 'https://zoom.us/j/123456789?pwd=secret';
const teams = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_ID%40thread.v2/0?context=%7B%7D';
const webex = 'https://example.webex.com/meet/jamie';
const event = fields => `BEGIN:VEVENT\r\n${fields}\r\nEND:VEVENT`;
for (const url of [
    meet, 'HTTPS://MEET.GOOGLE.COM/abc-defg-hij', zoom, 'https://a.b.zoom.us/my/jamie',
    'https://zoomgov.com/w/123', 'https://agency.zoomgov.com/s/123',
    teams, 'https://teams.microsoft.com/meet/123', 'https://teams.live.com/meet/123',
    'https://teams.cloud.microsoft/meet/123', 'https://teams.cloud.microsoft/l/meetup-join/123/0',
    webex, 'https://webex.com/join/123', 'https://sub.webex.com/wbxmjs/123',
    'https://sub.webex.com/j.php?MTID=xyz', 'https://sub.webex.com/m/123',
])
    equal(meetingLink(event(`URL:${url}`)), url, url);

for (const url of [
    'http://meet.google.com/abc-defg-hij', 'ftp://zoom.us/j/123', 'zoom.us/j/123',
    'https://jamie@zoom.us/j/123', 'https://jamie:secret@zoom.us/j/123', 'https://@zoom.us/j/123',
    'https://zoom.us:443/j/123', 'https://zoom.us:8443/j/123', 'https://zoom.us:/j/123',
    'https://zoom.us.example.com/j/123', 'https://notzoom.us/j/123', 'https://notzoomgov.com/j/123',
    'https://zoom.gov/j/123', 'https://.zoom.us/j/123', 'https://zoom.us./j/123', 'https://a..zoom.us/j/123',
    'https://meet.google.com.example.com/abc-defg-hij', 'https://sub.meet.google.com/abc-defg-hij',
    'https://sub.teams.microsoft.com/meet/123', 'https://teams.microsoft.com.example.com/meet/123',
    'https://webex.com.example.com/meet/123', 'https://notwebex.com/meet/123',
    'https://zoom.us@other.example/j/123', 'https://zoom.us\\@other.example/j/123',
    'https://%7aoom.us/j/123', 'https://example.com/meet/123',
    'https://meet.google.com/', 'https://meet.google.com/code/extra',
    'https://zoom.us/j/', 'https://zoom.us/j//123', 'https://zoom.us/profile', 'https://zoom.us/j/../profile',
    'https://zoom.us/j/%2e%2e/profile', 'https://teams.microsoft.com/l/chat/0',
    'https://teams.live.com/l/meetup-join/123', 'https://teams.cloud.microsoft/l/chat/0',
    'https://webex.com/j.php-extra', 'https://webex.com/meetings',
])
    equal(meetingLink(event(`DESCRIPTION:${url}`)), null, url);

const fields = [`X-GOOGLE-CONFERENCE:${meet}`, `CONFERENCE;VALUE=URI:${zoom}`,
    `URL:${teams}`, `LOCATION:${webex}`, 'DESCRIPTION:https://teams.live.com/meet/123'];
for (const [i, expected] of [meet, zoom, teams, webex, 'https://teams.live.com/meet/123'].entries())
    equal(meetingLink(event(fields.slice(i).reverse().join('\r\n'))), expected, `precedence for property ${i + 1}`);

equal(meetingLink(event('x-google-conference:https://meet.google.com/abc-\r\n defg-\r\n\thij')), meet,
    'unfolds lines with a space or tab and accepts lowercase property names');
equal(meetingLink(event(`CONFERENCE;LABEL="From: ${meet}";VALUE=URI:${zoom}`)), zoom, 'only the property value is searched');
equal(meetingLink(event(`URL:http://zoom.us/j/1\r\nURL:${zoom}\r\nURL:${teams}`)), zoom, 'the first accepted repeated URL wins');
equal(meetingLink(event(`DESCRIPTION:Rejected https://other.example/j/1\\nJoin (${meet})! Then ${zoom}`)), meet,
    'unescapes newlines, trims punctuation and skips unrelated links');
equal(meetingLink(event('LOCATION:Online\\, https://zoom.us/j/123?pwd=a\\,b\\;c')), 'https://zoom.us/j/123?pwd=a,b;c',
    'unescapes commas and semicolons within the link');
equal(meetingLink(event('DESCRIPTION:<a href="https://zoom.us/j/123?pwd=abc&amp;from=calendar">Join</a>')),
    'https://zoom.us/j/123?pwd=abc&from=calendar', 'extracts HTML links and decodes ampersands');
equal(meetingLink(event(`DESCRIPTION:<${webex}>\r\nSUMMARY:${zoom}`)), webex, 'angles terminate links and unlisted properties are ignored');
equal(meetingLink(event(`BEGIN:VALARM\r\nDESCRIPTION:${meet}\r\nEND:VALARM`)), null, 'alarm links are ignored');
equal(meetingLink(event('LOCATION:Meeting room')), null, 'an offline event has no link');
print(`meeting-link-test: ${checks} checks passed`);
