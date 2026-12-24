#!/usr/bin/python3 -I
"""Check the Shell resources and private APIs used by this checkout."""
import argparse
from bisect import bisect_right
from collections import defaultdict, deque
from contextlib import contextmanager
from dataclasses import dataclass
from functools import cached_property
import json
import os
from pathlib import Path
import posixpath
import re

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
RESOURCE = 'resource:///org/gnome/shell/'
TREE_NAME = re.compile(r'[0-9]+(?:\.[0-9]+)*(?:-[a-zA-Z0-9][a-zA-Z0-9.-]*)?')
ID = r'[A-Za-z_$][\w$]*'
DOTTED = rf'{ID}(?:\.{ID})*'
STRING = r"""(?:'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")"""
LITERAL = rf'(?:{STRING}|`[^`\n]*`)'
IMPORT = re.compile(rf'\bimport\s+(?:(?P<bindings>\{{[^}}]*\}}|\*\s+as\s+{ID}|{ID}(?:\s*,\s*(?:\{{[^}}]*\}}|\*\s+as\s+{ID}))?)\s+from\s*)?(?P<uri>{STRING})')
DYNAMIC = re.compile(rf'\bimport\s*\(\s*(?P<uri>{LITERAL})\s*\)')
EXPORT = re.compile(rf'\bexport\s+(?:(?:async\s+)?(?:class|function\s*\*?|const|let|var)\s+(?P<decl>{ID})|(?P<default>default)\b|\{{(?P<list>[^}}]*)\}}(?:\s+from\s+(?P<uri>{STRING}))?|\*(?:\s+as\s+(?P<namespace>{ID}))?\s+from\s+(?P<star>{STRING}))')
CLASS = re.compile(rf'(?:(?P<binding>{ID})\s*=\s*(?:GObject\.registerClass\(\s*)?(?:\{{[^{{}}]*\}}\s*,\s*)?)?\bclass(?:\s+(?!extends\b)(?P<name>{ID}))?(?:\s+extends\s+(?P<parent>{DOTTED}))?\s*(?P<body>\{{)')
METHOD = re.compile(rf'(?<![\w$.])(?:(?P<static>static)\s+)?(?:(?P<kind>get|set|async)\s+)?\*?\s*(?P<name>{ID})\s*(?P<params>\()')
ASYNC = r'async[^\S\n\r\u2028\u2029]+'
FUNCTION = re.compile(rf'\b(?:{ASYNC})?function\s*\*?\s*(?P<name>{ID})\s*(?P<params>\()')
FIELD = re.compile(rf'(?m)^\s*(?:(?P<static>static)\s+)?(?P<name>{ID})\s*(?==(?!=|>)|;)')
PUNCT = (r'>>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)'
         r'|\+\+|--|[-+*%&|^]=|<<|>>|\*\*|[-{}()\[\];,<>+*%&|^!~?:=.@/`]')
TOKEN = re.compile(r"""\s*(?:
      (?P<comment>//[^\n]*|/\*[\s\S]*?\*/)
    | (?P<open_comment>/\*)
    | (?P<name>\#?(?:[^\W\d]|\$)[\w$]*)
    | (?P<number>0[xXoObB][\da-fA-F_]+n?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?)
    | (?P<string>'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*")
    | (?P<punct>""" + PUNCT + r""")
    | (?P<other>\S)
    )""", re.X)
REGEX = re.compile(r'/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n\[])+/[\w$]*')
TEMPLATE_END = re.compile(r'\\[\s\S]|`|\$\{')
# Words that are keywords unless they name a property or a method.
RESERVED = frozenset("""await break case catch class const continue debugger default delete do else export extends finally
    for function if import in instanceof let new return switch throw try typeof var void while with yield""".split())
CONTROL = frozenset(('if', 'for', 'while', 'with', 'switch', 'catch'))
BLOCK_WORDS = frozenset(('else', 'do', 'try', 'finally', 'catch'))
STATEMENTS = frozenset(('top', 'block', 'function', 'arrow', 'method', 'static'))
FUNCTIONS = frozenset(('top', 'function', 'arrow', 'method'))
ENDS = frozenset((')', ']', '}', '++', '--'))
# No expression may start on the line after these: the statement ends there.
RESTRICTED = frozenset(('return', 'break', 'continue', 'debugger', 'yield'))
LABELED_JUMPS = frozenset(('break', 'continue'))
# Braces whose body has its own `this`.
THIS_SCOPES = frozenset(('function', 'method', 'class'))
ASSIGNMENTS = frozenset('= += -= *= /= %= **= <<= >>= >>>= &= |= ^= ||= &&= ??='.split())
BRACKETS = re.compile(r'[(){}\[\]]')
WRITE = re.compile(rf'\.\s*(_[\w$]+)\s*(?:\+=|-=|\|\|=|&&=|\?\?=|=(?!=|>))')
PRIVATE_THIS = rf"(?<![\w$.])this\s*(?:\.\s*_[\w$]+|\[\s*['\"]_[\w$]+['\"]\s*\])"
CLASS_WRITE = re.compile(rf'(?:\+\+|--)\s*{PRIVATE_THIS}|{PRIVATE_THIS}\s*'
                         r'(?:\+\+|--|(?:\|\||&&|\?\?|\*\*|<<|>>>?|[-+*/%&|^])?=(?!=|>))')

# Audited wrappers in addition to _patch. Some supply the receiver implicitly.
HELPERS = {
    'features/desksOverview.js': {'this._wrapStateEase': 'this._adjustment'},
    'features/qsDetails.js': {'hook': None},
    'features/quickSettings.js': {'trace.hook': None},
    'features/notificationBanner.js': {'override': 'Main.messageTray'},
    'features/notificationRetention.js': {'override': None},
    'features/workspaceCorners.js': {'this._override': None},
    'lib/bouncerFingerprint.js': {'this._override': None},
    'lib/shadeReveal.js': {'this._hook': 'menu'},
}
# These _patch helpers receive the callback directly instead of a factory.
DIRECT_PATCH_HELPERS = {'features/extensionGuard.js', 'features/screenCapture.js', 'lib/sessionExit.js'}
# Direct instance patches do not have the distinctive ".prototype" syntax.
# These selectors are receivers and methods audited in the checkout. A stock
# annotation also opts any new direct instance patch into the same check.
INSTANCE_PATCHES = {
    'features/agents.js': r'daemon\.RemoveNotificationAsync',
    'features/calendar.js': r'calendar\.setDate',
    'features/desktop.js': r'menu\._boxPointer\._reposition',
    'features/desktopMenu.js': r'menu\._boxPointer\.(?:_reposition|_updateFlip)',
    'features/keyboardMenu.js': r'indicator\.(?:_addSourceIndicators|_buildPropSection)',
    'features/lowSpaceAction.js': r'daemon\.NotifyAsync',
    'features/osd.js': r'manager\.(?:show|showAll|hideAll)',
    'features/qsEdit.js': r'(?:layout\._getMaxChildWidth|this\._menu\._completeAddItem)',
    'features/quickSettings.js': r'(?:layoutManager\.modalEnded|pointer\._reposition|item\.(?:_addDevice|_notifyVolumeChange))',
    'features/quickShare.js': r'toggle\._shouldShowDevice',
    'features/screenCapture.js': r'(?:global\.get_window_actors|stream\.steal_as_bytes)',
    'features/settingsApp.js': r'manager\.openExtensionPrefs',
    'features/statusIcons.js': r'network\._updateIcon',
    'features/taskbar.js': r'(?:dash\.get_preferred_height|pointer\._reposition)',
    'features/windowMenu.js': r'pointer\._reposition',
    'features/windowTiling.js': r'(?:Main\.wm\._(?:show|hide)TilePreview|layout\._updateRegions)',
    'features/workspaceWall.js': r'(?:\w*[Tt]racker\._(?:updateGesture|endGesture|interrupt)|animation\.animateSwitch)',
    'lib/appDrag.js': r'draggable\._onEvent',
    'lib/bluetoothQuiet.js': r'client\.emit',
    'lib/ejectHelp.js': r'tracker\.get_app_from_pid',
    'lib/menuMotion.js': r'pointer\.(?:open|close)',
    'lib/sessionCleanup.js': r'Main\.overview\._syncGrab',
    'lib/sliderDrag.js': r'slider\._moveHandle',
    'lib/unifiedMenus.js': r'submenu\.open',
    'lib/windowMenuAnchor.js': r'manager\.showWindowMenuForWindow',
}
# These sites require their explicit stock annotation even for a known Main receiver.
ANNOTATED_INSTANCE_PATCHES = {
    'features/desksOverview.js': {'card.set_scale', 'display.prepareToEnterOverview', 'draggable._updateCursor'},
    'features/fullscreenFront.js': {'display.get_monitor_in_fullscreen'},
    'features/keyboardMenu.js': {'item.setOrnament'},
    'features/notificationBanner.js': {'bin.ease'},
    'features/notifications.js': {'pointer._reposition'},
    'features/osd.js': {'this.slider._moveHandle'},
    'features/phone/notifications.js': {'notification.activate'},
    'features/qsDetails.js': {'layout._getRows', 'layout._getRowHeight', 'menu._setDimmed', 'menu.open',
                              'menu.close', 'menu._setSettingsVisibility', 'menu._updateSeparatorVisibility',
                              'page.item._syncVisibility', 'source.moveMenuItem'},
    'features/qsEdit.js': {'indicator._sync'},
    'features/statusIcons.js': {'pointer._reposition'},
    'features/taskbar.js': {'this._overflowMenu._boxPointer._reposition'},
    'features/windowMenu.js': {'item.menu._needsScrollbar', 'menu.destroy'},
    'features/windowTiling.js': {'this._preview.open', 'this._preview.close'},
    'lib/notificationMotion.js': {'item.ease'},
    'lib/sessionCleanup.js': {'this._group.destroy'},
    'lib/shellSounds.js': {'prototype.play_from_file'},
    'lib/stockSessionFixes.js': {'uiGroup.destroy'},
    'lib/touchSwipe.js': {'Main.overview.hide'},
    'lib/uiGroupStop.js': {'uiGroup.set_child_above_sibling'},
    'lib/widgets/calendar.js': {'source.requestRange'},
    'lib/windowResize.js': {'this._shellwm.completed_size_change'},
}
INDEXED_PATCHES = {
    'features/qsEdit.js': ('actor', 'method'),
    'lib/bouncer.js': ('prompt', 'name'),
    'lib/shadeReveal.js': ('this._pointer', 'method'),
}
INSTANCE_DESCRIPTORS = {
    'features/notifications.js': ('processNotification', 'showBanners', 'expanded'),
    'features/quickShare.js': ('enableSound',),
    'features/screenCapture.js': ('close',),
    'features/taskbar.js': ('_queueRedisplay',),
    'lib/shellStyle.js': ('colorScheme',),
    'lib/sliderDrag.js': ('value',),
    'lib/stockSessionFixes.js': ('stylesheetName',),
    'features/workspaceWall.js': ('baseDistance',),
}
# Existing helper implementations forward a checked call. Other sites calling
# overrideMethod must resolve normally, even when they use a variable name.
FORWARDERS = {
    'features/desksOverview.js': ('target', 'name'),
    'features/desksWindows.js': ('target', 'name'),
    'features/loginScreen.js': ('target', 'name'),
    'features/notificationBanner.js': ('Object.getPrototypeOf(tray)', 'name'),
    'features/notificationRetention.js': ('prototype', 'name'),
    'features/workspaceCorners.js': ('target', 'name'),
    'lib/desktopStartup.js': ('target', 'name'),
}
# Cross-method restores whose stored data is tied to the installation below.
STORED_RESTORES = {
    ('features/endSessionDialog.js', 'EndSessionDialog.prototype', '?name'): 'original',
    ('features/lowSpaceAction.js', 'daemon', 'NotifyAsync'): 'original',
    ('features/desktopMenu.js', 'menu._boxPointer', '_reposition'): 'state.reposition',
    ('features/desktopMenu.js', 'menu._boxPointer', '_updateFlip'): 'state.updateFlip',
    ('features/windowMenu.js', 'pointer', '_reposition'): 'saved.original',
    ('features/dynamicColor.js', 'St.ThemeContext.prototype', 'set_theme'): 'patch.original',
    ('features/windowTiling.js', 'this._preview', 'open'): 'this._originalOpen',
    ('features/windowTiling.js', 'this._preview', 'close'): 'this._originalClose',
    ('lib/notificationOverflow.js', 'NotificationMessage.prototype', '_addAction'): 'hook.original',
    ('lib/widgets/calendar.js', 'source', 'requestRange'): 'shared.original',
}
ENVIRONMENT_METHODS = {
    ('gi://Clutter', 'Actor'): {'ease', 'easeAsync'},
    ('gi://St', 'Adjustment'): {'ease', 'easeAsync'},
}
# Fields that carry an installed function or its saved original/descriptor across methods.
PATCH_FIELDS = {
    'features/endSessionDialog.js': {'_originalOpen', '_originalInitDialog'},
    'features/screenKeyboard.js': {'_original'},
    'features/settingsApp.js': {'_original'},
    'features/windowTiling.js': {'_originalShow', '_originalHide'},
    'features/wifiDialog.js': {'_original'},
    'features/windowMenu.js': {'_buildMenu', '_original'},
    'features/workspaceWall.js': {'_baseDistanceDescriptor'},
    'lib/touchSwipe.js': {'_hideOverride'},
    'lib/sessionCleanup.js': {'_destroy'},
    'lib/stockSessionFixes.js': {'_destroy', '_destroyDescriptor'},
    'lib/uiGroupStop.js': {'_raise'},
    'lib/unifiedMenus.js': {'_open', '_submenuOpen', '_descriptor', '_submenuOpenDescriptor'},
    'lib/windowMenuAnchor.js': {'_open', '_reposition'},
}
MAIN_FIELDS = {
    'extensionManager': ('ui/extensionSystem.js', 'ExtensionManager'),
    'layoutManager': ('ui/layout.js', 'LayoutManager'),
    'messageTray': ('ui/messageTray.js', 'MessageTray'),
    'osdWindowManager': ('ui/osdWindow.js', 'OsdWindowManager'),
    'overview': ('ui/overview.js', 'Overview'),
    'panel': ('ui/panel.js', 'Panel'),
    'screenShield': ('ui/screenShield.js', 'ScreenShield'),
    'screenshotUI': ('ui/screenshot.js', 'ScreenshotUI'),
    'wm': ('ui/windowManager.js', 'WindowManager'),
}


