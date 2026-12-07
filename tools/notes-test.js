import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {deleteTree} from '../lib/desktopActions.js';
import {DesktopStore} from '../lib/desktopStore.js';
import {NotesModel} from '../lib/notesModel.js';
import {changeText, checklistItemState, checklistPatch, formatRange, length, noteKeyEdit, replaceRange, toggleBullets} from '../lib/notesFormatting.js';
import {NOTE_COLORS, noteSurface} from '../lib/noteColors.js';
import {noteAttributes} from '../lib/notesRender.js';
let checks = 0;
function assert(value, message) { if (!value) throw new Error(message); checks++; }
const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-notes-test-XXXXXX'));
const store = new DesktopStore(directory.get_child('notes.json'));
const note = store.createNote();
let calls = 0, stop;
const render = () => {
    calls++;
    if (calls > 3) throw new Error('Unbounded note notification dispatch');
    stop(); stop = store.watchNotes(render);
    store.updateNote(note.id, {text: 'Nested update'});
};
stop = store.watchNotes(render);
store.updateNote(note.id, {text: 'Outer update'});
assert(calls === 1 && note.text === 'Nested update', 'listener replacement and nested writes finish in one bounded dispatch');
store.updateNote(note.id, {text: 'Nested update'});
assert(calls === 1, 'saving an identical model snapshot is a no-op');
stop(); store.flush();
const observed = [];
const unwatchReader = store.watchNotes(() => observed.push(note.text));
const unwatchWriter = store.watchNotes(() => store.updateNote(note.id, {text: 'Final nested value'}));
store.updateNote(note.id, {text: 'Intermediate value'});
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(observed.at(-1) === 'Final nested value', 'earlier observers catch up with a nested edit on a later main-loop turn');
unwatchReader(); unwatchWriter(); store.flush();
assert(!store._noteNotifyIdle, 'last observer releases any deferred notification source');

