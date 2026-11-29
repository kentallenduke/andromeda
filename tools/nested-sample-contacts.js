// Adds sample contacts and calendar events to the nested session's built-in address book
// and calendar (Evolution Data Server on the private bus), for the contact widgets and the
// calendar widgets (Today, schedule, month, Up next, At a Glance) through the Shell's own
// calendar server. Never run it on your own session bus.
// Run inside the nested session: tools/nested.sh --sample-data starts it and stops it with the shell.
import EDataServer from 'gi://EDataServer?version=1.2';
import EBook from 'gi://EBook?version=1.2';
import EBookContacts from 'gi://EBookContacts?version=1.2';
import ECal from 'gi://ECal?version=2.0';
import ICalGLib from 'gi://ICalGLib?version=3.0';
import GLib from 'gi://GLib';

const CONTACTS = [
    {name: 'Alex Rivera', email: 'alex@example.com', phone: '+1 555 0100', favorite: true},
    {name: 'Sam Chen', email: 'sam.chen@example.com', phone: '+1 555 0101', favorite: true},
    {name: 'Priya Patel', email: 'priya@example.com', favorite: true},
    {name: 'Jordan Lee', email: 'jordan.lee@example.com', phone: '+1 555 0103'},
    {name: 'Morgan Diaz', phone: '+1 555 0104'},
    // Individual contact (spec 32 Rev 28): a photo and a birthday today.
    {name: 'Jamie Park', email: 'jamie@example.com', phone: '+1 555 0105', photo: `${GLib.get_home_dir()}/Pictures/Beach.jpg`,
        birthday: GLib.DateTime.new_now_local().format('--%m-%d')},
];

function photoLine(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return `PHOTO;ENCODING=b;TYPE=JPEG:${GLib.base64_encode(bytes)}`;
    } catch (_) {
        return null;
    }
}

function vcard({name, email, phone, favorite, photo, birthday}) {
    const [given, ...rest] = name.split(' ');
    return ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, `N:${rest.join(' ')};${given};;;`,
        email && `EMAIL;TYPE=INTERNET:${email}`, phone && `TEL;TYPE=CELL:${phone}`,
        favorite && 'X-FOLKS-FAVOURITE:true', birthday && `BDAY:${birthday}`, photo && photoLine(photo), 'END:VCARD'].filter(Boolean).join('\r\n');
}

const registry = EDataServer.SourceRegistry.new_sync(null);
const source = registry.ref_builtin_address_book();
const client = EBook.BookClient.connect_sync(source, 30, null);
const [, existing] = client.get_contacts_uids_sync('(exists "full_name")', null);
if (existing.length) {
    print(`Sample contacts already present (${existing.length})`);
} else {
    const contacts = CONTACTS.map(contact => EBookContacts.Contact.new_from_vcard(vcard(contact)));
    client.add_contacts_sync(contacts, EBookContacts.BookOperationFlags.NONE, null);
    print(`Added ${contacts.length} sample contacts`);
}
// Events relative to now, so a run at any hour has something today, tomorrow and later.
const now = GLib.DateTime.new_now_local();
const at = (days, hours, minutes = 0) => now.add_days(days).add_hours(hours).add_minutes(minutes);
const stamp = time => time.format('%Y%m%dT%H%M00');
const day = time => time.format('%Y%m%d');
const EVENTS = [
    {title: 'Standup', start: at(0, 1), minutes: 30},
    {title: 'Lunch with Sam', start: at(0, 3), minutes: 60, location: 'Corner Bistro'},
    {title: 'Dentist appointment', start: at(0, 6), minutes: 45},
    {title: 'Quarterly planning review with the design and engineering teams', start: at(0, 9), minutes: 90},
    {title: "Alex's birthday", allDay: now},
    {title: 'Team offsite', allDay: now.add_days(1)},
    {title: 'Gym', start: at(1, 7), minutes: 60},
    {title: 'Flight to Denver', start: at(2, 10), minutes: 180, location: 'Terminal 2'},
    {title: 'Car service', start: at(5, 15), minutes: 60},
    {title: 'Project deadline', allDay: now.add_days(9)},
];
const calendar = ECal.Client.connect_sync(registry.ref_builtin_calendar(), ECal.ClientSourceType.EVENTS, 30, null);
const [, existingEvents] = calendar.get_object_list_sync('#t', null);
if (existingEvents.length) {
    print(`Sample events already present (${existingEvents.length})`);
} else {
    for (const [i, event] of EVENTS.entries()) {
        const lines = ['BEGIN:VEVENT', `UID:andromeda-sample-${i}@nested`, `SUMMARY:${event.title}`,
            `DTSTAMP:${stamp(now)}`];
        if (event.allDay) {
            lines.push(`DTSTART;VALUE=DATE:${day(event.allDay)}`, `DTEND;VALUE=DATE:${day(event.allDay.add_days(1))}`);
        } else {
            lines.push(`DTSTART:${stamp(event.start)}`, `DTEND:${stamp(event.start.add_minutes(event.minutes))}`);
        }
        if (event.location)
            lines.push(`LOCATION:${event.location}`);
        lines.push('END:VEVENT');
        calendar.create_object_sync(ICalGLib.Component.new_from_string(lines.join('\r\n')),
            ECal.OperationFlags.NONE, null);
    }
    print(`Added ${EVENTS.length} sample events`);
}
// Finalizing EDS clients at exit crashes gjs, so stay idle until nested.sh ends the session
// (SIGTERM skips finalization).
new GLib.MainLoop(null, false).run();