@dataclass(frozen=True, order=True)
class Finding:
    path: str
    line: int
    level: str
    message: str
    stock: str
    check: int

    def display(self):
        return f'{self.level} {self.path}:{self.line}: {self.message} ({self.stock})'


class AnalysisError(Exception):
    pass


@contextmanager
def analyzing(path, line=1):
    try:
        yield
    except AnalysisError:
        raise
    except Exception as error:
        message = ' '.join(str(error).splitlines())
        raise AnalysisError(f'{path}:{line}: analysis failed ({type(error).__name__}): {message}') from error


def blank(text):
    return re.sub(r'[^\n]', ' ', text)


class Frame:
    """An open bracket. Braces know what they hold, so a word or a slash inside can be read in context."""
    __slots__ = ('kind', 'pos', 'close', 'info', 'statement', 'key', 'ternary', 'klass', 'open')

    def __init__(self, kind, pos, close, info=None):
        self.kind = kind
        self.pos = pos
        self.close = close
        # A control head's keyword, a function's or class's form, or an arrow's position.
        self.info = info
        self.statement = kind in STATEMENTS
        # Object literals and class bodies start at a member name, where every word is a name.
        self.key = kind in ('object', 'class')
        self.ternary = 0
        self.klass = None
        self.open = None


def statement_start(frame, kind, prev, flag):
    if kind is None:
        return True
    if not frame.statement:
        return False
    if kind == 'punct':
        return prev in (';', '{') or flag
    return kind == 'keyword' and prev in BLOCK_WORDS


def ends_expression(kind, prev):
    return kind in ('name', 'value') or kind == 'punct' and prev in ENDS


def quasi(text, spans, first, pos):
    """Record a template chunk from first. Return its end and whether an interpolation opened."""
    while match := TEMPLATE_END.search(text, pos):
        pos = match.end()
        if match[0] == '`':
            spans.append((first, pos, False))
            return pos, False
        if match[0] == '${':
            # Keep the braces so an interpolation stays balanced when splitting arguments.
            spans.append((first, pos - 1, False))
            return pos, True
    if first < len(text):
        spans.append((first, len(text), False))
    return len(text), False


def scan(text, *, path='<source>', patch_info=None):
    """Tokenize a module once.

    A slash starts a regex literal only where the previous token cannot end an
    expression. A reserved word is a keyword only outside property and member
    names. Each brace is a block, a function, method or arrow body, a class
    body, an object literal or a template interpolation. A line break ends a
    statement where the grammar inserts a semicolon, and that one decision
    feeds regex, brace and declaration context alike.

    Returns the comment and literal spans, the kind of each brace, the return
    expressions of each function body, the body of each arrow function, the
    right side of each `=`, declaration positions and parameter spans.
    """
    spans, braces, returns, arrows, values, declarations = [], {}, defaultdict(list), {}, {}, set()
    variables, parameters = {}, {}

    def unmatched(opening, closer=None):
        if opening.pos < 0:
            at, token = closer
            reason = f'unmatched closing delimiter {token!r}'
        else:
            at = opening.pos
            reason = f'unmatched opening delimiter {text[at]!r}, expected {opening.close!r}'
            if closer:
                reason += f' before {closer[1]!r}'
        line = text.count('\n', 0, at) + 1
        raise AnalysisError(f'{path}:{line}: {reason}')

    def settle(target, end, keep=None):
        # Close a frame's open expressions. A comma keeps a return open, and a colon
        # also keeps whatever began before its ternary.
        records = target.open
        while records:
            what, start, base, owner = records[-1]
            if keep and (what == 'return' or keep == ':' and base < target.ternary):
                break
            records.pop()
            if what == 'return':
                returns[owner].append((start, end))
            elif what == 'arrow':
                arrows[owner] = (start, end, False)
            else:
                values[owner] = (start, end)

    frame = Frame('top', -1, None)
    stack = [frame]
    size = len(text)
    pos = 0
    if text.startswith('#!'):
        pos = text.find('\n')
        pos = size if pos < 0 else pos
        spans.append((0, pos, True))
    # kind, prev: the previous significant token. before: the text of the one before it.
    # flag: the previous `)` closed a control head, `}` ended a statement, or `:` a label.
    # role, info: what the last closed bracket was. function: the form of a `function`
    # whose parameters have not opened. pending: an `=>` whose body has not started.
    # lead: `export`, `export default` or a leading `async` makes the next function a declaration.
    kind = prev = before = role = info = function = pending = None
    flag = lead = newline = jump_label = False
    closed_at = None
    last = pos
    match = TOKEN.match
    while token := match(text, pos):
        group = token.lastgroup
        start, end = token.span(group)
        if not newline and start > pos:
            newline = text.find('\n', pos, start) >= 0
        value = token[group]
        if group == 'open_comment':
            line = text.count('\n', 0, start) + 1
            raise AnalysisError(f'{path}:{line}: unterminated block comment')
        if group == 'comment':
            spans.append((start, end, True))
            newline = newline or '\n' in value
            pos = end
            continue
        if pending is not None and value != '{':
            if frame.open is None:
                frame.open = []
            frame.open.append(('arrow', start, frame.ternary, pending))
            pending = None
        boundary = False
        if newline:
            # Automatic semicolon insertion: the previous token ends an expression this one
            # cannot continue, or a restricted keyword stands alone on its line.
            inserted = ends_expression(kind, prev) and (
                group in ('name', 'number', 'string') and value not in ('in', 'instanceof') or
                value in ('++', '--', '!', '~', '{') or
                # Nothing but a separator can follow an arrow function's block body.
                prev == '}' and role == 'arrow' and value not in (',', ';', ':', ')', ']', '}'))
            if frame.statement:
                boundary = inserted or jump_label or kind == 'keyword' and prev in RESTRICTED
                if boundary:
                    if patch_info is not None:
                        patch_info[0].append(last)
                    if frame.open:
                        settle(frame, last)
            elif inserted and frame.kind == 'class' and not frame.key:
                settle(frame, last)
                frame.key = True
            newline = False
        mark = False
        if group == 'name':
            dotted = kind == 'punct' and prev in ('.', '?.')
            if value in RESERVED and not dotted and not frame.key:
                if value in ('function', 'class'):
                    form = 'expression'
                    if lead or boundary or statement_start(frame, kind, prev, flag):
                        form = 'declaration'
                    if value == 'class':
                        frame.klass = (form, start, end)
                    else:
                        function = form
                        if form == 'declaration':
                            declarations.add(start)
                elif value == 'return':
                    if frame.open is None:
                        frame.open = []
                    owner = next(outer.pos for outer in reversed(stack) if outer.kind in FUNCTIONS)
                    frame.open.append(('return', end, frame.ternary, owner))
                elif value in ('const', 'let', 'var'):
                    variables[start] = (value, end, frame.pos)
                lead = value == 'export' or value == 'default' and lead
                next_kind = 'keyword'
            elif value == 'of' and frame.info == 'for' and ends_expression(kind, prev):
                lead = False
                next_kind = 'keyword'
            else:
                lead = value == 'async' and not dotted and (lead or boundary or statement_start(frame, kind, prev, flag))
                next_kind = 'name'
        elif group == 'punct':
            lead = False
            next_kind = 'punct'
            if value == '(':
                if kind == 'keyword' and (prev in CONTROL or prev == 'await' and before == 'for'):
                    frame = Frame('control', start, ')', 'for' if prev == 'await' else prev)
                    if patch_info is not None:
                        patch_info[1][start] = frame.info
                elif function:
                    frame = Frame('params', start, ')', function)
                else:
                    frame = Frame('group', start, ')')
                function = None
                stack.append(frame)
            elif value == '[':
                frame = Frame('bracket', start, ']')
                stack.append(frame)
            elif value == '{':
                function = None
                if frame.klass:
                    form, first, stop = frame.klass
                    frame.klass, opened = None, Frame('class', start, '}', form)
                    variables[first] = ('class' if form == 'declaration' else 'class expression', stop, start)
                elif kind == 'punct' and prev == ')':
                    if role == 'params':
                        opened = Frame('function', start, '}', info)
                    elif role != 'control' and frame.kind in ('object', 'class'):
                        opened = Frame('method', start, '}')
                    else:
                        opened = Frame('block', start, '}')
                elif pending is not None:
                    pending, opened = None, Frame('arrow', start, '}', pending)
                elif frame.kind == 'class' and frame.key and prev == 'static':
                    opened = Frame('static', start, '}')
                elif boundary or statement_start(frame, kind, prev, flag):
                    opened = Frame('block', start, '}')
                else:
                    opened = Frame('object', start, '}')
                frame = opened
                braces[start] = frame.kind
                if prev == ')' and (frame.kind in ('function', 'method') or role == 'control' and info == 'catch'):
                    parameters[start] = (closed_at + 1, last - 1)
                stack.append(frame)
            elif value in (')', ']', '}'):
                if frame.close != value:
                    unmatched(frame, (start, value))
                if frame.open:
                    settle(frame, last)
                closed = stack.pop()
                frame = stack[-1]
                role, info = closed.kind, closed.info
                closed_at = closed.pos
                if value == ')':
                    mark = role == 'control'
                elif role == 'template':
                    end, opened = quasi(text, spans, end, end)
                    if opened:
                        frame = Frame('template', end - 1, '}')
                        braces[end - 1] = 'template'
                        stack.append(frame)
                        value = '{'
                    else:
                        next_kind = 'value'
                elif value == '}':
                    mark = role in ('block', 'method', 'arrow', 'static') or info == 'declaration'
                    if role == 'arrow':
                        arrows[info] = (closed.pos, end, True)
            elif value == ';':
                function = None
                if frame.open:
                    settle(frame, last)
                frame.ternary = 0
                if frame.kind == 'class':
                    frame.key = True
                if frame.kind == 'control' and frame.info == 'for':
                    frame.info = 'for clauses'
            elif value == ',':
                if frame.open:
                    settle(frame, last, ',')
                frame.ternary = 0
                if frame.kind == 'object':
                    frame.key = True
            elif value == '?':
                frame.ternary += 1
            elif value == ':':
                if frame.open:
                    settle(frame, last, ':')
                if frame.ternary:
                    frame.ternary -= 1
                elif frame.key:
                    frame.key = False
                else:
                    mark = frame.statement
            elif value == '=':
                frame.key = False
                if frame.open is None:
                    frame.open = []
                frame.open.append(('value', end, frame.ternary, start))
            elif value == '...':
                frame.key = False
            elif value == '=>':
                pending = start
                parameters[start] = (closed_at + 1, last - 1) if prev == ')' else (last - len(prev), last)
            elif value == '/':
                allowed = boundary or kind is None or kind == 'keyword' or kind == 'punct' and (
                    flag if prev in (')', '}') else prev not in ENDS)
                literal = REGEX.match(text, start) if allowed else None
                if literal:
                    end = literal.end()
                    spans.append((start, end, False))
                    next_kind = 'value'
                elif text.startswith('=', end):
                    end += 1
                    value = '/='
            elif value == '`':
                end, opened = quasi(text, spans, start, end)
                if opened:
                    frame = Frame('template', end - 1, '}')
                    braces[end - 1] = 'template'
                    stack.append(frame)
                    value = '{'
                else:
                    next_kind = 'value'
        else:
            lead = False
            next_kind = 'value' if group != 'other' else 'punct'
            if group == 'string':
                spans.append((start, end, False))
        if patch_info is not None:
            if value in ASSIGNMENTS or next_kind == 'keyword' and value in ('in', 'of') and frame.info == 'for':
                patch_info[2].append((start, last, False, value))
            elif value in ('++', '--') or value == 'delete' and next_kind == 'keyword':
                prefix = value == 'delete' or boundary or flag or not ends_expression(kind, prev)
                patch_info[2].append((start, end if prefix else last, prefix, value))
        jump_label = not boundary and kind == 'keyword' and prev in LABELED_JUMPS and next_kind == 'name'
        before, kind, prev, flag = prev, next_kind, value, mark
        pos = last = end
    if frame.close:
        unmatched(frame)
    settle(frame, last)
    return spans, braces, returns, arrows, values, declarations, variables, parameters