let state = {text: 'A😀 café', spans: [{start: 1, end: 7, style: 'bold'}]};
state = replaceRange(state, 2, 2, '新');
assert(state.text === 'A😀新 café' && state.spans[0].end === 8, 'insertion shifts Unicode character spans');
state = replaceRange(state, 0, 3, 'Z');
assert(state.text === 'Z café' && state.spans[0].start === 1 && state.spans[0].end === 6, 'replacement clips and shifts spans');
state = changeText(state, 'Z café!');
assert(state.spans[0].end === 7, 'typing at the end of styled text inherits the style');
state = formatRange(state, 2, 4, 'bold');
assert(state.spans.length === 2 && state.spans[0].end === 2 && state.spans[1].start === 4, 'toggle splits an existing style');
state = formatRange(state, 0, length(state.text), 'clear');
assert(!state.spans.length, 'clear formatting removes styles without changing plain text');
state = {text: 'one\ntwo\nthree', spans: [{start: 4, end: 7, style: 'italic'}]};
state = toggleBullets(state, 0, 7);
assert(state.text === '• one\n• two\nthree' && state.spans[0].start === 8, 'bullets apply to selected lines and shift existing styles');
state = noteKeyEdit(state, 5, 5, 'Enter');
assert(state.text.startsWith('• one\n• \n'), 'Enter continues the bullet');
state = noteKeyEdit(state, 8, 8, 'Enter');
assert(state.text.startsWith('• one\n\n'), 'Enter on an empty bullet ends the list');
state = noteKeyEdit({text: '• one', spans: []}, 2, 2, 'Backspace');
assert(state.text === 'one' && state.cursor === 0, 'Backspace at the content start removes the bullet');
assert(noteKeyEdit({text: 'plain', spans: []}, 0, 0, 'Backspace') === null, 'ordinary Backspace stays native');
assert(noteKeyEdit({text: 'abc', spans: []}, 1, 2, 'Enter').text === 'a\nc', 'Enter replaces the selection');
const model = new NotesModel([{id: 'old', text: 'Original 😀\ntext'}], () => 42, () => 'new');
assert(model.get('old').color === 'default' && !model.get('old').spans.length && model.text('old') === 'Original 😀\ntext', 'legacy notes migrate unchanged');
model.update('old', {color: 'fog', spans: [{start: 0, end: 8, style: 'h1'}]});
const restored = new NotesModel(JSON.parse(JSON.stringify(model.notes)));
assert(restored.get('old').color === 'fog' && restored.get('old').spans[0].end === 8, 'color and spans round trip');
assert(!model.update('old', {color: 'fog'}), 'identical color does not notify');
model.setText('old', 'XOriginal 😀\ntext');
assert(model.get('old').spans[0].start === 1, 'text-only writes from another view shift stored spans');
const lum = hex => {
    const v = hex.slice(1).match(/../g).map(x => parseInt(x, 16) / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return v[0] * .2126 + v[1] * .7152 + v[2] * .0722;
};
for (const color of NOTE_COLORS.slice(1)) {
    for (const light of [true, false]) {
        const a = lum(color[light ? 'light' : 'dark']), b = lum(light ? '#202124' : '#ffffff');
        assert((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${color.id}: accessible ink in both schemes`);
        assert(noteSurface(color.id, light).includes(color[light ? 'light' : 'dark']), 'surface uses the recovered color');
    }
}
assert(noteSurface('default', true) === '', 'Default leaves dynamic card colors to the theme');
assert(noteAttributes('😀éabc', [{start: 1, end: 2, style: 'italic'}]).to_string().includes('4 6 style italic'),
    'Pango attributes use UTF-8 bytes for Unicode character spans');
const repeated = {text: 'aaa', spans: [{start: 1, end: 2, style: 'underline'}]};
assert(replaceRange(repeated, 0, 0, 'a').spans[0].start === 2,
    'explicit buffer positions distinguish insertion into repeated text');
assert(replaceRange(repeated, 0, 1, '').spans[0].start === 0,
    'explicit buffer positions distinguish deletion from repeated text');
assert(replaceRange({text: 'bold', spans: [{start: 0, end: 4, style: 'bold'}]}, 0, 4, 'paste').spans[0].end === 5,
    'replacing a selected styled word preserves its style');
let selected = {text: 'top\nline\nbottom', spans: [{start: 4, end: 8, style: 'italic'}]};
selected = formatRange(selected, 5, 6, 'h1');
assert(selected.spans.some(span => span.style === 'h1' && span.start === 4 && span.end === 8), 'headings apply to whole paragraphs');
selected = formatRange(selected, 5, 6, 'h2');
assert(!selected.spans.some(span => span.style === 'h1') && selected.spans.some(span => span.style === 'h2'), 'H2 replaces H1');
selected = formatRange(selected, 5, 6, 'normal');
assert(selected.spans.length === 1 && selected.spans[0].style === 'italic', 'Normal resets headings and preserves inline styles');
const checklist = model.create({checklist: [], text: 'First\n☑ Second'});
model.setText(checklist.id, `${model.text(checklist.id)}\n☐ `);
assert(checklist.checklist.length === 3 && checklist.checklist[1].checked && checklist.checklist[2].text === '', 'new empty checklist items survive Enter');
const inline = new NotesModel([{id: 'list', checklist: [
    {id: 'a', text: '😀é', checked: true}, {id: 'b', text: 'Same', checked: false}, {id: 'c', text: 'Same', checked: true}],
spans: [{start: 2, end: 4, style: 'bold'}, {start: 14, end: 18, style: 'italic'}]}]);
const list = inline.get('list');
assert(checklistItemState(list, 0).spans[0].end === 2 && checklistItemState(list, 2).spans[0].style === 'italic',
    'item formatting slices Unicode offsets past checkbox prefixes and duplicate text');
inline.update(list.id, checklistPatch(list, list.checklist.map(item => item.id === 'a' ? {...item, text: 'Edited'} : item),
    'a', {text: 'Edited', spans: [{start: 0, end: 6, style: 'underline'}]}));
assert(list.checklist[0].id === 'a' && list.checklist[0].checked && list.spans.some(span => span.start === 18 && span.end === 22),
    'inline text edits keep identity/completion and shift other item styles');
inline.update(list.id, checklistPatch(list, list.checklist.filter(item => item.id !== 'b')));
assert(list.checklist[1].id === 'c' && list.checklist[1].checked && list.spans.some(span => span.start === 11 && span.end === 15),
    'removing a duplicate preserves the surviving item identity and formatting');
const inlineRestored = new NotesModel(JSON.parse(JSON.stringify(inline.notes)));
assert(inlineRestored.text('list') === '☑ Edited\n☑ Same' && inlineRestored.get('list').spans.length === 2,
    'inline checklist changes round trip with the plain Quick note mirror and rich spans');
await deleteTree(directory, null);
print(`${checks} notes checks passed`);