def mask(text, spans):
    clean, code = [], []
    offset = 0
    for start, end, comment in spans:
        plain, hidden = text[offset:start], blank(text[start:end])
        clean.extend((plain, hidden if comment else text[start:end]))
        code.extend((plain, hidden))
        offset = end
    clean.append(text[offset:])
    code.append(text[offset:])
    return ''.join(clean), ''.join(code)


def bindings(text):
    if not text:
        return []
    text = text.strip()
    result = []
    if not text.startswith(('{', '*')):
        default, _, text = text.partition(',')
        result.append(('default', default.strip()))
    text = text.strip()
    if text.startswith('*'):
        result.append(('*', text.split()[-1]))
    elif text.startswith('{'):
        for part in text[1:-1].split(','):
            names = re.split(r'\s+as\s+|\s*:\s*', part.strip())
            if names[0]:
                result.append((names[0], names[-1]))
    return result


@dataclass
class Import:
    uri: str
    names: list
    pos: int
    dynamic: bool = False


@dataclass
class Member:
    name: str
    kind: str
    static: bool
    start: int
    end: int


@dataclass
class Class:
    name: str
    parent: str
    start: int
    end: int
    members: list


class Source:
    @classmethod
    def read(cls, file, relative, *, patch=False):
        with analyzing(relative if patch else file):
            return cls(relative, file.read_text(), patch=patch)

    def __init__(self, path, text, *, patch=False):
        self.path = path
        self.text = text
        self.boundaries, self.controls, self.mutations = [], {}, []
        (self.spans, self.braces, self.returns, self.arrows, self.values, self.declarations,
         self.variables, self.parameters) = scan(text, path=path, patch_info=(
             self.boundaries, self.controls, self.mutations) if patch else None)
        self.clean, self.code = mask(text, self.spans)
        self.newlines = [m.start() for m in re.finditer('\n', text)]
        self._pairs = None
        self._classes = None
        self.imports = []
        for match in IMPORT.finditer(self.clean):
            if self.code.startswith('import', match.start()):
                self.imports.append(Import(match['uri'][1:-1], bindings(match['bindings']), match.start()))
        for match in DYNAMIC.finditer(self.clean):
            if not self.code.startswith('import', match.start()):
                continue
            before = self.code[max(0, match.start() - 300):match.start()]
            after = self.code[match.end():]
            assigned = re.search(rf'\b(?:const|let|var)\s+(\{{[^}}]*\}}|{ID})\s*=\s*(?:\(\s*)?(?:await\s+)?$', before)
            member = re.match(rf'\s*\)?\s*\.\s*({ID})', after)
            then = re.match(rf'\s*\.then\(\s*(?:async\s+)?\(?\s*({ID})\s*\)?\s*=>', after)
            names = []
            if then:
                names = [('*', then[1])]
            elif member and member[1] not in ('catch', 'then', 'finally'):
                names = [(member[1], None)]
            elif assigned:
                name = assigned[1]
                names = bindings(name) if name.startswith('{') else [('*', name)]
            self.imports.append(Import(match['uri'][1:-1], names, match.start(), True))
        self.imported = {local: (imp.uri, name) for imp in self.imports if not imp.dynamic
                         for name, local in imp.names}
        self.exports = [match for match in EXPORT.finditer(self.clean)
                        if self.code.startswith('export', match.start())]
        for match in self.exports:
            uri = match['uri'] or match['star']
            if uri:
                names = [(name, None) for name, _ in bindings('{' + match['list'] + '}')] if match['uri'] else []
                self.imports.append(Import(uri[1:-1], names, match.start()))

    def line(self, pos):
        return bisect_right(self.newlines, pos) + 1

    @property
    def pairs(self):
        if self._pairs is None:
            self._pairs = {}
            stack = []
            for match in BRACKETS.finditer(self.code):
                token = match[0]
                if token in '({[':
                    stack.append((token, match.start()))
                elif stack and stack[-1][0] == {'}': '{', ')': '(', ']': '['}[token]:
                    _, start = stack.pop()
                    self._pairs[start] = match.start()
                    self._pairs[match.start()] = start
        return self._pairs

    def scope(self, pos, kinds):
        """Return the innermost brace of one of these kinds around pos, or -1."""
        return max((start for start, kind in self.braces.items()
                    if kind in kinds and start < pos < self.pairs.get(start, -1)), default=-1)

    def receiver_scope(self, pos, kinds=THIS_SCOPES):
        body = self.scope(pos, kinds)
        return max(((first, start) for start, (first, last) in self.parameters.items()
                    if body < first <= pos < last and self.braces.get(start) in kinds),
                   default=(body, body))[1]

    def statement_end(self, start):
        """End of one statement, including an unbraced control body."""
        token = TOKEN.match(self.clean, start)
        if not token:
            return len(self.code)
        first = token.start(token.lastgroup)
        if token[0].strip() == '{':
            return self.pairs[first] + 1
        head = re.compile(r'(if|for(?:\s+await)?|while|with|switch)\s*\(|(?:do|try)\b|' + ID + r'\s*:').match(
            self.code, first)
        if head:
            keyword = head[0].strip()
            end = self.statement_end(self.pairs[head.end() - 1] + 1 if head[1] else head.end())
            tail = {'if': r'\s*else\b', 'do': r'\s*while\s*\(',
                    'try': r'\s*(?:catch\b(?:\s*\()?|finally\b)'}.get(head[1] or keyword)
            while tail and (part := re.compile(tail).match(self.code, end)):
                if keyword == 'do':
                    end = self.pairs[part.end() - 1] + 1
                    return end + bool(self.code[end:end + 1] == ';')
                end = self.statement_end(self.pairs[part.end() - 1] + 1 if part[0].endswith('(') else part.end())
                if head[1] == 'if':
                    break
            return end
        declaration = re.compile(rf'(?:{ASYNC})?function\b|class\b').match(self.code, first)
        pos = first
        while pos < len(self.code):
            boundary = bisect_right(self.boundaries, pos)
            end = self.boundaries[boundary] if boundary < len(self.boundaries) else len(self.code)
            match = re.compile(r'[;{}(\[]').search(self.code, pos, end)
            if not match:
                return end
            if match[0] in ';}':
                return match.end() if match[0] == ';' else match.start()
            pos = self.pairs[match.start()] + 1
            if declaration and self.braces.get(match.start()) in ('function', 'class'):
                return pos
            if pos in self.boundaries:
                return pos
        return pos

    def body(self, params):
        end = self.pairs.get(params)
        if end is not None:
            match = re.compile(r'\s*\{').match(self.code, end + 1)
            if match and (close := self.pairs.get(match.end() - 1)) is not None:
                return close + 1
        return None

    def function_span(self, key):
        """Return the span covering the parameters and body of a function."""
        first, _ = self.parameters[key]
        arrow = self.arrows.get(key)
        return first, arrow[1] if arrow else self.pairs[key] + 1

    def final_return(self, body, result):
        start, end = result
        close = self.pairs[body]
        if self.clean[end:close].strip() not in ('', ';'):
            return False
        keyword = start - len('return')
        pos = body + 1
        while pos <= keyword and (token := TOKEN.match(self.clean, pos, close)):
            first = token.start(token.lastgroup)
            if first >= keyword:
                return first == keyword
            pos = self.statement_end(first)
            if pos <= first:
                return False
        return False

    def unwrap(self, start, end):
        start, end = self.trim(start, end)
        while self.code[start:start + 1] == '(' and self.pairs.get(start) == end - 1:
            start, end = self.trim(start + 1, end - 1)
        return start, end

    @property
    def classes(self):
        if self._classes is None:
            self._classes = {}
            for match in CLASS.finditer(self.code):
                start = match.start('body')
                end = self.pairs.get(start)
                binding = match['binding']
                prefix = self.code[:match.start()].rstrip()
                if not binding and prefix.endswith(','):
                    metadata_end = len(prefix[:-1].rstrip()) - 1
                    if self.code[metadata_end] == '}' and metadata_end in self.pairs:
                        declaration = re.search(rf'({ID})\s*=\s*GObject\.registerClass\(\s*$',
                                                self.code[max(0, self.pairs[metadata_end] - 200):self.pairs[metadata_end]])
                        if declaration:
                            binding = declaration[1]
                name = match['name'] or binding
                if name and end is not None:
                    members = self.members(start + 1, end)
                    cls = Class(name, match['parent'], start, end, members)
                    self._classes[name] = cls
                    if binding:
                        self._classes[binding] = cls
        return self._classes

    def members(self, start, end):
        members = []
        # Skip balanced expressions, including bodies and field initializers,
        # before looking for the next declaration at class depth.
        pos = start
        while pos < end:
            match = METHOD.search(self.code, pos, end)
            field = FIELD.search(self.code, pos, end)
            opening = BRACKETS.search(self.code, pos, end)
            if field and (not match or field.start() < match.start()) and (
                    not opening or field.start('name') < opening.start()):
                members.append(Member(field['name'], 'field', bool(field['static']), field.start(), field.end()))
                pos = field.end() + 1
            elif match and opening and opening.start() == match.start('params'):
                stop = self.body(opening.start())
                if stop:
                    kind = match['kind'] if match['kind'] in ('get', 'set') else 'method'
                    members.append(Member(match['name'], kind, bool(match['static']), match.start(), stop))
                    pos = stop
                else:
                    pos = self.pairs.get(opening.start(), opening.start()) + 1
            elif opening:
                pos = self.pairs.get(opening.start(), opening.start()) + 1
            else:
                break
        return members

    def normalized(self, start, end):
        # Preserve whitespace in literals while ignoring formatting elsewhere.
        offset = start
        parts = []
        for index in range(bisect_right(self.spans, (start,)), len(self.spans)):
            literal_start, literal_end, comment = self.spans[index]
            if literal_end > end:
                break
            parts.append(re.sub(r'\s+', '', self.text[offset:literal_start]))
            if not comment:
                parts.append(self.text[literal_start:literal_end])
            offset = literal_end
        parts.append(re.sub(r'\s+', '', self.text[offset:end]))
        return ''.join(parts)

    def split(self, opening):
        """Split a balanced argument or array list into source spans."""
        end = self.pairs.get(opening, opening)
        return self.split_list(opening + 1, end)

    def split_list(self, start, end):
        spans = []
        pos = first = start
        while match := re.compile(r'[,({\[]').search(self.code, pos, end):
            pos = match.end()
            if match[0] == ',':
                spans.append((first, match.start()))
                first = pos
            else:
                pos = self.pairs.get(match.start(), match.start()) + 1
        if first < end:
            spans.append((first, end))
        return spans

    def words(self, spans):
        return [self.clean[a:b].strip() for a, b in spans]

    def trim(self, start, end):
        text = self.clean[start:end]
        return end - len(text.lstrip()), start + len(text.rstrip())


def module_path(path, uri):
    if uri.startswith(RESOURCE):
        return uri[len(RESOURCE):]
    if uri.startswith('.'):
        return posixpath.normpath(posixpath.join(posixpath.dirname(path), uri))
    return None


class Stock:
    def __init__(self, path):
        self.sources = {file.relative_to(path).as_posix(): Source.read(file, file.relative_to(path).as_posix())
                        for file in sorted(path.rglob('*.js'))}
        self.path = path
        self.exports = {}
        self.stars = defaultdict(list)
        for name, source in self.sources.items():
            self.exports[name] = names = {}
            for match in source.exports:
                if match['decl']:
                    names[match['decl']] = (name, match['decl'])
                elif match['default']:
                    names['default'] = (name, 'default')
                elif match['list'] is not None:
                    other = module_path(name, match['uri'][1:-1]) if match['uri'] else name
                    for local, exported in bindings('{' + match['list'] + '}'):
                        names[exported] = (other, local)
                elif match['namespace']:
                    names[match['namespace']] = (module_path(name, match['star'][1:-1]), '*')
                elif match['star']:
                    self.stars[name].append(module_path(name, match['star'][1:-1]))
        # Propagate re-exports without depending on module traversal order.
        changed = True
        while changed:
            changed = False
            for name, targets in self.stars.items():
                for target in targets:
                    for symbol in self.exports.get(target, {}):
                        if symbol != 'default' and symbol not in self.exports[name]:
                            self.exports[name][symbol] = (target, symbol)
                            changed = True

    def resolve_class(self, path, name, seen=()):
        if (path, name) in seen or path not in self.sources:
            return None
        source = self.sources[path]
        with analyzing(self.path / path):
            if name in source.classes:
                return path, source.classes[name]
        exported = self.exports[path].get(name)
        if exported:
            return self.resolve_class(*exported, (*seen, (path, name)))
        return None

    def chain(self, path, name):
        seen = set()
        while path and (path, name) not in seen:
            if path.startswith('gi://'):
                yield path, name, None
                return
            seen.add((path, name))
            found = self.resolve_class(path, name)
            if not found:
                return
            path, cls = found
            yield path, cls.name, cls
            if not cls.parent:
                return
            base, _, attr = cls.parent.partition('.')
            uri, imported = self.sources[path].imported.get(base, (None, base))
            if uri is not None:
                path = uri if uri.startswith('gi://') else module_path(path, uri)
            name = attr if imported == '*' or (attr and path.startswith('gi://')) else imported

    def member(self, path, cls, name, static=None):
        for module, class_name, owner in self.chain(path, cls):
            if owner is None:
                if static is not True and name in ENVIRONMENT_METHODS.get((module, class_name), ()):
                    return self.environment_member(module, class_name, name)
                return module, None, []
            members = [m for m in owner.members if m.name == name and (static is None or m.static == static)]
            if members:
                return module, owner, members
            source = self.sources[module]
            # These members are populated by stock code outside declarations.
            if name in ('connect', 'connectAfter', 'disconnect', 'disconnectAll', 'emit', 'signalHandlerIsConnected'):
                if re.search(rf'\baddSignalMethods\({re.escape(owner.name)}\.prototype\)', source.code):
                    return module, owner, [Member(name, 'method', False, 0, 0)]
            if (module, owner.name) == ('ui/sessionMode.js', 'SessionMode') and name in ('colorScheme', 'stylesheetName'):
                field = re.search(rf'(?m)^\s*{name}\s*:\s*[^,]+,', source.clean)
                if field and 'this[prop] = params[prop]' in source.code[owner.start:owner.end]:
                    return module, owner, [Member(name, 'field', False, field.start(), field.end())]
        return path, None, []

    def environment_member(self, module, cls, name):
        # Shell installs these JS methods on GI prototypes at startup.
        file = 'ui/environment.js'
        target = re.escape(f"{module.removeprefix('gi://')}.{cls}.prototype.{name}")
        source = self.sources.get(file)
        if source and (match := re.search(rf'\b{target}\s*=(?!=|>)', source.code)):
            _, end = source.values[match.end() - 1]
            members = [Member(name, 'method', False, match.start(), end)]
            return file, Class(cls, None, match.start(), end, members), members
        return file, None, []

    def getters(self):
        getters = defaultdict(set)
        for path, source in self.sources.items():
            with analyzing(self.path / path):
                for cls in source.classes.values():
                    setters = {(m.name, m.static) for m in cls.members if m.kind == 'set'}
                    for m in cls.members:
                        if m.kind == 'get' and m.name.startswith('_') and (m.name, m.static) not in setters:
                            getters[m.name].add((path, cls.name))
        return getters


ANNOTATION = re.compile(rf'^\s*// stock: (\S+) ({ID})\s*$')
LOOP = re.compile(rf'\bfor\s*\(\s*const\s+(?P<names>{ID}|\[[^\]]+\])\s+of\s*(?P<array>\[)')
ASSIGN = re.compile(r'\s*=(?!=|>)')
REGULAR_FUNCTION = re.compile(rf'\bfunction\s*\*?\s*(?:{ID}\s*)?(\()')
ASSIGNED_FUNCTION = re.compile(rf'(?:{ASYNC})?{REGULAR_FUNCTION.pattern}')
DECLARATOR = re.compile(rf'\s*({ID}|[{{\[])')
DESCRIPTOR_PROPERTY = re.compile(rf'\s*({ID}|{STRING})\s*:')
OPERATOR = re.compile('/=|' + PUNCT)
MEMBER_VALUE = re.compile(rf'({ID})\s*\.\s*({ID})')
OBJECT_PATCH = re.compile(r'(?P<kind>\bObject\.(?:definePropert(?:y|ies)|assign))\s*(?P<args>\()')


@dataclass(frozen=True)
class Patch:
    pos: int
    target: str
    name: str
    module: str | None
    cls: str | None
    static: bool
    alternatives: tuple = ()


def annotation(source, pos, claimed, *, method_call=False):
    line = source.line(pos)
    if line == 1:
        return None
    previous = source.newlines[line - 3] + 1 if line > 2 else 0
    start = source.newlines[line - 2] + 1
    hint = ANNOTATION.fullmatch(source.text[previous:start - 1])
    if not hint or line in claimed:
        return None
    comment = source.text.index('//', previous, start)
    span = bisect_right(source.spans, (comment,))
    if span == len(source.spans) or source.spans[span] != (comment, start - 1, True):
        return None
    if source.code[start:pos].strip():
        # The overrideMethod match starts at the dot, after its call receiver.
        if not method_call or any(start <= a < pos < b for a, b in source.pairs.items()) or any(
                op not in ('.', '?.') for op, _ in operators(source, start, pos)):
            return None
    claimed.add(line)
    return hint


def expand(expr, values):
    if expr in values:
        return values[expr]
    if expr.endswith('.prototype') and expr[:-10] in values:
        return values[expr[:-10]] + '.prototype'
    if expr.startswith('`'):
        return re.sub(rf'\$\{{({ID})\}}', lambda m: values.get(m[1], m[0]).strip("'\x22"), expr)
    return expr


def loops(source, before):
    # Only literal for-of arrays are expanded. Limit the bindings to the loop
    # body, so unrelated uses of "name" or "method" do not resolve by accident.
    contexts = [{}]
    for match in LOOP.finditer(source.code, 0, before):
        opening = match.start('array')
        end = source.pairs.get(opening)
        if end is None:
            continue
        body = re.compile(r'\s*\)\s*').match(source.code, end + 1)
        if not body or not body.end() <= before < source.statement_end(body.end()):
            continue
        names = [n.strip() for n in match['names'].strip('[]').split(',')]
        rows = []
        for start, stop in source.split(opening):
            content = source.clean[start:stop].strip()
            if len(names) == 1:
                values = [content]
            elif content.startswith('['):
                start += len(source.clean[start:stop]) - len(source.clean[start:stop].lstrip())
                values = source.words(source.split(start))
            else:
                continue
            rows.append(dict(zip(names, values)))
        if rows:
            contexts = [old | row for old in contexts for row in rows]
    return contexts


def target_class(source, target, hint):
    if hint:
        return hint[1], hint[2], False
    prototype = target.removesuffix('.prototype')
    wrapped = re.fullmatch(r'Object\.getPrototypeOf\((.*)\)', prototype)
    if wrapped:
        prototype = wrapped[1].strip()
    base, _, attr = prototype.partition('.')
    uri, symbol = source.imported.get(base, ('', base))
    module = module_path(source.path, uri) if uri.startswith(RESOURCE) else None
    if module == 'ui/main.js' and symbol == '*' and attr in MAIN_FIELDS:
        return (*MAIN_FIELDS[attr], False)
    if uri.startswith('gi://'):
        return uri, attr or symbol, False
    if module and (not attr or symbol == '*' and re.fullmatch(ID, attr)):
        return module, attr or symbol, target == prototype
    if ((not attr and base in source.classes) or uri.startswith('.') or
            (source.path == 'lib/unlockAnimation.js' and target.startswith('this._extension'))):
        return '', None, False
    return None, None, False


def operators(source, start, end):
    pos = start
    while match := OPERATOR.search(source.code, pos, end):
        pos = match.end()
        if match[0] in ('(', '[', '{'):
            pos = source.pairs.get(match.start(), end) + 1
        else:
            yield match[0], match.start()


def pattern_targets(source, start, end):
    """Read the leaves of a binding or assignment pattern."""
    start, end = source.trim(start, end)
    if source.code.startswith('...', start):
        start, end = source.trim(start + 3, end)
    if start >= end:
        return
    default = next((at for op, at in operators(source, start, end) if op == '='), end)
    start, end = source.trim(start, default)
    opening = source.code[start]
    if opening in '[{' and source.pairs.get(start) == end - 1:
        for first, last in source.split(start):
            for operator, at in operators(source, first, last):
                if opening == '{' and operator == ':':
                    first = at + 1
                elif operator == '=':
                    last = at
                    break
            yield from pattern_targets(source, first, last)
    else:
        yield start, end


SELECTOR = re.compile(rf'\s*(?:\??\.\s*(?:{ID}|\[)|\[)')
PROPERTY_METHOD = re.compile(rf'(?:(?:async\s+)?\*?\s*)?({ID}|{STRING})\s*(\()')
PROTOTYPE_VALUE = re.compile(rf'{DOTTED}\.prototype|Object\.getPrototypeOf\([\s\S]+\)')
CALL_SUFFIX = re.compile(r'\s*(?:\?\.\s*)?[(`]')
BEFORE_GROUP = re.compile(rf'({ID}|[\])"\x27`]|\?\.)$')


def plain_member_read(source, pos):
    member = MEMBER_VALUE.match(source.code, pos)
    if not member:
        return False
    start, end = pos, member.end()
    while True:
        before = source.clean[:start].rstrip()
        opening = len(before) - 1
        close = source.pairs.get(opening, -1)
        if not before.endswith('(') or close < end or source.code[end:close].strip():
            break
        # A group preserves the member receiver, while an argument list consumes the value.
        prefix = before[:-1].rstrip()
        prior = BEFORE_GROUP.search(prefix)
        if prior and (prior[1] not in RESERVED or prior[1] in CONTROL or prefix[:prior.start()].rstrip().endswith('.')):
            break
        start, end = opening, close + 1
    return not (CALL_SUFFIX.match(source.clean, end) or re.search(r'\bnew$', before))


def mutation_targets(source):
    """Find the base bindings written by the lexer-recorded operators."""
    code = source.code
    tokens = {m.end(): (m.start(m.lastgroup), m[m.lastgroup]) for m in TOKEN.finditer(code)}
    ends = (0, *tokens)

    def left(end):
        start, token = tokens.get(end, (end, ''))
        if token in (')', ']', '}'):
            start = source.pairs.get(start, start)
        index = bisect_right(ends, start) - 1
        before = ends[index]
        _, prev = tokens.get(before, (before, ''))
        if prev == '.':
            return left(ends[index - 1])
        if token == ']' and (prev in (']', ')') or prev not in RESERVED and re.fullmatch(ID, prev)):
            return left(before)
        return start

    def base(start, end):
        if code[start:start + 1] == '(' and start < end:
            close = source.pairs[start]
            name, pos, member = base(*source.trim(start + 1, close))
            return name, pos, member or close + 1 < end
        match = re.compile(ID).match(code, start, end)
        return (match[0], start, match.end() < end) if match else ('', start, False)

    for operator, edge, prefix, kind in source.mutations:
        if prefix:
            match = re.compile(rf'\s*({ID}|\()').match(code, edge)
            if not match:
                continue
            start, end = match.start(1), match.end()
            if match[1] == '(':
                end = source.pairs[start] + 1
            if part := SELECTOR.match(code, end):
                end = part.end()
        else:
            start, end = left(edge), edge
        for first, last in pattern_targets(source, start, end):
            name, pos, member = base(first, last)
            if name and (kind != 'delete' or member):
                yield name, pos, member, operator, kind
    for match in OBJECT_PATCH.finditer(code):
        args = source.split(match.start('args'))
        if args:
            name, pos, _ = base(*source.trim(*args[0]))
            if name:
                yield name, pos, True, match.start(), match['kind']


@dataclass(frozen=True)
class Binding:
    start: int
    end: int
    pos: int
    value: tuple | None
    kind: str


class PatchAnalysis:
    def __init__(self, source):
        self.source = source
        self.functions = {}
        self.errors = set()
        self.uncovered = []

    def error(self, pos, reason):
        self.errors.add(Finding(self.source.path, self.source.line(pos), 'ERROR',
                                f'unanalyzable patch expression: {reason}', self.module or '-', 3))

    @cached_property
    def bindings(self):
        source = self.source
        entries = defaultdict(list)
        initializers = set()

        def add(name, scope, pos, value, kind, stop=None):
            end = source.pairs.get(scope, len(source.code)) if stop is None else stop
            entries[name].append(Binding(scope, end, pos, value, kind))

        for pos, (kind, start, frame) in source.variables.items():
            with analyzing(source.path, source.line(pos)):
                scope = source.scope(pos, FUNCTIONS | {'static'} if kind == 'var' else STATEMENTS)
                stop = None
                if kind.startswith('class'):
                    name = re.compile(rf'\s*(?!extends\b)({ID})').match(source.code, start, frame)
                    if name:
                        if kind == 'class expression':
                            scope, stop = pos, source.pairs.get(frame)
                        add(name[1], scope, name.start(1), None, kind, stop)
                    continue
                if kind != 'var' and source.controls.get(frame) == 'for':
                    scope, stop = frame, source.statement_end(source.pairs[frame] + 1)
                limit = stop if stop is not None else source.pairs.get(scope, len(source.code))
                while match := DECLARATOR.match(source.code, start, limit):
                    first = match.start(1)
                    simple = re.fullmatch(ID, match[1])
                    end = match.end() if simple else source.pairs[first] + 1
                    assign = ASSIGN.match(source.code, end)
                    value = source.values.get(assign.end() - 1) if assign else None
                    if assign:
                        initializers.add(assign.end() - 1)
                    for a, b in pattern_targets(source, first, end):
                        name = re.compile(ID).match(source.code, a, b)[0]
                        add(name, scope, a, value if simple else None, kind if simple else 'destructured', stop)
                    comma = re.compile(r'\s*,').match(source.code, value[1] if value else end, limit)
                    if not comma:
                        break
                    start = comma.end()
        for arrow_or_body, (first, last) in source.parameters.items():
            stop = source.function_span(arrow_or_body)[1]
            for start, end in source.split_list(first, last):
                for a, b in pattern_targets(source, start, end):
                    name = re.compile(ID).match(source.code, a, b)[0]
                    kind = 'catch' if source.braces.get(arrow_or_body) == 'block' else 'parameter'
                    add(name, first - 1, a, None, kind, stop)
        for match in FUNCTION.finditer(source.code):
            stop = source.body(match.start('params'))
            if stop is None or source.braces.get(source.pairs[stop - 1]) != 'function':
                continue
            pos = match.start()
            if source.code.index('function', pos) in source.declarations:
                add(match['name'], source.scope(pos, STATEMENTS), pos, (pos, stop), 'function')
            else:
                add(match['name'], match.start('params'), pos, None, 'function expression', stop)
        for name in source.imported:
            add(name, -1, -1, None, 'import')

        self._writes = defaultdict(list)
        for name, pos, member, operator, kind in mutation_targets(source):
            if operator not in initializers:
                self._writes[name].append((pos, member, operator, kind))
        return entries

    def binding(self, name, pos):
        return max((entry for entry in self.bindings.get(name, ()) if entry.start < pos < entry.end),
                   key=lambda entry: (entry.start, entry.pos), default=None)

    def written(self, name, entry, *, members=False):
        return any((members or not member) and self.binding(name, pos) == entry
                   for pos, member, _, _ in self._writes[name])

    def binding_value(self, name, pos, seen, *, holder=False, original=False):
        entry = self.binding(name, pos)
        if not entry or not (entry.value or original and entry == self.original):
            kind = entry.kind if entry else 'unknown'
            if kind in ('let', 'var', 'const'):
                kind = 'uninitialized'
            reason = f'parameter {name!r}' if kind == 'parameter' else f'{kind} binding {name!r}'
        elif entry in seen:
            reason = f'cyclic binding {name!r}'
        elif any(other != entry and other.start == entry.start for other in self.bindings[name]) or self.written(
                name, entry, members=holder):
            reason = f'reassigned {"object holder" if holder else "binding"} {name!r}'
        else:
            return entry
        self.error(pos, reason)
        return None

    def stock_value(self, target, name, pos, expected):
        entry = self.binding(target, pos) if re.fullmatch(ID, target) else None
        resolved, unstable = self.alias(target, pos)
        return (resolved, name) == expected and not unstable and not (
            entry and self.written(target, entry))

    def saved_member(self, start, end, expected):
        source = self.source
        start, end = source.unwrap(start, end)
        expr = source.clean[start:end]
        # Some overrides save null when the receiver has no own method.
        optional = re.fullmatch(rf'({ID}|Object\.hasOwn\s*\([^()]*\))\s*\?\s*({DOTTED}\s*\.\s*{ID})\s*:\s*null', expr)
        if optional:
            guard, guard_pos = optional[1], start
            if re.fullmatch(ID, guard):
                entry = self.binding(guard, guard_pos)
                if not entry or not entry.value or self.written(guard, entry):
                    return False
                guard_pos, stop = source.unwrap(*entry.value)
                guard = source.clean[guard_pos:stop]
            check = re.fullmatch(rf'Object\.hasOwn\s*\(\s*({DOTTED})\s*,\s*({STRING})\s*\)', guard)
            if not check or self.binding('Object', guard_pos) or not self.stock_value(
                    check[1], check[2][1:-1], guard_pos, expected):
                return False
            start += optional.start(2)
            expr = optional[2]
        member = re.fullmatch(rf'({DOTTED})\s*\.\s*({ID})', expr)
        return member and self.stock_value(*member.groups(), start, expected)

    def stored_restore(self, expr, pos, expected):
        if STORED_RESTORES.get((self.source.path, *expected)) != expr:
            return False
        if not re.fullmatch(ID, expr):
            return True
        # The two bare storage references are destructured during teardown.
        entry = self.binding(expr, pos)
        if not entry or entry.kind != 'destructured':
            return False
        header = self.source.pairs.get(entry.start, -1) if self.source.controls.get(entry.start) == 'for' else -1
        return not any(not member and self.binding(expr, at) == entry and not (
            kind == 'of' and entry.start < op < header)
            for at, member, op, kind in self._writes[expr])

    def alias(self, target, pos):
        entry = self.binding(target, pos) if re.fullmatch(ID, target) else None
        if entry and entry.value:
            source = self.source
            first, last = source.unwrap(*entry.value)
            value = source.clean[first:last]
            if PROTOTYPE_VALUE.fullmatch(value) and ('(' not in value or
                    source.pairs.get(first + value.index('(')) == last - 1):
                stable = entry.kind == 'const' and not self.written(target, entry)
                base = value.partition('.')[0]
                if stable and base in source.imported:
                    origin = self.binding(base, first)
                    stable = origin.kind == 'import' and not self.written(base, origin)
                elif stable and value.startswith('Object.getPrototypeOf('):
                    stable = self.binding('Object', first) is None
                return (value, False) if stable else (target, True)
        return target, False

    def stock_instance(self, target, pos):
        """Recognize Main singletons and local constants initialized to stock instances."""
        if re.fullmatch(ID, target):
            entry = self.binding(target, pos)
            if not entry or entry.kind != 'const' or not entry.value or self.written(target, entry):
                return None
            start, end = self.source.unwrap(*entry.value)
            target = self.source.clean[start:end]
            pos = start
            ctor = re.match(rf'new\s+({DOTTED})\s*\(', target)
            if ctor and self.source.pairs.get(start + ctor.end() - 1) == end - 1:
                base = self.binding(ctor[1].partition('.')[0], pos)
                module, cls, _ = target_class(self.source, ctor[1], None)
                if base and base.kind == 'import' and module and not module.startswith('gi://'):
                    return module, cls
        base, _, field = target.partition('.')
        entry = self.binding(base, pos)
        if field in MAIN_FIELDS and entry and entry.kind == 'import' and (
                self.source.imported[base] == (RESOURCE + 'ui/main.js', '*')):
            return MAIN_FIELDS[field]
        return None

    def function_value(self, start, end, seen=()):
        source = self.source
        start, end = source.unwrap(start, end)
        if (function := ASSIGNED_FUNCTION.match(source.code, start, end)) and source.body(function.start(1)) == end:
            return True
        for op, at in operators(source, start, end):
            if op in ASSIGNMENTS or op in (',', '?', '=>'):
                return op == '=>' and at in source.arrows and source.arrows[at][1] == end
        name = source.clean[start:end]
        if re.fullmatch(ID, name):
            entry = self.binding(name, start)
            if entry and entry.value and entry not in seen and not self.written(name, entry):
                return self.function_value(*entry.value, (*seen, entry))
        return False

    def properties(self, start, end):
        source = self.source
        for first, last in source.split_list(start + 1, end - 1):
            first, last = source.trim(first, last)
            if first >= last:
                continue
            text = source.clean[first:last]
            if prop := DESCRIPTOR_PROPERTY.match(text):
                yield prop[1].strip("'\x22"), first + prop.end(), last, None
            elif re.fullmatch(ID, text):
                yield text, first, last, None
            elif (method := PROPERTY_METHOD.match(text)) and source.body(first + method.start(2)) == last:
                yield method[1].strip("'\x22"), first, last, source.pairs[last - 1]
            else:
                yield None, first, last, None

    def object_property(self, value, member):
        source = self.source
        first, last = source.unwrap(*value)
        if source.code[first:first + 1] == '{' and source.pairs.get(first) == last - 1:
            props = list(self.properties(first, last))
            matches = [(a, b, body) for key, a, b, body in props if key == member]
            if len(matches) == 1 and all(key not in (None, '__proto__') for key, *_ in props):
                return matches[0]
        return None

    def object_member(self, name, member, pos, mode, seen):
        entry = self.binding_value(name, pos, seen, holder=True)
        if not entry:
            return
        source = self.source
        uses = re.compile(rf'(?<![\w$#]){re.escape(name)}(?![\w$])')
        for at in uses.finditer(source.code, entry.start + 1, entry.end):
            ref = at.start()
            if ref == entry.pos or self.binding(name, ref) != entry:
                continue
            before = source.clean[:ref].rstrip()
            if before.endswith('.') and not before.endswith('...'):
                continue
            if not plain_member_read(source, ref):
                return self.error(pos, f'object holder {name!r} used outside a member access')
        if prop := self.object_property(entry.value, member):
            first, last, body = prop
            return self.receivers(first, last, mode, (*seen, entry), body)
        self.error(pos, f'unsupported object member {name}.{member}')

    def descriptor(self, start, end, seen):
        for key, first, last, body in self.properties(start, end):
            if key in ('value', 'get', 'set'):
                self.receivers(first, last, 'value', seen, body)
            elif key in ('configurable', 'enumerable', 'writable'):
                continue
            elif self.source.code.startswith('...', first):
                self.receivers(first + 3, last, 'descriptor', seen)
            else:
                self.error(first, 'unsupported property descriptor entry')

    def function(self, key, start, mode, seen, *, method=False):
        source = self.source
        arrow = source.arrows.get(key)
        body, end, block = arrow if arrow else (key, source.pairs[key] + 1, True)
        if mode == 'descriptor':
            self.error(body, 'expected a property descriptor')
        elif mode == 'factory':
            first, last = source.parameters[key]
            modified = re.compile(r'async\b|function\s*\*').match(source.code, start)
            if method or modified and (not arrow or start < first):
                return self.error(start, 'factory must be a plain function or arrow')
            returns = source.returns.get(body, ()) if block else ((body, end),)
            if not returns:
                self.error(body, 'factory has no return value')
            elif block and not source.final_return(body, returns[-1]):
                self.error(body, 'factory must end with a top-level return')
            args = source.split_list(first, last)
            self.original = self.binding('original', source.trim(*args[0])[0]) if (
                args and source.words(args[:1]) == ['original']) else None
            for first, last in returns:
                self.receivers(first, last, 'value', seen)
        else:
            self.functions.setdefault(key, self.module)

    def receivers(self, start, end, mode, seen=(), method=None):
        source = self.source
        start, end = source.unwrap(start, end)
        code = source.code
        if method is not None:
            return self.function(method, start, mode, seen, method=True)
        expected = self.target, self.name
        if mode == 'value' and self.saved_member(start, end, expected):
            return
        ops = list(operators(source, start, end))
        first = next(((op, at) for op, at in ops if op in ASSIGNMENTS or op in (',', '?', '=>')), None)
        if first and first[0] == '=>':
            at = first[1]
            if at in source.arrows and source.arrows[at][1] == end:
                return self.function(at, start, mode, seen)
        if first and first[0] == '?' and not any(op == ',' for op, _ in ops):
            depth = 0
            for op, at in ops[ops.index(first) + 1:]:
                depth += (op == '?') - (op == ':')
                if depth < 0:
                    if any(start <= param < first[1] for param, _ in source.parameters.values()):
                        self.error(start, 'inline function in a conditional test')
                    self.receivers(first[1] + 1, at, mode, seen)
                    return self.receivers(at + 1, end, mode, seen)
        if first is None:
            splits = [at for op, at in ops if op in ('||', '??')]
            if splits:
                for at in splits + [end]:
                    self.receivers(start, at, mode, seen)
                    start = at + 2
                return
        if (function := ASSIGNED_FUNCTION.match(code, start, end)) and source.body(function.start(1)) == end:
            body = source.pairs[end - 1]
            return self.function(body, start, mode, seen)
        expr = source.clean[start:end]
        if re.fullmatch(ID, expr) and expr not in ('null', 'true', 'false'):
            if mode == 'value' and self.stored_restore(expr, start, expected):
                return
            entry = self.binding_value(expr, start, seen, original=mode == 'value')
            if entry and entry != self.original:
                self.receivers(*entry.value, mode, (*seen, entry))
            return
        if self.saved_or_stored(expr, start, mode, seen):
            return
        if mode == 'descriptor' and code[start:start + 1] == '{' and source.pairs.get(start) == end - 1:
            return self.descriptor(start, end, seen)
        if mode == 'descriptor' and (call := re.fullmatch(
                rf'Object\.getOwnPropertyDescriptor\s*\(\s*({DOTTED})\s*,\s*({STRING})\s*\)', expr)
        ) and not self.binding('Object', start) and self.stock_value(call[1], call[2][1:-1], start, expected):
            return
        if (member := MEMBER_VALUE.fullmatch(expr)) and member[1] != 'this':
            return self.object_member(*member.groups(), start, mode, seen)
        self.error(start, f'unsupported {mode} expression')

    def saved_or_stored(self, expr, pos, mode, seen):
        source = self.source
        path = source.path
        if mode == 'value' and self.stored_restore(expr, pos, (self.target, self.name)):
            return True
        if (mode, path, self.target, expr) == ('descriptor', 'lib/reducedMotionHold.js', 'St.Settings.prototype', 'saved[i]'):
            return True
        if expr in seen:
            self.error(pos, f'cyclic stored value {expr}')
            return True
        if expr.startswith('this.') and expr[5:] in PATCH_FIELDS.get(path, ()):
            self.binding('this', pos)
            owner = source.scope(pos, {'class'})
            field = re.compile(rf'this\s*(?:\.\s*{re.escape(expr[5:])}(?![\w$])|\[)')
            writes = [op for at, _, op, _ in self._writes['this']
                      if field.match(source.code, at) and source.scope(at, {'class'}) == owner]
            values = [source.values[op] for op in writes if op in source.values and not
                      re.fullmatch(rf'(?:this\.{ID}\s*=\s*)*null', source.words([source.values[op]])[0])]
            if all(op in source.values for op in writes) and len(values) == 1:
                self.receivers(*values[0], mode, (*seen, expr))
                return True
        if mode == 'value' and (path, self.target, self.name, expr) in (
                ('features/dynamicColor.js', 'St.ThemeContext.prototype', 'set_theme', 'patch.wrapper'),
                ('lib/notificationOverflow.js', 'NotificationMessage.prototype', '_addAction', 'hook.dispatch')):
            name, member = expr.split('.')
            entry = self.binding(name, pos)
            if not entry:
                return False
            writes = [(at, op, kind) for at, _, op, kind in self._writes[name] if self.binding(name, at) == entry
                      and not re.compile(r'patch\.feature\s*=').match(source.code, at)]
            if len(writes) == 1:
                at, op, kind = writes[0]
                if kind == '=' and name == 'hook' and entry.value and re.compile(
                        rf'{re.escape(expr)}\s*=').match(source.code, at):
                    self.receivers(*source.values[op], mode, (*seen, expr))
                    return True
                if kind == '=' and name == 'patch' and re.compile(r'patch\s*=').match(source.code, at):
                    if prop := self.object_property(source.values[op], member):
                        a, b, body = prop
                        self.receivers(a, b, mode, (*seen, expr), body)
                        return True
        return False

    def installed_function(self, pos, *, in_class=False):
        source = self.source
        scopes = THIS_SCOPES - {'class'} if in_class else THIS_SCOPES
        owner = source.receiver_scope(pos, scopes)
        candidates = [owner] if owner in self.functions else []
        if in_class:
            candidates.extend(key for key in self.functions if key in source.arrows
                              and source.receiver_scope(key, scopes) == owner)
        return max((key for key in candidates if (span := source.function_span(key))[0] <= pos < span[1]),
                   default=None)

    def class_writes(self):
        source = self.source
        for start, kind in source.braces.items():
            if kind != 'class':
                continue
            owner = self.installed_function(start, in_class=True)
            if owner is None:
                continue
            self.module = self.functions[owner]
            for match in CLASS_WRITE.finditer(source.clean, start, source.pairs[start]):
                pos = match.start()
                if source.receiver_scope(pos) == start and re.match(
                        r'(?:\+\+|--)?\s*this\b', source.code[pos:match.end()]):
                    self.error(pos, 'private this write in a class key, field initializer or static block')

    def install(self, start, end, kind, target, name, module):
        self.target, self.name, self.module = target, name, module
        self.original = None
        mode = 'value'
        if kind == 'Object.defineProperty':
            mode = 'descriptor'
        elif (kind == '.overrideMethod' or kind == 'this._patch' and self.source.path not in DIRECT_PATCH_HELPERS or
              kind == 'this._override' and self.source.path == 'features/workspaceCorners.js'):
            mode = 'factory'
        if kind == 'property map':
            return self.error(start, 'unsupported property map entry or source')
        self.receivers(start, end, mode, method=kind if isinstance(kind, int) else None)


def unique_match(pattern, code, start=0, end=None):
    matches = list(re.compile(pattern).finditer(code, start, len(code) if end is None else end))
    return matches[0] if len(matches) == 1 else None


def motion_trace_wrapper(source, analysis):
    trace = source.classes.get('MotionTrace')
    hook = next((m for m in trace.members if m.name == 'hook' and m.kind == 'method'), None) if trace else None
    if not hook:
        return
    params = METHOD.match(source.code, hook.start).start('params')
    body = source.pairs[hook.end - 1]
    arguments = source.words(source.split(params))
    installs = []
    if len(arguments) >= 2 and all(re.fullmatch(ID, arg) for arg in arguments[:2]):
        receiver, name = map(re.escape, arguments[:2])
        pattern = re.compile(rf'(?<![\w$.]){receiver}\s*\[\s*{name}\s*\]\s*=(?!=|>)')
        installs = [source.values[m.end() - 1] for m in pattern.finditer(source.code, body + 1, hook.end)
                    if source.scope(m.start(), FUNCTIONS) == body]
    with analyzing(source.path, source.line(hook.start)):
        value = installs[0] if len(installs) == 1 else (hook.start, hook.start)
        analysis.install(*value, None, '', '?method', None)


def patches(source):
    calls = dict(HELPERS.get(source.path, {}))
    calls.setdefault('this._patch', None)
    call_pattern = '|'.join(re.escape(name) for name in calls)
    patch_call = re.compile(rf'(?P<kind>(?<![\w$.])(?:{call_pattern})|\.overrideMethod|\bObject\.(?:definePropert(?:y|ies)|assign))\s*(?P<args>\()')
    analysis = PatchAnalysis(source)
    alias = analysis.alias
    sites = []
    claimed = set()
    for match in patch_call.finditer(source.code):
        args = source.split(match.start('args'))
        kind, pos = match['kind'], match.start()
        hint = annotation(source, pos, claimed, method_call=kind == '.overrideMethod')
        if kind in ('Object.defineProperties', 'Object.assign'):
            if not args:
                continue
            first, last = source.unwrap(*args[0])
            target = source.clean[first:last]
            resolved, unstable = alias(target, pos)
            if not (hint or unstable or PROTOTYPE_VALUE.fullmatch(resolved)):
                continue
            descriptor = kind == 'Object.defineProperties'
            for first, last in args[1:] or [(match.end(), match.end())]:
                start, end = source.trim(first, last)
                literal = source.code[start:start + 1] == '{' and source.pairs.get(start) == end - 1
                entries = list(analysis.properties(start, end)) if literal else [(None, start, end, None)]
                if not entries:
                    sites.append((pos, target, '', hint, (start, end), 'empty map'))
                for key, a, b, body in entries:
                    form = 'Object.defineProperty' if descriptor else body
                    valid = key is not None and (not descriptor or body is None)
                    sites.append((pos, target, repr(key) if valid else source.clean[a:b], hint,
                                  (a, b), form if valid else 'property map'))
            continue
        implicit = calls.get(kind)
        if implicit and len(args) == 1:
            if kind == 'this._wrapStateEase':
                call = unique_match(r'\bthis\._patch\(this\._adjustment, name,', source.code)
                forwarded = source.split(call.start() + len('this._patch')) if call else ()
                value = forwarded[2] if len(forwarded) == 3 else (pos, pos)
                form = 'this._patch'
            else:
                assign = unique_match(r'\bmenu\[method\]\s*=(?!=|>)', source.code)
                value = source.values[assign.end() - 1] if assign else (pos, pos)
                form = None
            sites.append((pos, implicit, source.words(args)[0], hint, value, form))
            continue
        if len(args) < (2 if implicit else 3):
            continue
        a, b = source.unwrap(*args[0])
        first, second = source.clean[a:b], source.words(args[1:2])[0]
        target, name = (implicit, first) if implicit else (first, second)
        if kind == 'trace.hook' and not (hint or target in ('qs', 'page.menu')):
            continue
        resolved, unstable = alias(target, pos)
        if not unstable and kind == '.overrideMethod' and FORWARDERS.get(source.path) == (target, name):
            continue
        if (source.path, kind, target, name) == ('features/desksOverview.js', 'this._patch', 'this._adjustment', 'name'):
            continue
        if kind == 'Object.defineProperty' and not (hint or unstable or PROTOTYPE_VALUE.fullmatch(resolved)):
            descriptor = source.words(args[2:3])[0]
            properties = INSTANCE_DESCRIPTORS.get(source.path, ())
            if name.strip("'\"") not in properties or not descriptor.startswith('{'):
                continue
        if (source.path, kind, resolved, name) == (
                'lib/reducedMotionHold.js', 'Object.defineProperty', 'St.Settings.prototype', 'name'):
            for stock_name in ('reducedMotion', 'reduced_motion', 'reduced-motion'):
                sites.append((pos, target, repr(stock_name), hint, args[2], kind))
            continue
        if source.path == 'lib/shaderEffect.js' and resolved == 'klass.prototype':
            # registerShader configures our own classes before registration.
            continue
        replacement = args[1 if implicit else 2]
        if kind == 'hook' and source.path == 'features/qsDetails.js':
            entry = analysis.binding(kind, pos)
            # The trace hook creates its own replacement. Its call arguments configure tracing.
            assign = unique_match(r'\bobject\[method\]\s*=(?!=|>)', source.code, *entry.value) if (
                entry and entry.value and not analysis._writes[kind]) else None
            replacement = source.values[assign.end() - 1] if assign else (pos, pos)
        sites.append((pos, target, name, hint, replacement, kind))

    assign = re.compile(rf'(?<![\w$.])({DOTTED})\s*(?:\.\s*({ID})\s*=(?!=|>)|\[)')
    for match in assign.finditer(source.code):
        pos, target, name = match.start(), match[1], match[2]
        end = match.end()
        if name is None:
            close = source.pairs.get(end - 1)
            operator = ASSIGN.match(source.code, close + 1) if close is not None else None
            if not operator:
                continue
            key = source.clean[end:close].strip()
            end = operator.end()
        receiver, unstable = alias(target, pos)
        prototype = unstable or PROTOTYPE_VALUE.fullmatch(receiver)
        hint = annotation(source, pos, claimed)
        replacement = source.values.get(end - 1, (pos, pos))
        member = name or (key[1:-1] if re.fullmatch(STRING, key) else None)
        if member is not None:
            selector = f'{target}.{member}'
            annotated = selector in ANNOTATED_INSTANCE_PATCHES.get(source.path, ())
            if not (prototype or hint or annotated or re.fullmatch(INSTANCE_PATCHES.get(source.path, ''), selector)):
                origin = analysis.stock_instance(target, pos)
                if origin and analysis.function_value(*replacement):
                    finding = Finding(
                        source.path, source.line(pos), 'ERROR',
                        f'instance override {selector} is outside the inventory, add a // stock: annotation',
                        origin[0], 2)
                    analysis.uncovered.append((finding, *origin, member))
                continue
            name = repr(member)
        else:
            if not (prototype or hint or (target, key) == INDEXED_PATCHES.get(source.path)):
                continue
            name = key
        if (source.path, receiver) != ('lib/shaderEffect.js', 'klass.prototype'):
            sites.append((pos, target, name, hint, replacement, None))

    found = []
    for pos, target, name, hint, replacement, kind in sites:
        resolved, unstable = alias(target, pos)
        for context in loops(source, pos):
            receiver = expand(resolved, context)
            value = expand(name, context)
            literal = len(value) >= 2 and value[0] in ("'", '"', '`') and '${' not in value
            member = value[1:-1] if literal else '?' + value if kind != 'empty map' else ''
            start, end = source.unwrap(*replacement)
            expr = source.clean[start:end]
            expected = receiver, member
            known_restore = analysis.stored_restore(expr, start, expected)
            if not hint:
                entry = analysis.binding(expr, start) if re.fullmatch(ID, expr) else None
                local_restore = (entry and entry.value and not analysis.written(expr, entry)
                                 and analysis.saved_member(*entry.value, expected))
                if known_restore or local_restore or (source.path, receiver, member, expr) == (
                        'features/settingsApp.js', 'manager', 'openExtensionPrefs', 'this._original'):
                    hint = next((other_hint for _, t, n, other_hint, _, _ in sites
                                 if (t, n) == (target, name) and other_hint), None)
            module, cls, static = (None, None, False) if unstable else target_class(source, receiver, hint)
            if not hint and f'{receiver}.{member}' in ANNOTATED_INSTANCE_PATCHES.get(source.path, ()):
                module, cls = None, None
            if module == '':
                continue
            if member == '?name' and known_restore:
                for member in ('_sync', '_updateButtons', '_startTimer', '_loadSessions', '_onInhibitorLoaded'):
                    found.append(Patch(pos, receiver, member, module, cls, static))
                with analyzing(source.path, source.line(pos)):
                    analysis.install(*replacement, kind, receiver, '?name', module)
                continue
            alternatives = fallback_members(source, pos, target, receiver, member)
            found.append(Patch(pos, receiver, '/'.join(alternatives) if alternatives else member,
                               module, cls, static, alternatives))
            if kind not in ('empty map', 'trace.hook'):
                with analyzing(source.path, source.line(pos)):
                    analysis.install(*replacement, kind, receiver, member, module)
    if source.path == 'lib/motionTrace.js':
        # The stock targets are listed at the Quick Settings trace.hook calls.
        motion_trace_wrapper(source, analysis)
    analysis.class_writes()
    return list(dict.fromkeys(found)), analysis


def fallback_members(source, pos, target, resolved, value):
    """Resolve literal alternatives selected by a test of the preferred member."""
    if not value.startswith('?') or not re.fullmatch(ID, value[1:]):
        return ()
    receivers = '|'.join(map(re.escape, dict.fromkeys((target, resolved))))
    matches = re.finditer(
        rf"""\bconst\s+{re.escape(value[1:])}\s*=\s*(?:typeof\s+)?(?:{receivers})\.({ID})(?:\s*===\s*['"]function['"])?\s*\?\s*({STRING})\s*:\s*({STRING})\s*;""",
        source.clean[:pos])
    for match in reversed(list(matches)):
        scope = max((a for a, b in source.pairs.items() if a < match.start() < b and source.code[a] == '{'), default=None)
        if scope is None or pos < source.pairs[scope]:
            first, second = (literal[1:-1] for literal in match.group(2, 3))
            return (first, second) if first == match[1] else ()
    return ()


def relative_targets(sources):
    """Find modules reached only through a dynamic import in this checkout."""
    edges = {}
    for path, source in sources.items():
        with analyzing(path):
            edges[path] = [(target, imp.dynamic) for imp in source.imports
                           if (target := module_path(path, imp.uri)) in sources]
    imported = {target for outgoing in edges.values() for target, _ in outgoing}
    starts = {p for p in sources if '/' not in p or p not in imported}
    direct = set(starts)
    queue = deque(starts)
    while queue:
        for target, dynamic in edges[queue.popleft()]:
            if not dynamic and target not in direct:
                direct.add(target)
                queue.append(target)
    # A disconnected static cycle should still be checked as static.
    delayed = set()
    queue.extend(target for path in direct for target, dynamic in edges[path] if dynamic)
    while queue:
        target = queue.popleft()
        if target in delayed or target in direct:
            continue
        delayed.add(target)
        queue.extend(child for child, _ in edges[target])
    return delayed


def check_imports(source, stock, delayed):
    for imp in source.imports:
        if not imp.uri.startswith(RESOURCE):
            continue
        path = imp.uri[len(RESOURCE):]
        level = 'WARN' if imp.dynamic or delayed else 'ERROR'
        names = stock.exports.get(path)
        line = source.line(imp.pos)
        if names is None:
            yield Finding(source.path, line, level, 'missing stock module', path, 1)
            continue
        for name, local in imp.names:
            if name == '*':
                pattern = rf'(?<![\w$.]){re.escape(local)}\s*(?:\?\.|\.)\s*({ID})'
                used = {m[1] for m in re.finditer(pattern, source.code)}
            else:
                used = {name}
            for member in sorted(used - names.keys()):
                yield Finding(source.path, line, level, f'no export {member}', path, 1)


def uncovered_overrides(analysis, stock):
    for finding, module, cls, name in analysis.uncovered:
        if any(member.kind == 'method' for member in stock.member(module, cls, name, False)[2]):
            yield finding


def check_patches(source, sites, stock, skipped, delayed):
    level = 'WARN' if delayed else 'ERROR'
    for patch in sites:
        line = source.line(patch.pos)
        module = patch.module
        cls = patch.cls
        if not module:
            name = patch.name or 'property map'
            yield Finding(source.path, line, 'ERROR', f'unresolved patch target {patch.target} for {name}', 'stock target unknown', 2)
        elif not patch.name:
            continue
        elif patch.name.startswith('?'):
            yield Finding(source.path, line, 'ERROR', f'unresolved patch member {patch.name[1:]} on {cls}', module, 2)
        else:
            if patch.alternatives and any(stock.member(module, cls, other, patch.static)[2] for other in patch.alternatives):
                continue
            found, _, members = stock.member(module, cls, patch.name, patch.static)
            if members:
                continue
            if found.startswith('gi://') and not patch.name.startswith('_'):
                skipped.add((source.path, line, f'{cls}.{patch.name}', found))
            elif found.startswith('gi://'):
                yield Finding(source.path, line, level, f'{cls}.{patch.name} is absent from the stock JS chain before GI', module, 2)
            elif found in stock.sources or module in stock.sources:
                yield Finding(source.path, line, level, f'{cls}.{patch.name} is missing', found, 2)
            else:
                yield Finding(source.path, line, level, f'no stock module for patch {cls}.{patch.name}', found, 2)


def allow_entries(path):
    entries = {}
    if path.is_file():
        for line, text in enumerate(path.read_text().splitlines(), 1):
            words = text.strip().split(maxsplit=3)
            if words and not words[0].startswith('#'):
                if len(words) != 4:
                    raise ValueError(f'{path}:{line}: expected <name> <our file> <our class> <reason>')
                entries[tuple(words[:3])] = line
    return entries


def getter_guard(source, write, name):
    # Match the login compatibility idiom: read the prototype descriptor for
    # exactly this field and receiver, and write only in the unbraced else arm.
    before = source.clean[:write]
    match = re.search(
        rf"""const\s+({ID})\s*=\s*Object\.getOwnPropertyDescriptor\(Object\.getPrototypeOf\(({DOTTED})\),\s*['"]{re.escape(name)}['"]\);\s*
        if\s*\(\1\?\.get\s*&&\s*!\1\.set\)\s*[^;{{}}]+;\s*else\s*\2$""",
        before, re.X)
    return match is not None


def check_writes(source, analysis, getters, allowed, matched):
    fields = getters.keys() | {name for name, file, _ in allowed if file == source.path}
    if not fields:
        return
    own_classes = sorted(source.classes.values(), key=lambda cls: cls.start, reverse=True)
    for match in WRITE.finditer(source.code):
        name = match[1]
        if name not in fields:
            continue
        pos = match.start()
        end = len(source.code[:pos].rstrip())
        receiver_is_this = re.search(r'(?<![\w$.])this$', source.code[max(0, end - 5):end])
        # `this` is the stock object only in an installed function's own body and the arrows inside it.
        if receiver_is_this and analysis.installed_function(pos) is None:
            continue
        owner = next((cls.name for cls in own_classes if cls.start < pos < cls.end), '-')
        entry = (name, source.path, owner)
        if getter_guard(source, pos, name):
            continue
        if entry in allowed:
            matched.add(entry)
            continue
        for path, cls in sorted(getters.get(name, ())):
            yield Finding(source.path, source.line(pos), 'ERROR', f'write to getter-only {cls}.{name}', path, 3)


def member_text(stock, file, members):
    source = stock.sources.get(file)
    return tuple(source.normalized(m.start, m.end) for m in members) if members else ()


def callers(source, names):
    mentions = re.compile(rf'(?<![\w$])(?:{"|".join(map(re.escape, sorted(names)))})(?![\w$])')
    functions = {}
    for cls in {c.name: c for c in source.classes.values()}.values():
        for m in cls.members:
            body = source.clean[m.start:m.end]
            # Ignore the declaration's own name.
            words = mentions.findall(body)
            if m.name in names:
                words.remove(m.name)
            if words:
                functions[(cls.name, m.name, m.kind, m.static)] = (source.normalized(m.start, m.end), set(words))
    for match in FUNCTION.finditer(source.code):
        end = source.body(match.start('params'))
        if end and (words := mentions.findall(source.clean[match.end():end])):
            functions[('', match['name'], 'function', False)] = (source.normalized(match.start(), end), set(words))
    return functions


def active_member(stock, patch):
    if not patch.alternatives:
        return patch.name, *stock.member(patch.module, patch.cls, patch.name, patch.static)
    for name in patch.alternatives:
        file, owner, members = stock.member(patch.module, patch.cls, name, patch.static)
        if members:
            return name, file, owner, members
    return None, patch.module, None, []


def diff(sources, sites, old, new):
    findings = {}
    changed_targets = set()

    def add(section, file, patch, name, message):
        key = (section, file, patch.pos, name, message)
        findings.setdefault(key, Finding(file, sources[file].line(patch.pos), 'WARN', f'{section}: {message}', name, 4))

    checked_classes = set()
    for file, patch in ((file, patch) for file, patches_in_file in sites.items() for patch in patches_in_file):
        with analyzing(file, sources[file].line(patch.pos)):
            module, cls, name = patch.module, patch.cls, patch.name
            if not module or not name or name.startswith('?'):
                continue
            old_name, was, old_owner, before = active_member(old, patch)
            new_name, now, new_owner, after = active_member(new, patch)
            if before and (not after or old_name != new_name):
                if not new.member(module, cls, old_name, patch.static)[2]:
                    add('member removed', file, patch, was, f'{cls}.{old_name}')
                    changed_targets.add((module, cls, old_name))
            if after and (not before or old_name != new_name):
                if not old.member(module, cls, new_name, patch.static)[2]:
                    add('member added', file, patch, now, f'{cls}.{new_name}')
                    changed_targets.add((module, cls, new_name))
            if before and after and old_name != new_name:
                add('member changed', file, patch, now, f'{cls}.{old_name} switches to {cls}.{new_name}')
                changed_targets.update((module, cls, member) for member in (old_name, new_name))
            elif before and after:
                target = f'{cls}.{old_name}'
                if (was, old_owner.name) != (now, new_owner.name):
                    add('member moved', file, patch, now, f'{target} moved from {old_owner.name} to {new_owner.name}')
                    changed_targets.add((module, cls, old_name))
                if member_text(old, was, before) != member_text(new, now, after):
                    add('member changed', file, patch, now, target)
                    changed_targets.add((module, cls, old_name))
            for stock_file in sorted({module, was, now}):
                if stock_file not in old.sources or stock_file not in new.sources:
                    continue
                names = {old_name, new_name} - {None}
                if not names:
                    continue
                previous = callers(old.sources[stock_file], names)
                current = callers(new.sources[stock_file], names)
                for caller in sorted(previous.keys() | current.keys()):
                    old_text, old_mentions = previous.get(caller, (None, set()))
                    new_text, new_mentions = current.get(caller, (None, set()))
                    if old_text != new_text:
                        label = '.'.join(part for part in caller[:2] if part)
                        mentioned = old_mentions | new_mentions
                        targets = ', '.join(f'{cls}.{member}' for member in sorted(mentioned))
                        add('caller changed', file, patch, stock_file, f'{label} mentions {targets}')
                        changed_targets.update((module, cls, member) for member in mentioned)
            if (module, cls) in checked_classes:
                continue
            checked_classes.add((module, cls))
            old_class = old.resolve_class(module, cls)
            new_class = new.resolve_class(module, cls)
            if old_class and new_class:
                old_file, old_cls = old_class
                new_file, new_cls = new_class
                init = ('constructor', '_init')
                if member_text(old, old_file, [m for m in old_cls.members if m.name in init]) != member_text(
                        new, new_file, [m for m in new_cls.members if m.name in init]):
                    add('class changed', file, patch, new_file, f'{cls} constructor or _init')
                # A property can become read-only without being a patch
                # target itself, as with LoginDialog._user in 51.2.
                for field in sorted({m.name for m in old_cls.members + new_cls.members
                                     if m.name.startswith('_') and m.kind in ('get', 'set')}):
                    previous = {m.kind for m in old_cls.members if m.name == field}
                    current = {m.kind for m in new_cls.members if m.name == field}
                    if previous != current:
                        state = 'getter-only' if current == {'get'} else 'accessor changed'
                        add('class changed', file, patch, new_file, f'{cls}.{field} is now {state}' if state == 'getter-only'
                            else f'{cls}.{field} {state}')
    return sorted(findings.values()), len(changed_targets)


def own_sources(root, files):
    if files:
        paths = (root / file for file in files)
    else:
        top = ('desktop-drop.js', 'extension.js', 'magic-pointer-chromium.js', 'magic-pointer-helper.js',
               'magic-pointer-local.js', 'magic-pointer-web.js', 'prefs.js', 'prefsGalaxy.js', 'prefsPages.js',
               'prefsShortcuts.js', 'tote-drag.js', 'uninstall-cli.js')
        paths = [root / file for file in top if (root / file).is_file()]
        paths.extend(path for folder in ('features', 'lib') for path in (root / folder).rglob('*.js'))
    sources = {}
    for path in sorted(set(paths)):
        relative = path.relative_to(root).as_posix()
        if not relative.startswith(('lib/material-color-utilities/', 'lib/qrcodegen/')):
            sources[relative] = Source.read(path, relative, patch=True)
    return sources


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--stock', action='append', metavar='TREE')
    mode.add_argument('--diff', nargs=2, metavar=('OLD', 'NEW'))
    parser.add_argument('--root', type=Path, default=ROOT, help='source checkout or fixture root')
    parser.add_argument('--cache', type=Path, default=Path(os.environ.get('ANDROMEDA_STOCK_CACHE',
                        Path.home() / '.cache/andromeda-stock')), help='stock tree cache')
    parser.add_argument('--allow', type=Path, default=HERE / 'allow.txt')
    parser.add_argument('--check', type=int, choices=(1, 2, 3), action='append',
                        help='run only the selected check, repeatable')
    parser.add_argument('--verbose', action='store_true', help='list unchecked GI members')
    parser.add_argument('files', nargs='*', help='check only these paths relative to --root')
    args = parser.parse_args()
    try:
        trees = args.diff or args.stock
        if not trees:
            metadata = args.root / 'metadata.json'
            with analyzing(metadata):
                majors = set(json.loads(metadata.read_text())['shell-version'])
            trees = sorted(path.name for path in args.cache.iterdir() if path.is_dir()
                           and TREE_NAME.fullmatch(path.name) and re.split(r'[.-]', path.name)[0] in majors
                           ) if args.cache.is_dir() else []
        for name in trees:
            if not TREE_NAME.fullmatch(name) or not (args.cache / name).is_dir():
                raise ValueError(f'cached stock tree {name} does not exist under {args.cache}')
        print(f'Stock trees: {", ".join(trees) if trees else "(none cached)"}')
        if not trees:
            return 0
        sources = own_sources(args.root.resolve(), args.files)
        sites, analyses = {}, {}
        for path, source in sources.items():
            with analyzing(path):
                sites[path], analyses[path] = patches(source)
        if args.diff:
            stocks = [Stock(args.cache / name) for name in trees]
            uncovered = sorted({finding for stock in stocks for analysis in analyses.values()
                                for finding in uncovered_overrides(analysis, stock)})
            for finding in uncovered:
                print(finding.display())
            findings, count = diff(sources, sites, *stocks)
            for finding in findings:
                print(finding.display())
            print(f'Changed patched stock functions: {count}')
            return int(bool(uncovered))
        return run_checks(args, trees, sources, sites, analyses)
    except AnalysisError as error:
        print(f'ERROR {error}')
        return 1
    except Exception as error:
        parser.exit(1, f'{parser.prog}: {error}\n')


def native_entries(root):
    path = root / 'tools/stock-check/native.txt'
    # Only a fixture has no list. Without it, its native members are just counted.
    if root != ROOT and not path.exists():
        return None
    return {tuple(line.split()): number for number, line in enumerate(path.read_text().splitlines(), 1)
            if line.strip() and not line.startswith('#')}


# These receivers have known stock classes and no public equivalent for the
# requested data. Keep the inventory explicit so our own private fields are ignored.
STOCK_FIELD_READS = {
    'lib/widgets/screenTime.js': (
        ('misc/timeLimitsManager.js', 'TimeLimitsManager', '_stateTransitions'),
        ('misc/breakManager.js', 'BreakManager', '_breakLastEnd'),
    ),
}


def check_field_reads(source, stock, delayed):
    for module, cls, field in STOCK_FIELD_READS.get(source.path, ()):
        pos = re.search(rf'\.{re.escape(field)}\b', source.clean)
        if not pos:
            continue
        found, _, members = stock.member(module, cls, field, False)
        if members:
            continue
        for path, _, owner in stock.chain(module, cls):
            if owner and re.search(rf'\bthis\.{re.escape(field)}\s*=(?!=)',
                                   stock.sources[path].clean[owner.start:owner.end]):
                break
        else:
            yield Finding(source.path, source.line(pos.start()), 'WARN' if delayed else 'ERROR',
                          f'{cls}.{field} is missing', found, 2)


def run_checks(args, trees, sources, sites, analyses):
    checks = sorted(set(args.check or (1, 2, 3)))
    native = native_entries(args.root.resolve()) if 2 in checks else None
    used = set()
    allowed = allow_entries(args.allow) if 3 in checks else {}
    matched = set()
    delayed = set()
    if 1 in checks or 2 in checks:
        graph = own_sources(args.root.resolve(), []) | sources if args.files else sources
        delayed = relative_targets(graph)
    failed = False
    for name in trees:
        print(f'Checking stock tree {name}')
        stock = Stock(args.cache / name)
        getters = stock.getters() if 3 in checks else {}
        findings, skipped = [], set()
        for path, source in sources.items():
            with analyzing(path):
                if 1 in checks:
                    findings.extend(check_imports(source, stock, path in delayed))
                if 2 in checks:
                    findings.extend(uncovered_overrides(analyses[path], stock))
                    findings.extend(check_patches(source, sites[path], stock, skipped, path in delayed))
                    findings.extend(check_field_reads(source, stock, path in delayed))
                if 3 in checks:
                    analysis = analyses[path]
                    findings.extend(analysis.errors)
                    findings.extend(check_writes(source, analysis, getters, allowed, matched))
        for file, line, member, module in skipped if native is not None else ():
            used.add((file, member, module))
            if (file, member, module) not in native:
                findings.append(Finding(file, line, 'ERROR', f'{member} is neither in the Shell nor in native.txt ({module}): '
                                        'renamed, removed or a new native member', file, 2))
        for finding in sorted(set(findings)):
            print(finding.display())
        for check in checks:
            entries = {f for f in findings if f.check == check}
            errors = sum(f.level == 'ERROR' for f in entries)
            warnings = len(entries) - errors
            print(f'Check {check}: {errors} errors, {warnings} warnings')
            failed |= bool(errors)
        if 2 in checks:
            print(f'Unchecked GI members: {len(skipped)}')
        if args.verbose:
            for file, line, member, module in sorted(skipped):
                print(f'SKIP {file}:{line}: {member} ({module})')
    for entry, line in (native or {}).items():
        if entry not in used and (not args.files or entry[0] in sources):
            print(Finding('native.txt', line, 'WARN', f'unused native entry {" ".join(entry)}', entry[0], 2).display())
    # A rule may be needed only on one of several versions or excluded by a
    # file selection. Check staleness against writes to the field in scope.
    for (name, file, cls), line in allowed.items():
        if (name, file, cls) not in matched and (not args.files or file in sources):
            print(Finding(args.allow.name, line, 'WARN', f'unused allow entry {name} {file} {cls}', file, 3).display())
    return int(failed)


if __name__ == '__main__':
    raise SystemExit(main())
