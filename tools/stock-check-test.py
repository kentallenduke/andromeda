#!/usr/bin/python3 -I
"""Offline fixtures for the stock checker and its user watcher."""
from collections import defaultdict
import fcntl
import importlib.util
from pathlib import Path
import os
import re
from select import select
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import textwrap
import unittest

TOOLS = Path(__file__).resolve().parent / 'stock-check'
RESOURCE = 'resource:///org/gnome/shell/'


class StockCheckTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.cache = self.root / 'cache'

    def write(self, path, text):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(textwrap.dedent(text))
        return file

    def stock(self, tree, file, text):
        return self.write(f'cache/{tree}/{file}', text)

    def command(self, *args, **kwargs):
        return subprocess.run(args, text=True, capture_output=True, check=False, **kwargs)

    def check(self, *args):
        return self.command(sys.executable, '-I', TOOLS / 'check.py', '--root', self.root,
                            '--cache', self.cache, *args)

    def test_imports(self):
        self.write('metadata.json', (TOOLS.parents[1] / 'metadata.json').read_text())
        self.stock('51.1', 'ui/test.js', "export const Test = 1; export {Test as Alias};")
        self.stock('51.2-fedora', 'ui/test.js', "export const Test = 1; export {Test as Alias};")
        self.stock('50.7', 'ui/test.js', "export const Test = 1;")
        self.write('extension.js', f"""\
            import {{Test, Alias as A, Missing}} from '{RESOURCE}ui/test.js';
            import * as Mod from '{RESOURCE}ui/test.js';
            import {{Nope}} from '{RESOURCE}ui/gone.js';
            const {{Other: Local}} = await import('{RESOURCE}ui/test.js');
            const mod = await import('{RESOURCE}ui/test.js');
            mod.Lost();
            (await import('{RESOURCE}ui/test.js')).Absent();
            Mod.Test();
            Mod.NotExported();
            await import('{RESOURCE}ui/later.js');
            await import('./lib/optional.js');
            // import {{Nope}} from '{RESOURCE}ui/comment.js';
            const fake = "{RESOURCE}ui/string.js";
            """)
        self.write('lib/optional.js', f"import {{Opt}} from '{RESOURCE}misc/opt.js';")
        result = self.check()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('Stock trees: 51.1, 51.2-fedora', result.stdout)
        for fragment in ('ERROR extension.js:1: no export Missing', 'ERROR extension.js:2: no export NotExported',
                         'ERROR extension.js:3: missing stock module', 'WARN extension.js:4: no export Other',
                         'WARN extension.js:5: no export Lost', 'WARN extension.js:7: no export Absent',
                         'WARN extension.js:10: missing stock module', 'WARN lib/optional.js:1: missing stock module'):
            self.assertIn(fragment, result.stdout)
        historical = self.check('--stock', '50.7')
        self.assertIn('Checking stock tree 50.7', historical.stdout)
        cached_fetch = self.command(TOOLS / 'fetch.sh', '50.7',
                                    env={**os.environ, 'ANDROMEDA_STOCK_CACHE': str(self.cache)})
        self.assertEqual(cached_fetch.returncode, 0, cached_fetch.stderr)

    def test_namespace_references_in_templates(self):
        self.stock('51.2', 'misc/config.js', 'export const PRESENT = 1;')
        self.write('extension.js', f"import * as Config from '{RESOURCE}misc/config.js';\n" + r'''
            const text = `Config.LITERAL \${Config.ESCAPED} ${Config.REMOVED}
                ${{key: `inner Config.INNER ${Config.NESTED}`}.key}
                ${['}', /}/, Config.PRESENT /* Config.COMMENT */]}`;
            Config.AFTER;
            ''')
        result = self.check('--stock', '51.2', '--check', '1')
        self.assertEqual(result.returncode, 1, result.stderr)
        errors = [line.split('no export ')[1].split()[0] for line in result.stdout.splitlines()
                  if line.startswith('ERROR ')]
        self.assertEqual(errors, ['AFTER', 'NESTED', 'REMOVED'], result.stdout)

    def test_template_interpolation_can_start_with_regex(self):
        self.stock('51.2', 'misc/config.js', 'export const PRESENT = 1;')
        self.write('extension.js', f"import * as Config from '{RESOURCE}misc/config.js';\n" + r'''
            const text = `${/}/.test(Config.MISSING)} ${/* comment */ /[}]/.test(Config.PRESENT)}`;
            const arrow = `${items.map(x => /}/.test(Config.ARROW))}`;
            const commented = `${items.map(x => /* comment */ /}/.test(Config.COMMENTED))}`;
            const quotient = `${16 / 2 / 2 + Config.QUOTIENT}`;
            ''')
        result = self.check('--stock', '51.2', '--check', '1')
        self.assertEqual(result.returncode, 1, result.stderr)
        errors = [line.split('no export ')[1].split()[0] for line in result.stdout.splitlines()
                  if line.startswith('ERROR ')]
        self.assertEqual(errors, ['ARROW', 'COMMENTED', 'MISSING', 'QUOTIENT'], result.stdout)

    def namespace_errors(self, body):
        self.stock('51.2', 'misc/config.js', 'export const PRESENT = 1;')
        self.write('extension.js', f"import * as Config from '{RESOURCE}misc/config.js';\n" + body)
        result = self.check('--stock', '51.2', '--check', '1')
        self.assertFalse(result.stderr)
        return [line.split('no export ')[1].split()[0] for line in result.stdout.splitlines()
                if line.startswith('ERROR ')]

    def test_keywords_as_property_names_before_division(self):
        self.assertEqual(self.namespace_errors(r'''
            const review = `${result.return /* raw score */ / Config.REVIEW / 2}`;
            const optional = `${result?.case / Config.OPTIONAL / 2}`;
            const line = `${result.throw // split
                / Config.LINE / 2}`;
            const key = `${{yield: 4}.yield / Config.KEY / 2}`;
            const method = `${{typeof() { return 4; }}.typeof() / Config.METHOD / 2}`;
            const dollar = `${$return / Config.DOLLAR / 2}`;
            const object = `${{n: 4} / Config.OBJECT / 2}`;
            const plain = result.return / Config.PLAIN / 2;
            const chained = result.yield.case / Config.CHAINED / result.throw / 2;
            class Score { static return = 4; case() { return this.typeof / Config.CLASS / 2; } }
            '''), ['CHAINED', 'CLASS', 'DOLLAR', 'KEY', 'LINE', 'METHOD', 'OBJECT', 'OPTIONAL', 'PLAIN', 'REVIEW'])

    def test_regex_follows_keywords_operators_and_control_heads(self):
        self.assertEqual(self.namespace_errors(r'''
            const typed = `${typeof /}/.exec(Config.TYPEOF)}`;
            const added = `${'}' + /}/.source + Config.PLUS}`;
            const member = `${'source' in /}/ ? Config.IN : 0}`;
            const control = `${items.map(x => { if (x) /}/.test(Config.IF); else /}/.test(Config.ELSE); })}`;
            const returned = `${items.map(x => { return /}/.test(Config.RETURN); })}`;
            const grouped = `${(/}/).test(Config.GROUP)} ${[0, /}/.test(Config.COMMA)]}`;
            const arrow = `${items.map(x => /}/.test(Config.ARROW))}`;
            const block = `${items.map(x => { { x++; } /}/.test(Config.BLOCK); })}`;
            if (ready) /Config.HIDDEN_IF/.test(text);
            const hidden = [typeof /Config.HIDDEN_TYPEOF/, void /Config.HIDDEN_VOID/, text instanceof /Config.HIDDEN_OF/];
            const ratio = (total) / Config.RATIO / 2 + list[0] / Config.INDEX / 2 + count++ / Config.POSTFIX / 2;
            '''), ['ARROW', 'BLOCK', 'COMMA', 'ELSE', 'GROUP', 'IF', 'IN', 'INDEX', 'PLUS', 'POSTFIX', 'RATIO',
                   'RETURN', 'TYPEOF'])

    def test_line_break_statement_ends_decide_braces_and_declarations(self):
        # Each case hides everything to the end of the file when its brace or function is misread.
        regex = "/[`]/.test('')"
        for name, body in (
                ('RETURN', f'function f() {{ return\n {{}} {regex}\n }}'),
                ('COMMENT', f'function f() {{ return // done\n {{}} {regex}\n }}'),
                ('BLOCK_COMMENT', f'function f() {{ return /* done\n */ {{}} {regex}\n }}'),
                ('BREAK', f'for (;;) {{ if (a) break\n {{}} {regex}\n }}'),
                ('CONTINUE', f'for (;;) {{ if (a) continue\n {{}} {regex}\n }}'),
                ('YIELD', f'function* f() {{ yield\n {{}} {regex}\n }}'),
                ('DEBUGGER', f'debugger\n {{}} {regex}'),
                ('FUNCTION', f'function f() {{ return\n function late() {{}} {regex}\n }}'),
                ('CLASS', f'function f() {{ return\n class Late {{}} {regex}\n }}'),
                ('ASYNC', f'function f() {{ return\n async function late() {{}} {regex}\n }}'),
                ('ARROW_INDEX', f'const f = () => {{}}\n [{regex}].length'),
                ('ARROW_FIELD', f'class C {{ f = () => {{}}\n return() {{ return 1 }} g = 1 / 2\n typeof() {{ {regex} }} }}'),
                ('EXPRESSION', f'x = a\n {{}} {regex}'),
                ('OBJECT', 'function f() { return {\n } / 2 / 1 }'),
                ('OPERAND', 'function f() { return typeof\n {} / 2 / 1 }'),
                ('GROUP', 'function f() { return (\n {}) / 2 / 1 }')):
            with self.subTest(name=name):
                self.assertEqual(self.namespace_errors(f'{body}\nConfig.{name};\n'), [name])

    def test_regex_after_labeled_jump(self):
        for jump in ('break', 'continue'):
            with self.subTest(jump=jump):
                body = f"""
                    outer: for (;;) {{
                        {jump} /* label */ outer /* line
                        break */ /[`]Config.HIDDEN/.test('');
                    }}
                    Config.AFTER;
                    """
                self.assertEqual(self.namespace_errors(body), ['AFTER'])

    def test_token_pass_statement_and_expression_context(self):
        # Every expectation here matched a real parser (acorn) when the pass was written.
        sys.dont_write_bytecode = True
        spec = importlib.util.spec_from_file_location('stock_check', TOOLS / 'check.py')
        check = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = check
        self.addCleanup(sys.modules.pop, spec.name)
        spec.loader.exec_module(check)
        text = textwrap.dedent(r'''
            function plain() { return }
            function broken() { return
                1 }
            function continued() { return a
                + b }
            function called() { return a
                (b) }
            function postfix() { return a
                ++b }
            function negated() { return !a
                !b }
            function tail() { return /* why */ (a, b) /* done */ ; }
            function chosen() { return a ? x => y : z }
            function nested() { return {if() { return 1 }, get for() { return 2 }, f: () => { return 3 }} }
            function control() { if (a) return a; else return b
                switch (a) { case x => y: return /re/; default: return a.return / 2 / 1 } }
            class Fields { a = x => x
                return() { return 4 } static b = {catch() { return 5 }}
                static { /re/.test(a); } }
            export default async function () {}
            x = a
            function afterLine() {}
            x = function expression() {} / 2, y = class {} / 2;
            f = e ? a => b ? 1 : 2 : c => d, g = (a, b = () => 1) => a => ({}) / 2;
            for (let i = 0, k = a => b; i < n; i++) /re/.test(i);
            function ended() { return
                {} /re/.test(b)
                x = () => {}
                /re/.test(c) }
            ''')
        spans, braces, returns, arrows, values, declarations, _, _ = check.scan(text)
        declared = [text[pos:].split('(')[0].removeprefix('function').strip() for pos in sorted(declarations)]
        self.assertEqual(declared, ['plain', 'broken', 'continued', 'called', 'postfix', 'negated', 'tail', 'chosen',
                                    'nested', 'control', '', 'afterLine', 'ended'])
        owners = {re.findall(r'[\w$]+|=>', text[:pos])[-1]: [text[a:b].strip() for a, b in found]
                  for pos, found in returns.items()}
        self.assertEqual(owners, {
            'plain': [''], 'broken': [''], 'continued': ['a\n    + b'], 'called': ['a\n    (b)'], 'postfix': ['a'],
            'negated': ['!a'], 'tail': ['/* why */ (a, b)'], 'chosen': ['a ? x => y : z'],
            'nested': ['{if() { return 1 }, get for() { return 2 }, f: () => { return 3 }}'], 'if': ['1'], 'for': ['2'],
            '=>': ['3'], 'control': ['a', 'b', '/re/', 'a.return / 2 / 1'], 'return': ['4'], 'catch': ['5'],
            'ended': ['']})
        self.assertEqual(sorted(text[a:b] for a, b, block in arrows.values() if not block),
                         ['({}) / 2', '1', 'a => ({}) / 2', 'b', 'b ? 1 : 2', 'd', 'x', 'y', 'y'])
        self.assertEqual([text[a:b] for a, b, comment in spans if not comment and text[a] == '/'], ['/re/'] * 5)
        self.assertEqual(braces[text.index('{} /re/.test(b)')], 'block')
        self.assertEqual({kind: list(braces.values()).count(kind) for kind in set(braces.values())},
                         {'arrow': 2, 'block': 2, 'class': 2, 'function': 14, 'method': 4, 'object': 3, 'static': 1})
        self.assertEqual(sorted(text[a:b].strip() for a, b in values.values()), [
            '() => 1', '() => {}', '(a, b = () => 1) => a => ({}) / 2', '0', 'a', 'a => b', 'class {} / 2',
            'e ? a => b ? 1 : 2 : c => d', 'function expression() {} / 2', 'x => x', '{catch() { return 5 }}'])

    def test_static_reexports_make_dynamically_imported_modules_required(self):
        self.write('extension.js', f"""\
            export {{optional as required}} from './lib/optional.js';
            export * from './lib/barrel.js';
            export * as NS from './lib/namespace.js';
            export {{Original as Public}} from '{RESOURCE}ui/reexport.js';
            await import('./lib/optional.js');
            await import('./lib/leaf.js');
            await import('./lib/namespace.js');
            """)
        self.write('lib/barrel.js', "export {optional} from './leaf.js';")
        for name in ('optional', 'leaf', 'namespace'):
            self.write(f'lib/{name}.js', f"export {{Missing as optional}} from '{RESOURCE}ui/missing.js';")
        self.stock('51.2', 'ui/reexport.js', "export const Public = 1;")
        result = self.check('--stock', '51.2', '--check', '1')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('ERROR extension.js:4: no export Original', result.stdout)
        for name in ('optional', 'leaf', 'namespace'):
            self.assertIn(f'ERROR lib/{name}.js:1: missing stock module', result.stdout)
        self.assertNotIn('WARN ', result.stdout)

    def test_named_factory_returns_get_the_stock_receiver(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { patched() {} get _user() {} }')
        self.write('extension.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            function replacement() {{ this._user = 1; }}
            function irrelevant() {{ this._user = 2; }}
            injector.overrideMethod(Test.prototype, 'patched', () => replacement);
            injector.overrideMethod(Test.prototype, 'patched', () => {{
                callbacks.push(() => {{ return irrelevant; }});
                const blockReplacement = function () {{ this._user = 3; }};
                return blockReplacement;
            }});
            """)
        result = self.check('--stock', '51.2', '--check', '3')
        self.assertEqual(result.returncode, 1, result.stderr)
        errors = [line for line in result.stdout.splitlines() if line.startswith('ERROR ')]
        self.assertEqual(errors, [
            'ERROR extension.js:2: write to getter-only Test._user (ui/test.js)',
            'ERROR extension.js:7: write to getter-only Test._user (ui/test.js)',
        ], result.stdout)

    def test_conditional_named_replacements_in_override_factories_and_helpers(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { get _user() {} patched() {} }')
        self.write('features/loginScreen.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            function conditional() {{ this._user = 1; }}
            function helper() {{ this._user = 2; }}
            function fallback() {{ this._user = 3; }}
            function other() {{ this._user = 4; }}
            injector.overrideMethod(Test.prototype, 'patched', () => {{
                function nested() {{ return other; }}
                const arrow = () => {{ return other; }};
                const object = {{ method() {{ return other; }} }};
                if (enabled) {{ return conditional; }}
                return original;
            }});
            this._patch(Test.prototype, 'patched', () => helper);
            this._patch(Test.prototype, 'patched', function () {{
                try {{ if (enabled) {{ return original; }} }} catch {{ return fallback; }}
            }});
            """)
        result = self.check('--stock', '51.2', '--check', '3', 'features/loginScreen.js')
        self.assertEqual(result.returncode, 1, result.stderr)
        errors = [line for line in result.stdout.splitlines() if line.startswith('ERROR ')]
        self.assertEqual(errors, [
            'ERROR features/loginScreen.js:2: write to getter-only Test._user (ui/test.js)',
            'ERROR features/loginScreen.js:3: write to getter-only Test._user (ui/test.js)',
            'ERROR features/loginScreen.js:4: write to getter-only Test._user (ui/test.js)',
            "ERROR features/loginScreen.js:11: unanalyzable patch expression: unknown binding 'original' (ui/test.js)",
            'ERROR features/loginScreen.js:14: unanalyzable patch expression: factory must end with a top-level return (ui/test.js)',
            "ERROR features/loginScreen.js:15: unanalyzable patch expression: unknown binding 'original' (ui/test.js)",
        ], result.stdout)

    def patch_result(self, body, stock='export class Test { get _user() {} patched() {} }'):
        self.stock('51.2', 'ui/test.js', stock)
        self.write('features/loginScreen.js', f"import {{Test}} from '{RESOURCE}ui/test.js';\n" + textwrap.dedent(body))
        result = self.check('--stock', '51.2', '--check', '3', 'features/loginScreen.js')
        self.assertFalse(result.stderr)
        return result

    def assert_patch_errors(self, result, *errors):
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertEqual([line for line in result.stdout.splitlines() if line.startswith('ERROR ')],
                         [f'ERROR features/loginScreen.js:{line}: {reason} (ui/test.js)'
                          for line, reason in errors], result.stdout)

    def test_shorthand_property_descriptors(self):
        result = self.patch_result('''\
            const proto = Test.prototype;
            const value = function () { this._user = 3; };
            function get() { this._user = 4; }
            function set(next) { this._user = next; }
            Object.defineProperty(proto, 'patched', {value});
            Object.defineProperties(proto, {patched: {get, set}});
            ''')
        self.assert_patch_errors(result, *((line, 'write to getter-only Test._user') for line in (3, 4, 5)))

    def test_wrapper_with_inline_factory_fails_closed(self):
        result = self.patch_result('''\
            injector.overrideMethod(Test.prototype, 'patched', identity(
                function () { return function () { this._user = null; }; }
            ));
            const replacement = function () { this._user = null; };
            const wrapped = identity(() => replacement);
            Test.prototype.patched = wrapped;
            ''')
        self.assert_patch_errors(result, (2, 'unanalyzable patch expression: unsupported factory expression'),
                                 (6, 'unanalyzable patch expression: unsupported value expression'))

    def test_unbraced_for_header_binding_ends_with_body(self):
        result = self.patch_result('''\
            function replacement() { this._user = 1; }
            for (let i = 0, replacement = function () {}; i < 1; i++)
                Test.prototype.patched = replacement
            Test.prototype.patched = replacement;
            ''')
        self.assert_patch_errors(result, (2, 'write to getter-only Test._user'))

    def test_class_static_block_scopes_var(self):
        result = self.patch_result('''\
            function replacement() { this._user = 1; }
            class Local {
                static {
                    var replacement = function () {};
                    Test.prototype.patched = replacement;
                }
            }
            Test.prototype.patched = replacement;
            ''')
        self.assert_patch_errors(result, (2, 'write to getter-only Test._user'))

    def test_reassigned_replacement_holder(self):
        result = self.patch_result('''\
            let options = {replacement() {}};
            options = runtimeLookup();
            Test.prototype.patched = options.replacement;
            ''')
        self.assert_patch_errors(result, (4, "unanalyzable patch expression: reassigned object holder 'options'"))

    def test_factory_returns_use_member_resolution(self):
        result = self.patch_result('''\
            const methods = {replacement() { this._user = 1; }};
            Test.prototype.patched = wrap(() => methods.replacement);
            injector.overrideMethod(Test.prototype, 'patched', () => methods.replacement);
            injector.overrideMethod(Test.prototype, 'patched', () => {
                if (enabled) return methods.replacement;
                return methods.missing;
            });
            ''')
        self.assert_patch_errors(result, (2, 'write to getter-only Test._user'),
                                 (3, 'unanalyzable patch expression: unsupported value expression'),
                                 (7, 'unanalyzable patch expression: unsupported object member methods.missing'))

    def test_unrelated_anonymous_class_does_not_supply_a_binding(self):
        for body in ('[Symbol.iterator]() {}', '#secret = null;', '42() {}'):
            with self.subTest(body=body):
                result = self.patch_result(f'const Extra = class {{ {body} }};\n'
                                           'function replacement() { this._user = null; }\n'
                                           'Test.prototype.patched = replacement;\n')
                self.assert_patch_errors(result, (3, 'write to getter-only Test._user'))

    def test_unmatched_delimiters_fail_checks_and_diff(self):
        for version in ('51.1', '51.2'):
            self.stock(version, 'gdm/loginDialog.js', 'export class LoginDialog { get _user() {} _init() {} }')
        for tail, reason in (('', "unmatched opening delimiter '(', expected ')'"),
                             ('];\n', "unmatched opening delimiter '(', expected ')' before ']'"),
                             (');\n}\n', "unmatched closing delimiter '}'")):
            file = self.write('features/loginScreen.js', f"""\
                import {{LoginDialog}} from '{RESOURCE}gdm/loginDialog.js';
                injection.overrideMethod(
                    LoginDialog.prototype, '_init', () => function () {{ this._user = null; }}
                {tail}""")
            for args in (('--stock', '51.2', '--check', '3'), ('--diff', '51.1', '51.2')):
                with self.subTest(tail=tail, args=args):
                    result = self.check(*args)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    line = 5 if tail.startswith(');') else 2
                    self.assertIn(f'ERROR features/loginScreen.js:{line}: {reason}', result.stdout)
        file.write_text(file.read_text().removesuffix('}\n'))
        result = self.check('--stock', '51.2', '--check', '3')
        self.assertIn('write to getter-only LoginDialog._user', result.stdout)

    def test_unterminated_block_comment_cannot_hide_a_patch(self):
        for version in ('51.1', '51.2'):
            self.stock(version, 'ui/overview.js', 'export class Overview { hide() {} }')
        for opener in ('/*', '/*/'):
            self.write('lib/touchSwipe.js', f"""\
                // Before the block comment
                {opener}
                // stock: ui/overview.js Overview
                Main.overview.hide = function () {{}};
                """)
            for args in (('--stock', '51.2'), ('--diff', '51.1', '51.2')):
                with self.subTest(opener=opener, args=args):
                    result = self.check(*args)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    self.assertIn('ERROR lib/touchSwipe.js:2: unterminated block comment', result.stdout)

    def test_nested_parentheses_in_prototype_alias_initializers(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { get _user() {} patched() {} }')
        self.write('extension.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            const proto = ((Test.prototype));
            Object.assign(proto, {{patched() {{ this._user = 1; }}}});
            Object.defineProperties(proto, {{missing: {{value() {{}}}}}});
            Object.defineProperty(proto, 'unknown', {{value() {{}}}});
            proto['absent'] = () => null;
            const other = ((Object.getPrototypeOf(dialog)));
            Object.assign(other, {{patched() {{ this._user = 2; }}}});
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual([line for line in result.stdout.splitlines() if line.startswith('ERROR ')], [
            'ERROR extension.js:3: write to getter-only Test._user (ui/test.js)',
            'ERROR extension.js:4: Test.missing is missing (ui/test.js)',
            'ERROR extension.js:5: Test.unknown is missing (ui/test.js)',
            'ERROR extension.js:6: Test.absent is missing (ui/test.js)',
            'ERROR extension.js:8: unresolved patch target Object.getPrototypeOf(dialog) for patched (stock target unknown)',
            'ERROR extension.js:8: write to getter-only Test._user (ui/test.js)',
        ], result.stdout)

    def test_unstable_prototype_aliases_stay_in_inventory(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { get _user() {} patched() {} } export class Other {}')
        for declaration, reassignment in (
                ('let proto = Test.prototype;', 'proto = Other.prototype;'),
                ('let proto = (Test.prototype);', ''),
                ('var proto = Test.prototype;', ''),
                ('const proto = Test.prototype;', '({next: proto} = other);')):
            with self.subTest(declaration=declaration, reassignment=reassignment):
                self.write('extension.js', f"""\
                    import {{Test, Other}} from '{RESOURCE}ui/test.js';
                    {declaration}
                    {reassignment}
                    proto.patched = function () {{ this._user = 1; }};
                    proto['patched'] = () => null;
                    Object.assign(proto, {{patched() {{}}}});
                    Object.defineProperties(proto, {{patched: {{value() {{}}}}}});
                    // stock: ui/test.js Test
                    Object.defineProperty(proto, 'patched', {{value() {{}}}});
                    injector.overrideMethod(proto, 'patched', original => original);
                    """)
                result = self.check('--stock', '51.2')
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertEqual([line.split(':')[1] for line in result.stdout.splitlines()
                                  if 'unresolved patch target proto for patched' in line],
                                 ['4', '5', '6', '7', '9', '10'], result.stdout)
                self.assertIn('ERROR extension.js:4: write to getter-only Test._user', result.stdout)

    def test_shadowed_prototype_source_stays_unresolved(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { patched() {} }')
        self.write('extension.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            function install(Test) {{
                const proto = Test.prototype;
                Object.assign(proto, {{patched() {{}}}});
            }}
            function installOther(Object) {{
                const proto = Object.getPrototypeOf(dialog);
                // stock: ui/test.js Test
                Object.assign(proto, {{patched() {{}}}});
            }}
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual([line.split(':')[1] for line in result.stdout.splitlines()
                          if 'unresolved patch target proto for patched' in line], ['4', '9'], result.stdout)

    def test_unannotated_prototype_aliases_reach_both_checks(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { get _user() {} patched() {} }')
        path = self.write('extension.js', '''\
            const target = Object.getPrototypeOf(dialog);
            Object.defineProperties(target, {patched: {value() { this._user = 1; }}});
            Object.defineProperty(target, 'patched', {value() { this._user = 2; }});
            Object.assign(target, {patched() { this._user = 3; }});
            const original = function () { this._user = 4; };
            target.patched = original;
            Object.defineProperties(target, {});
            ''')
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual([line.split(':')[1] for line in result.stdout.splitlines()
                          if 'unresolved patch target Object.getPrototypeOf(dialog) for patched' in line],
                         ['2', '3', '4', '6'], result.stdout)
        self.assertIn('ERROR extension.js:7: unresolved patch target Object.getPrototypeOf(dialog) for property map',
                      result.stdout)
        self.assertEqual([line.split(':')[1] for line in result.stdout.splitlines()
                          if 'write to getter-only Test._user' in line], ['2', '3', '4', '5'], result.stdout)
        path.write_text(''.join(
            '// stock: ui/test.js Test\n' + line if line.startswith(('Object.', 'target.patched')) else line
            for line in path.read_text().splitlines(keepends=True)))
        self.assertIn('Check 2: 0 errors, 0 warnings', self.check('--stock', '51.2').stdout)

    def test_patch_receiver_in_default_parameters(self):
        result = self.patch_result('''\
            Test.prototype.patched = function (arg = (this._user = 1),
                callback = () => { this._user = 2; },
                nested = function (arg = (this._user = 3)) {}) {
                function inner(arg = (this._user = 4)) {}
                const local = {inner(arg = (this._user = 5)) {}};
                const arrow = (arg = (this._user = 6)) => null;
            };
            ''')
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 3, 7)))

    def test_known_replacement_forms(self):
        result = self.patch_result('''\
            const proto = Test.prototype;
            const saved = proto.patched;
            const descriptor = Object.getOwnPropertyDescriptor(proto, 'patched');
            function declared() { this._user = 5; }
            const alias = (declared);
            const holder = {alias, arrow: () => null, factory: function () { return alias; }};
            Object.assign(proto, {patched: holder.alias});
            injector.overrideMethod(proto, 'patched', holder.factory);
            injector.overrideMethod(proto, 'patched', original => enabled ? original : holder.arrow);
            Object.defineProperties(proto, {patched: {...descriptor, value: (alias ?? saved) || alias}});
            proto.patched = saved;
            Object.defineProperty(proto, 'patched', descriptor);
            ''')
        self.assert_patch_errors(result, (5, 'write to getter-only Test._user'))

    def test_audited_wrapper_bodies(self):
        self.stock('51.2', 'ui/test.js', 'export class Test { get _user() {} patched() {} }')
        for file, call, implementation in (
                ('features/desksOverview.js', "this._wrapStateEase('patched')",
                 "this._patch(this._adjustment, name, () => function () { this._user = null; });"),
                ('lib/shadeReveal.js', "this._hook('patched')",
                 'menu[method] = function () { this._user = null; };'),
                ('features/qsDetails.js', "hook(instance, 'patched', config)",
                 'const hook = (object, method) => { object[method] = function () { this._user = null; }; };')):
            with self.subTest(file=file):
                self.write(file, f'{implementation}\n// stock: ui/test.js Test\n{call};\n')
                result = self.check('--stock', '51.2', file)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn(f'ERROR {file}:1: write to getter-only Test._user (ui/test.js)', result.stdout)
                self.assertIn('Check 2: 0 errors, 0 warnings', result.stdout)

    def test_motion_trace_installs_renamed_wrapper(self):
        self.stock('51.2', 'ui/quickSettings.js', 'export class QuickSettingsMenu { get _user() {} open() {} }')
        self.write('features/quickSettings.js', """\
            // stock: ui/quickSettings.js QuickSettingsMenu
            trace.hook(qs, 'open', 'qs.open');
            """)
        self.write('lib/motionTrace.js', """\
            export class MotionTrace {
                hook(obj, method, label) {
                    const replacement = function () { this._user = null; };
                    obj[method] = replacement;
                }
                stop(obj, method) {
                    const original = function () { this._user = null; };
                    obj[method] = original;
                }
            }
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('Check 2: 0 errors, 0 warnings', result.stdout)
        self.assertIn('ERROR lib/motionTrace.js:3: write to getter-only QuickSettingsMenu._user', result.stdout)
        self.assertIn('Check 3: 1 errors, 0 warnings', result.stdout)

    def test_local_restore_uses_its_initializer(self):
        self.stock('51.2', 'ui/quickSettings.js', 'export class QuickToggleMenu { get _user() {} open() {} }')
        self.write('features/qsDetails.js', """\
            const menu = item.menu;
            const originalOpen = menu.open;
            const forget = () => { menu.open = originalOpen; };
            const open = function () { this._user = null; };
            // stock: ui/quickSettings.js QuickToggleMenu
            menu.open = open;
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('Check 2: 0 errors, 0 warnings', result.stdout)
        self.assertIn('ERROR features/qsDetails.js:4: write to getter-only QuickToggleMenu._user', result.stdout)
        self.assertIn('Check 3: 1 errors, 0 warnings', result.stdout)

    def test_annotation_binds_to_patch_expression_before_callback_writes(self):
        self.stock('51.2', 'ui/popupMenu.js', 'export class PopupMenu { close() {} open() {} }')
        self.write('features/screenCapture.js', """\
            // stock: ui/popupMenu.js PopupMenu
            Object.defineProperty(menu, 'close', {value: () => { feature._closeAttempted = true; return false; }});
            // stock: ui/popupMenu.js PopupMenu
            menu.open = () => { Object.defineProperty(feature, '_openAttempted', {value: true}); };
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Check 2: 0 errors, 0 warnings', result.stdout)
        self.assertIn('Check 3: 0 errors, 0 warnings', result.stdout)

    def test_rejected_lexical_bindings(self):
        for declaration, replacement, reason in (
                ('', 'Test', "import binding 'Test'"),
                ('const {replacement} = methods;', 'replacement', "destructured binding 'replacement'"),
                ('let replacement;', 'replacement', "uninitialized binding 'replacement'"),
                ('class Replacement {}', 'Replacement', "class binding 'Replacement'"),
                ('const replacement = replacement;', 'replacement', "cyclic binding 'replacement'")):
            with self.subTest(reason=reason):
                result = self.patch_result(f'{declaration}\nTest.prototype.patched = {replacement};\n')
                line = 2 if reason.startswith('cyclic') else 3
                self.assert_patch_errors(result, (line, f'unanalyzable patch expression: {reason}'))
        result = self.patch_result('''\
            const replacement = () => null;
            try {} catch (replacement) {
                Test.prototype.patched = replacement;
            }
            Test.prototype.patched = replacement;
            const unused = class replacement {
                install() { Test.prototype.patched = replacement; }
            };
            const unusedFunction = function replacement() {
                Test.prototype.patched = replacement;
            };
            ''')
        self.assert_patch_errors(result, (4, "unanalyzable patch expression: catch binding 'replacement'"),
                                 (8, "unanalyzable patch expression: class expression binding 'replacement'"),
                                 (11, "unanalyzable patch expression: function expression binding 'replacement'"))

    def test_rejected_binding_writes_after_installation(self):
        for assignment in ('replacement = runtimeLookup();', 'replacement ||= runtimeLookup();',
                           'replacement /= 2;', '++replacement;', 'replacement--;',
                           '({next: replacement} = methods);', '[replacement] = methods;',
                           'for (replacement in methods) {}', 'for (replacement of methods) {}'):
            with self.subTest(assignment=assignment):
                result = self.patch_result(f'let replacement = () => null;\n'
                                           f'Test.prototype.patched = replacement;\n{assignment}\n')
                self.assert_patch_errors(result, (3, "unanalyzable patch expression: reassigned binding 'replacement'"))

    def test_rejected_member_writes_after_installation(self):
        for assignment in ('methods.other = runtimeLookup();', 'methods[dynamic]++;',
                           '({next: methods.replacement} = other);', 'delete methods.replacement;',
                           'for (methods.replacement of other) {}', 'Object.assign(methods, other);'):
            with self.subTest(assignment=assignment):
                result = self.patch_result(f'const methods = {{replacement() {{}}}};\n'
                                           f'Test.prototype.patched = methods.replacement;\n{assignment}\n')
                self.assert_patch_errors(result, (3, "unanalyzable patch expression: reassigned object holder 'methods'"))

    def test_object_holder_alias_cannot_hide_a_member_write(self):
        result = self.patch_result('''\
            const methods = {replacement() {}};
            const alias = methods;
            alias.replacement = runtimeLookup();
            Test.prototype.patched = methods.replacement;
            ''')
        self.assert_patch_errors(result, (5, "unanalyzable patch expression: object holder 'methods' used outside a member access"))

    def test_holder_uses_require_plain_member_reads(self):
        for use in (
                'handlers.configure();', '(handlers.configure)();', '((handlers.configure))?.();',
                'handlers.configure?.();', 'handlers?.configure();', 'handlers.configure`tag`;',
                'new handlers.configure;', "handlers['configure'];", 'handlers?.configure;',
                '[...handlers];', 'const copy = {...handlers};', 'configure(...handlers);',
                'configure(handlers);', 'function expose() { return handlers; }'):
            with self.subTest(use=use):
                result = self.patch_result(f'''\
                    const handlers = {{
                        reset() {{}},
                        configure() {{ this.reset = function () {{ this._user = null; }}; }},
                    }};
                    {use}
                    Test.prototype.patched = handlers.reset;
                    ''')
                self.assert_patch_errors(result, (7, "unanalyzable patch expression: object holder 'handlers' used outside a member access"))

    def test_holder_member_can_be_read_and_passed_as_a_value(self):
        result = self.patch_result('''\
            const handlers = {reset() {}};
            register((handlers.reset))();
            Test.prototype.patched = handlers.reset;
            ''')
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_holder_read_cannot_invoke_an_inherited_getter(self):
        result = self.patch_result('''\
            const handlers = {
                __proto__: {get configure() { this.reset = function () { this._user = null; }; }},
                reset() {},
            };
            handlers.configure;
            Test.prototype.patched = handlers.reset;
            ''')
        self.assert_patch_errors(result, (7, 'unanalyzable patch expression: unsupported object member handlers.reset'))

    def test_class_this_writes_fail_closed(self):
        result = self.patch_result('''\
            Test.prototype.patched = function () {
                class Local {
                    [this._user = 'key']() {}
                    field = this._user = 'field';
                    static { this._user = 'static'; }
                    method() { this._user = 'instance'; }
                }
            };
            ''', stock='export class Test { patched() {} }')
        reason = 'unanalyzable patch expression: private this write in a class key, field initializer or static block'
        self.assert_patch_errors(result, (4, reason), (5, reason), (6, reason))

    def test_class_writes_share_the_installed_function_span(self):
        result = self.patch_result('''\
            Test.prototype.patched = () => class Dialog { [this._user = null]() {} };
            Test.prototype.patched = () => (class Dialog { field = this._user++; });
            Test.prototype.patched = (arg = class Dialog { static { this._user = null; } }) => null;
            Test.prototype.patched = (arg = class Dialog { [this._user = null]() {} }) => {};
            Test.prototype.patched = function (arg = class Dialog { field = this._user = null; }) {};
            Object.assign(Test.prototype, {patched() { return class Dialog { field = this._user = null; }; }});
            Object.defineProperty(Test.prototype, 'patched', {get() { return class Dialog { [this._user = null]() {} }; }});
            const handlers = {reset: () => class Dialog { static { this._user = null; } }};
            injector.overrideMethod(Test.prototype, 'patched', () => handlers.reset);
            Test.prototype.patched = () => function nested() { return class Dialog { [this._user = null]() {} }; };
            ''', stock='export class Test { patched() {} }')
        reason = 'unanalyzable patch expression: private this write in a class key, field initializer or static block'
        self.assert_patch_errors(result, *((line, reason) for line in range(2, 10)))

    def test_inline_functions_outside_value_or_wrapper_argument_fail_closed(self):
        result = self.patch_result('''\
            const original = Test.prototype.patched;
            Test.prototype.patched = (typeof
                function () { this._user = null; } === 'function') && original;
            injector.overrideMethod(Test.prototype, 'patched', () =>
                (function () {}) === original ? original : original);
            const replacement = (ready ===
                (() => {}), original);
            Test.prototype.patched = replacement;
            Test.prototype.patched = identity(typeof
                function () { this._user = null; });
            Test.prototype.patched = (function () {}) && original;
            ''')
        reason = 'unanalyzable patch expression: unsupported value expression'
        self.assert_patch_errors(result, (3, reason),
                                 (6, 'unanalyzable patch expression: inline function in a conditional test'),
                                 *((line, reason) for line in (7, 10, 12)))

    def test_declarator_aliases_and_parameter_shadowing(self):
        result = self.patch_result('''\
            function replacement() { this._user = 2; }
            const other = function () { this._user = 3; };
            function shadowed() { this._user = 4; }
            function destructured() { this._user = 5; }
            const factory = () => replacement, alias = factory, direct = other;
            injector.overrideMethod(Test.prototype, 'patched', alias);
            Test.prototype.patched = direct;
            injector.overrideMethod(Test.prototype, 'patched', function (shadowed) {
                const alias = shadowed;
                return alias;
            });
            injector.overrideMethod(Test.prototype, 'patched', ({prop: destructured}) => destructured);
            injector.overrideMethod(Test.prototype, 'patched', () => {
                let shadowed;
                return shadowed;
            });
            ''')
        self.assert_patch_errors(result, (2, 'write to getter-only Test._user'),
                                 (3, 'write to getter-only Test._user'),
                                 (10, "unanalyzable patch expression: parameter 'shadowed'"),
                                 (13, "unanalyzable patch expression: parameter 'destructured'"),
                                 (16, "unanalyzable patch expression: uninitialized binding 'shadowed'"))

    def test_unsupported_replacement_initializer_fails_closed(self):
        result = self.patch_result('''\
            const replacement =
                runtimeLookup();
            Test.prototype.patched = replacement;
            ''')
        self.assert_patch_errors(result, (3, 'unanalyzable patch expression: unsupported value expression'))

    def test_fail_closed_rules_in_aliased_replacements(self):
        for name, initializer, reason in (
                ('factory', 'registry[() => () => null]',
                 'unsupported value expression'),
                ('class', "() => { class Local { static { ++this['_user']; } } }",
                 'private this write in a class key, field initializer or static block'),
                ('inline', 'true ? (function () {}, () => null) : () => null',
                 'unsupported value expression')):
            with self.subTest(name=name):
                result = self.patch_result(f'const replacement =\n    {initializer};\nTest.prototype.patched = replacement;\n')
                self.assert_patch_errors(result, (3, f'unanalyzable patch expression: {reason}'))

    def test_factory_return_expressions(self):
        result = self.patch_result('''\
            function parenthesized() { this._user = 2; }
            function sequenced() { this._user = 3; }
            function chosen() { this._user = 4; }
            function fallback() { this._user = 5; }
            function wrapped() { this._user = 6; }
            function assigned() { this._user = 7; }
            function conciseSequence() { this._user = 8; }
            function unrelated() { this._user = 9; }
            injector.overrideMethod(Test.prototype, 'patched', () => {
                if (enabled) { return (parenthesized); }
                return original;
            });
            injector.overrideMethod(Test.prototype, 'patched', () => { return (unrelated, sequenced); });
            injector.overrideMethod(Test.prototype, 'patched', original => enabled ? chosen : original || fallback);
            injector.overrideMethod(Test.prototype, 'patched', (original, name = String(1)) => {
                if (!enabled)
                    return original
                const text = `${[1].map(x => { return unrelated; })}`;
                return enabled
                    ? ((wrapped))
                    : this._installed = assigned;
            });
            this._patch(Test.prototype, 'patched', () => (unrelated, conciseSequence));
            ''')
        unsupported = 'unanalyzable patch expression: unsupported value expression'
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 4, 5, 6)),
                                 (12, "unanalyzable patch expression: unknown binding 'original'"),
                                 *((n, unsupported) for n in (14, 22, 24)))

    def test_factories_must_be_plain_functions_or_arrows(self):
        for declaration, factory in (
                ('', 'async original => original'),
                ('', 'async (original) => { return original; }'),
                ('', 'async function (original) { return original; }'),
                ('', 'function* (original) { return original; }'),
                ('async function* make(original) { return original; }', 'make'),
                ('const holder = {make(original) { return original; }};', 'holder.make')):
            with self.subTest(factory=factory, declaration=declaration):
                result = self.patch_result(f'{declaration}\n'
                                           f"injector.overrideMethod(Test.prototype, 'patched', {factory});\n")
                self.assert_patch_errors(result, (2 if declaration else 3,
                                                  'unanalyzable patch expression: factory must be a plain function or arrow'))

    def test_factory_must_end_with_a_top_level_return(self):
        for body in (
                'if (enabled) return original;',
                'if (enabled) { return original; } else { return original; }',
                '{ return original; }',
                'result: return original;',
                'try { return original; } finally { cleanUp(); }',
                'switch (mode) { default: return original; }',
                'return original; cleanUp();',
                'return original; ;',
                'return original; "unreachable";'):
            with self.subTest(body=body):
                result = self.patch_result(f"injector.overrideMethod(Test.prototype, 'patched', original => {{ {body} }});")
                self.assert_patch_errors(result, (2, 'unanalyzable patch expression: factory must end with a top-level return'))

    def test_factory_checks_early_returns_before_the_required_final_return(self):
        result = self.patch_result('''\
            injector.overrideMethod(Test.prototype, 'patched', original => {
                if (enabled) return;
                return original;
            });
            ''')
        self.assert_patch_errors(result, (3, 'unanalyzable patch expression: unsupported value expression'))

    def test_final_factory_return_after_other_statements(self):
        result = self.patch_result('''\
            injector.overrideMethod(Test.prototype, 'patched', original => {
                "use strict"
                function unused() {}
                class Extra {}
                do { step(); } while (ready)
                if (enabled) return original;
                return original /* retained */
            });
            injector.overrideMethod(Test.prototype, 'patched', async => () => null);
            ''')
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_factories_passed_by_name(self):
        result = self.patch_result('''\
            function declared() { this._user = 2; }
            function expressed() { this._user = 3; }
            function concise() { this._user = 4; }
            function block() { this._user = 5; }
            function unrelated() { this._user = 6; }
            function factory(original) { return declared; }
            const expression = function (original) { return (expressed); };
            const arrow = original => concise;
            const blockArrow = (original) => {
                const nested = () => unrelated;
                return block;
            };
            const unused = () => unrelated;
            this._patch(Test.prototype, 'patched', factory);
            this._patch(Test.prototype, 'patched', expression);
            injector.overrideMethod(Test.prototype, 'patched', (arrow));
            injector.overrideMethod(Test.prototype, 'patched', enabled ? blockArrow : factory);
            ''')
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 3, 4, 5)))

    def test_factory_returns_behind_comparisons_and_arithmetic(self):
        result = self.patch_result('''\
            function modern() { this._user = 2; }
            function legacy() { this._user = 3; }
            function strict() { this._user = 4; }
            function loose() { this._user = 5; }
            function summed() { this._user = 6; }
            function awaited() { this._user = 7; }
            function unrelated() { this._user = 8; }
            injector.overrideMethod(Test.prototype, 'patched', () => version >= 51 ? modern : legacy);
            injector.overrideMethod(Test.prototype, 'patched', () => {
                return a === b && c !== d ? strict : typeof e == 'x' || f < g ? loose : null;
            });
            injector.overrideMethod(Test.prototype, 'patched', () => count + 1 > limit * 2 ? (i -= 1, summed) : unrelated === x);
            injector.overrideMethod(Test.prototype, 'patched', () => !ready || a?.b >= c ? ready ?? awaited : unrelated + 1);
            ''')
        unsupported = 'unanalyzable patch expression: unsupported value expression'
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 3, 4, 5, 7)),
                                 (11, unsupported), (13, unsupported),
                                 (14, "unanalyzable patch expression: unknown binding 'ready'"), (14, unsupported))

    def test_factory_and_replacement_initializers(self):
        result = self.patch_result('''\
            function replacement() { this._user = 2; }
            function chosen() { this._user = 3; }
            function aliased() { this._user = 4; }
            function unrelated() { this._user = 5; }
            const factory = (() => replacement);
            const picked = enabled ? ((original) => chosen) : (function (original) { return original; });
            const target = () => aliased;
            const alias = target;
            const direct = (function () { this._user = 10; });
            const unused = (() => unrelated);
            const loop = loop;
            injector.overrideMethod(Test.prototype, 'patched', factory);
            injector.overrideMethod(Test.prototype, 'patched', picked);
            this._patch(Test.prototype, 'patched', ((alias)));
            this._patch(Test.prototype, 'patched', loop);
            Test.prototype.patched = direct;
            Test.prototype.patched = enabled ? function () { this._user = 18; } : original;
            Test.prototype.patched = (unrelated, version >= 51 && function () { this._user = 19; });
            ''')
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 3, 4, 10)),
                                 (12, "unanalyzable patch expression: cyclic binding 'loop'"),
                                 (18, "unanalyzable patch expression: unknown binding 'original'"),
                                 (18, 'write to getter-only Test._user'),
                                 (19, 'unanalyzable patch expression: unsupported value expression'))

    def test_only_installed_functions_receive_the_stock_object(self):
        result = self.patch_result('''\
            function replacement() { this._user = 2; }
            const factory = original => {
                const local = {run: function () { this._user = 4; }};
                local.run();
                return replacement;
            };
            injector.overrideMethod(Test.prototype, 'patched', factory);
            injector.overrideMethod(Test.prototype, 'patched', () => {
                helper.each(function () { this._user = 10; });
                return function () {
                    const inner = {run() { this._user = 12; }, later: function () { this._user = 12; }};
                    [1].forEach(() => { this._user = 13; });
                    class Local { field = this._user = 14; method() { this._user = 14; } }
                    if (ready) { this._user = 15; }
                };
            });
            function namedFactory(original) { this._user = 18; return replacement; }
            this._patch(Test.prototype, 'patched', namedFactory);
            this._patch(Test.prototype, 'patched', () => wrap(function () { this._user = 20; }));
            this._patch(Test.prototype, 'patched', () => wrap(x => function () { this._user = 21; }));
            this._patch(Test.prototype, 'patched', () => wrap(() => { helper.each(function () { this._user = 22; }); }));
            Test.prototype.patched = function () { helper.each(function () { this._user = 23; }); };
            Object.defineProperty(Test.prototype, 'patched', {
                get() { return this._user ??= 25; },
                set(value) { this._user = value; },
                'value': function () { this._user = 27; },
                enumerable: (function () { this._user = 28; }, true),
                writable: [1].map(function () { this._user = 29; }),
            });
            ''')
        unsupported = 'unanalyzable patch expression: unsupported value expression'
        self.assert_patch_errors(result, *((n, 'write to getter-only Test._user') for n in (2, 13)),
                                 (14, 'unanalyzable patch expression: private this write in a class key, field initializer or static block'),
                                 (15, 'write to getter-only Test._user'),
                                 *((n, unsupported) for n in (20, 21, 22)),
                                 *((n, 'write to getter-only Test._user') for n in (25, 26, 27)))

    def test_factory_scan_skips_methods_named_like_keywords(self):
        result = self.patch_result('''\
            function unrelated() { this._user = 2; }
            function installed() { this._user = 3; }
            injector.overrideMethod(Test.prototype, 'patched', () => {
                const handlers = {catch() { return unrelated; }, if() { return unrelated; }};
                const more = {async while() { return unrelated; }, get switch() { return unrelated; },
                    for: function () { return unrelated; }, with: () => { return unrelated; }};
                class Local { for() { return unrelated; } static with() { return unrelated; } }
                promise.catch(() => { return unrelated; }).finally(function () { return unrelated; });
                return original;
            });
            injector.overrideMethod(Test.prototype, 'patched', function () {
                const handlers = {return() { return unrelated; }, catch(error) { return unrelated; }};
                for (const key in handlers) { if (handlers.if(key)) return installed; }
                return original;
            });
            ''')
        unknown = "unanalyzable patch expression: unknown binding 'original'"
        self.assert_patch_errors(result, (3, 'write to getter-only Test._user'), (10, unknown), (15, unknown))

    def test_patches_and_inheritance(self):
        self.stock('51.2', 'ui/base.js', """\
            import St from 'gi://St';
            export class Parent extends St.Widget {
                async inherited() { return /[{}]/.test('}'); }
            }
            """)
        self.stock('51.2', 'ui/test.js', """\
            import * as Base from './base.js';
            export const Test = GObject.registerClass({Signals: {'foo': {}}},
            class RegisteredTest extends Base.Parent {
                own() { return `value ${`nested ${2}`}`; }
                static create() {}
                get count() { return 1; }
                set count(n) {}
            });
            """)
        self.write('features/patch.js', f"""\
            import * as Mod from '{RESOURCE}ui/test.js';
            import {{Test as Alias}} from '{RESOURCE}ui/test.js';
            this._patch(Alias.prototype, 'own', () => function () {{}});
            injector.overrideMethod(Mod.Test.prototype, 'inherited', () => {{}});
            injector.overrideMethod(Mod.Test, 'create', () => {{}});
            Mod.Test.prototype.vfunc_show = function () {{}};
            Object.defineProperty(Mod.Test.prototype, 'count', {{get() {{}}}});
            // stock: ui/test.js RegisteredTest
            injector.overrideMethod(target, 'own', () => {{}});
            injector.overrideMethod(target, 'own', () => {{}});
            injector.overrideMethod(Alias.prototype, '_missing', () => {{}});
            """)
        result = self.check('--stock', '51.2', '--verbose')
        self.assertEqual(result.returncode, 1, result.stderr)
        errors = [line for line in result.stdout.splitlines() if line.startswith('ERROR')]
        self.assertEqual(len(errors), 7, result.stdout)
        self.assertIn('unresolved patch target', errors[4])
        self.assertIn('stock JS chain before GI', errors[5])
        self.assertEqual([line.split(':')[1] for line in errors if
                          'unanalyzable patch expression: factory has no return value' in line],
                         ['4', '5', '9', '10', '11'], result.stdout)
        self.assertIn('SKIP features/patch.js:6: Test.vfunc_show (gi://St)', result.stdout)

    def test_getter_only_writes_and_allow(self):
        self.stock('51.1', 'gdm/login.js', 'export class LoginDialog { _user = null; open() {} }')
        self.stock('51.2', 'gdm/login.js', 'export class LoginDialog { get _user() { return null; } open() {} }')
        self.write('features/login.js', f"""\
            import {{LoginDialog}} from '{RESOURCE}gdm/login.js';
            class Feature {{
                constructor() {{ this._user = null; }}
                install(dialog) {{
                    manager.overrideMethod(LoginDialog.prototype, 'open', () => function (item) {{
                        this._user = item.user;
                    }});
                }}
                clear(dialog) {{
                    dialog._user = null;
                    dialog._user === null;
                    const fake = 'dialog._user = null;';
                }}
            }}
            """)
        old = self.check('--stock', '51.1')
        self.assertEqual(old.returncode, 0, old.stdout + old.stderr)
        new = self.check('--stock', '51.2')
        self.assertEqual(new.returncode, 1, new.stderr)
        self.assertEqual(new.stdout.count('write to getter-only LoginDialog._user'), 2, new.stdout)
        allow = self.write('allow.txt', """\
            _user features/login.js Feature Fixture with an allowance
            _unused features/login.js Feature Obsolete
            """)
        allowed = self.check('--stock', '51.2', '--allow', allow)
        self.assertEqual(allowed.returncode, 0, allowed.stdout + allowed.stderr)
        self.assertIn('unused allow entry _unused', allowed.stdout)
        self.assertNotIn('unused allow entry _user', allowed.stdout)

    def test_replacement_receiver_for_named_functions_and_descriptors(self):
        self.stock('51.2', 'gdm/login.js', 'export class LoginDialog { get _user() {} open() {} }')
        self.write('features/login.js', f"import {{LoginDialog}} from '{RESOURCE}gdm/login.js';\n" + textwrap.dedent('''\
            const proto = LoginDialog.prototype;
            function install() {
                LoginDialog.prototype.open = myOpen;
                function myOpen() { this._user = null; }
                Object.defineProperty(proto, 'open', {
                    value() { this._user += 1; },
                });
                Object.defineProperty(proto, 'open', {value: descriptorOpen});
                function descriptorOpen() { this._user ??= null; }
            }
            function myOpen() { this._user = 'outer'; }
            function unrelated() {
                function myOpen() { this._user = 'unrelated'; }
            }
            Object.defineProperty(proto, 'open', {value: () => { this._user = 'arrow'; }});
            LoginDialog.prototype.open = topOpen;
            function topOpen() { this._user = 'top'; }
            '''))
        result = self.check('--stock', '51.2', '--check', '3')
        self.assertEqual(result.returncode, 1, result.stderr)
        lines = [line.split(':')[1] for line in result.stdout.splitlines()
                 if 'write to getter-only LoginDialog._user' in line]
        self.assertEqual(lines, ['5', '7', '10', '18'], result.stdout)
        self.assertIn('Check 3: 4 errors, 0 warnings', result.stdout)

    def test_direct_instance_patch_inventory(self):
        self.stock('51.2', 'ui/popupMenu.js', 'export class PopupSubMenu { _needsScrollbar() {} }')
        self.stock('51.2', 'ui/overview.js', 'export class Overview { hide() {} }')
        self.stock('51.2', 'ui/main.js', 'export let overview;')
        window = self.write('features/windowMenu.js', 'item.menu._needsScrollbar = function () {};\n')
        swipe = self.write('lib/touchSwipe.js', f"import * as Main from '{RESOURCE}ui/main.js';\n"
                           'Main.overview.hide = this._hideOverride;\n')
        result = self.check('--stock', '51.2', '--check', '2')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('unresolved patch target item.menu for _needsScrollbar', result.stdout)
        self.assertIn('unresolved patch target Main.overview for hide', result.stdout)
        window.write_text('// stock: ui/popupMenu.js PopupSubMenu\n' + window.read_text())
        imports, assignment = swipe.read_text().splitlines()
        swipe.write_text(f'{imports}\n// stock: ui/overview.js Overview\n{assignment}\n')
        annotated = self.check('--stock', '51.2', '--check', '2')
        self.assertEqual(annotated.returncode, 0, annotated.stdout + annotated.stderr)
        self.stock('51.2', 'ui/popupMenu.js', 'export class PopupSubMenu {}')
        self.stock('51.2', 'ui/overview.js', 'export class Overview {}')
        missing = self.check('--stock', '51.2', '--check', '2')
        self.assertEqual(missing.returncode, 1, missing.stderr)
        self.assertIn('PopupSubMenu._needsScrollbar is missing', missing.stdout)
        self.assertIn('Overview.hide is missing', missing.stdout)

    def test_patch_in_dynamically_reached_module(self):
        self.stock('50.7', 'gdm/authPrompt.js', 'export class AuthPrompt {}')
        self.write('extension.js', "import './lib/bouncer.js';\n")
        gate = self.write('lib/bouncer.js', f"import {{AuthPrompt}} from '{RESOURCE}gdm/authPrompt.js';\n"
                          "if (AuthPrompt.prototype.updateEntry) await import('./bouncerFingerprint.js');\n")
        self.write('lib/bouncerFingerprint.js', f"""\
            import {{AuthServices}} from '{RESOURCE}gdm/authServices.js';
            injection.overrideMethod(AuthServices.prototype, '_onVerificationComplete', () => {{}});
            """)
        delayed = self.check('--stock', '50.7', '--check', '2')
        self.assertEqual(delayed.returncode, 0, delayed.stdout + delayed.stderr)
        warning = 'lib/bouncerFingerprint.js:2: no stock module for patch AuthServices._onVerificationComplete'
        self.assertIn(f'WARN {warning}', delayed.stdout)
        selected = self.check('--stock', '50.7', '--check', '2', 'lib/bouncerFingerprint.js')
        self.assertEqual(selected.returncode, 0, selected.stdout + selected.stderr)
        self.assertIn(f'WARN {warning}', selected.stdout)
        gate.write_text(gate.read_text() + "import './bouncerFingerprint.js';\n")
        direct = self.check('--stock', '50.7', '--check', '2')
        self.assertEqual(direct.returncode, 1, direct.stderr)
        self.assertIn(f'ERROR {warning}', direct.stdout)

    def test_window_menu_drag_and_quick_settings_instance_overrides(self):
        for feature, assignment, module, cls in (
                ('windowMenu', 'menu.destroy', 'ui/windowMenu.js', 'WindowMenu'),
                ('desksOverview', 'draggable._updateCursor', 'ui/dnd.js', '_Draggable'),
                ('qsDetails', 'layout._getRows', 'ui/quickSettings.js', 'QuickSettingsLayout'),
                ('qsDetails', 'layout._getRowHeight', 'ui/quickSettings.js', 'QuickSettingsLayout'),
                ('qsDetails', 'menu._setDimmed', 'ui/quickSettings.js', 'QuickSettingsMenu')):
            with self.subTest(assignment=assignment):
                target, member = assignment.split('.')
                file = f'features/{feature}.js'
                source = self.write(file, f'{assignment} = (item) => item;\n')
                self.stock('51.2', module, f'export class {cls} {{ {member}() {{}} }}')
                unannotated = self.check('--stock', '51.2', '--check', '2', file)
                self.assertIn(f'unresolved patch target {target} for {member}', unannotated.stdout)
                source.write_text(f'// stock: {module} {cls}\n' + source.read_text())
                clean = self.check('--stock', '51.2', '--check', '2', file)
                self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)
                self.stock('51.2', module, f'export class {cls} {{}}')
                missing = self.check('--stock', '51.2', '--check', '2', file)
                self.assertIn(f'{cls}.{member} is missing', missing.stdout)

    def test_audited_instance_override_inventory(self):
        assignments = (
            ('features/desksOverview.js', 'card.set_scale', 'ui/workspace.js', 'Workspace'),
            ('features/desksOverview.js', 'display.prepareToEnterOverview', 'ui/workspacesView.js', 'WorkspacesDisplay'),
            ('features/fullscreenFront.js', 'display.get_monitor_in_fullscreen', 'gi://Meta', 'Display'),
            ('features/keyboardMenu.js', 'item.setOrnament', 'ui/popupMenu.js', 'PopupBaseMenuItem'),
            ('features/notificationBanner.js', 'bin.ease', 'gi://Clutter', 'Actor'),
            ('features/notifications.js', 'pointer._reposition', 'ui/boxpointer.js', 'BoxPointer'),
            ('features/osd.js', 'this.slider._moveHandle', 'ui/slider.js', 'Slider'),
            ('features/phone/notifications.js', 'notification.activate', 'ui/messageTray.js', 'Notification'),
            ('features/qsDetails.js', 'menu.open', 'ui/quickSettings.js', 'QuickToggleMenu'),
            ('features/qsDetails.js', 'menu.close', 'ui/quickSettings.js', 'QuickToggleMenu'),
            ('features/qsDetails.js', 'menu._setSettingsVisibility', 'ui/quickSettings.js', 'QuickToggleMenu'),
            ('features/qsDetails.js', 'menu._updateSeparatorVisibility', 'ui/quickSettings.js', 'QuickToggleMenu'),
            ('features/qsDetails.js', 'page.item._syncVisibility', 'ui/status/backgroundApps.js', 'BackgroundAppsToggle'),
            ('features/qsDetails.js', 'source.moveMenuItem', 'ui/popupMenu.js', 'PopupMenuSection'),
            ('features/qsEdit.js', 'indicator._sync', 'ui/status/rfkill.js', 'Indicator'),
            ('features/statusIcons.js', 'pointer._reposition', 'ui/boxpointer.js', 'BoxPointer'),
            ('features/taskbar.js', 'this._overflowMenu._boxPointer._reposition', 'ui/boxpointer.js', 'BoxPointer'),
            ('features/windowTiling.js', 'this._preview.open', 'ui/windowManager.js', 'TilePreview'),
            ('features/windowTiling.js', 'this._preview.close', 'ui/windowManager.js', 'TilePreview'),
            ('lib/notificationMotion.js', 'item.ease', 'gi://Clutter', 'Actor'),
            ('lib/sessionCleanup.js', 'this._group.destroy', 'ui/layout.js', 'UiActor'),
            ('lib/shellSounds.js', 'prototype.play_from_file', 'gi://Meta', 'SoundPlayer'),
            ('lib/uiGroupStop.js', 'uiGroup.set_child_above_sibling', 'ui/layout.js', 'UiActor'),
            ('lib/widgets/calendar.js', 'source.requestRange', 'ui/calendar.js', 'DBusEventSource'),
            ('lib/windowResize.js', 'this._shellwm.completed_size_change', 'gi://Shell', 'WM'),
        )
        annotated, unannotated = defaultdict(list), defaultdict(list)
        members = defaultdict(lambda: defaultdict(set))
        for path, selector, module, cls in assignments:
            member = selector.rpartition('.')[2]
            code = f'{selector} = item => {{ state.callback = item; }};\n'
            if selector == 'display.prepareToEnterOverview':
                code = "this._patch(display, 'prepareToEnterOverview', () => () => {});\n"
            annotated[path].append(f'// stock: {module} {cls}\n{code}')
            unannotated[path].append(code)
            if not module.startswith('gi://'):
                members[module][cls].add(member)
        # The two taskbar pointers share a stock member but have separate overrides.
        annotated['features/taskbar.js'].insert(0, '// stock: ui/boxpointer.js BoxPointer\n'
                                                  'pointer._reposition = () => {};\n')
        trace = 'features/quickSettings.js'
        annotated[trace].append("""\
            for (const method of ['open', 'close'])
                // stock: ui/quickSettings.js QuickToggleMenu
                trace.hook(page.menu, method, 'page');
            // stock: ui/quickSettings.js QuickSettingsMenu
            trace.hook(qs, 'open', 'qs.open');
            // stock: ui/quickSettings.js QuickSettingsMenu
            trace.hook(qs, 'close', 'qs.close');
            """)
        # Put the two direct QS details overrides for each method in one file.
        annotated['features/qsDetails.js'].extend(annotated['features/qsDetails.js'][:2])
        members['ui/quickSettings.js']['QuickSettingsMenu'].update(('open', 'close'))
        for module, classes in members.items():
            for version in ('51.1', '51.2'):
                stock = []
                if module == 'ui/layout.js':
                    stock.append("import Clutter from 'gi://Clutter';")
                for cls, names in classes.items():
                    parent = ' extends Clutter.Actor' if cls == 'UiActor' else ''
                    body = ' '.join(f'{name}() {{ return {version}; }}' for name in sorted(names))
                    stock.append(f'export class {cls}{parent} {{ {body} }}')
                self.stock(version, module, '\n'.join(stock))
        for version in ('51.1', '51.2'):
            self.stock(version, 'ui/environment.js', f'Clutter.Actor.prototype.ease = () => {version};')
        for path, snippets in unannotated.items():
            self.write(path, ''.join(snippets))
        result = self.check('--stock', '51.1', '--check', '2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        for path, selector, _, _ in assignments:
            target, _, member = selector.rpartition('.')
            self.assertRegex(result.stdout, rf'{re.escape(path)}:\d+: unresolved patch target '
                                            rf'{re.escape(target)} for {re.escape(member)}\b')

        for path, snippets in annotated.items():
            self.write(path, ''.join(snippets))
        clean = self.check('--stock', '51.1', '--verbose')
        self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)
        for msg in ('Display.get_monitor_in_fullscreen', 'WM.completed_size_change'):
            self.assertIn(msg, clean.stdout)
        changes = self.check('--diff', '51.1', '51.2')
        self.assertEqual(changes.returncode, 0, changes.stdout + changes.stderr)
        for path, selector, module, cls in assignments:
            if module == 'gi://Clutter' or not module.startswith('gi://'):
                self.assertRegex(changes.stdout, rf'{re.escape(path)}:\d+: member changed: '
                                                rf'{cls}\.{re.escape(selector.rpartition(".")[2])}\b')
        self.assertEqual(len(re.findall(r'features/taskbar.js:\d+: member changed: BoxPointer._reposition',
                                       changes.stdout)), 2, changes.stdout)
        for cls in ('QuickToggleMenu', 'QuickSettingsMenu'):
            for method in ('open', 'close'):
                self.assertRegex(changes.stdout, rf'features/quickSettings.js:\d+: member changed: {cls}\.{method}\b')
        self.stock('51.2', 'ui/status/rfkill.js', 'export class Indicator { _syncRenamed() {} }')
        result = self.check('--stock', '51.2', '--check', '2', 'features/qsEdit.js')
        self.assertIn('Indicator._sync is missing', result.stdout)
        changes = self.check('--diff', '51.1', '51.2', 'features/qsEdit.js')
        self.assertIn('member removed: Indicator._sync', changes.stdout)

    def test_native_members_are_listed(self):
        self.stock('51.2', 'ui/test.js', """\
            import St from 'gi://St';
            export class Test extends St.Widget {
                get _user() { return null; }
                Close() {}
            }
            """)
        self.write('lib/sessionExit.js', """\
            // stock: ui/test.js Test
            this._patch(dialog, 'Close', function () {});
            // stock: ui/test.js Test
            this._patch(dialog, 'show', function () {});
            """)
        # A fixture without a list only counts them.
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Unchecked GI members: 1', result.stdout)
        self.write('tools/stock-check/native.txt', """\
            # comment
            lib/sessionExit.js Test.show gi://St
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('native entry', result.stdout)
        # A renamed public member looks like a native one and has to fail, and so does a native one nobody listed.
        self.write('lib/sessionExit.js', """\
            // stock: ui/test.js Test
            this._patch(dialog, 'Closed', function () {});
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('ERROR lib/sessionExit.js:2: Test.Closed is neither in the Shell nor in native.txt', result.stdout)
        self.assertIn('WARN native.txt:2: unused native entry lib/sessionExit.js Test.show gi://St', result.stdout)
        # The session exit's _patch takes the replacement itself.
        self.write('tools/stock-check/native.txt', '')
        self.write('lib/sessionExit.js', """\
            // stock: ui/test.js Test
            this._patch(dialog, 'Close', function () { this._user = null; });
            """)
        result = self.check('--stock', '51.2')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('lib/sessionExit.js:2', result.stdout)
        self.assertIn('_user', result.stdout)

    def test_the_checkout_lists_its_native_members(self):
        self.assertTrue((TOOLS / 'native.txt').read_text().strip())

    def test_recognizable_instance_override_requires_inventory_entry(self):
        for version in ('51.1', '51.2'):
            self.stock(version, 'ui/main.js', 'export let overview;')
            self.stock(version, 'ui/overview.js', 'export class Overview { hide() {} }')
            self.stock(version, 'ui/messageTray.js', 'export class Notification { activate() {} }')
        code = f"""\
            import * as Main from '{RESOURCE}ui/main.js';
            import {{Notification}} from '{RESOURCE}ui/messageTray.js';
            const overview = Main.overview;
            const note = new Notification();
            const activate = function () {{}};
            overview.hide = () => {{}};
            note['activate'] = activate;
            note._andromedaCallback = () => {{}};
            """
        source = self.write('extension.js', code)
        for args in (('--stock', '51.2', '--check', '2'), ('--diff', '51.1', '51.2')):
            result = self.check(*args)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            for selector in ('overview.hide', 'note.activate'):
                self.assertIn(f'instance override {selector} is outside the inventory', result.stdout)
        source.write_text(source.read_text().replace('overview.hide =', '// stock: ui/overview.js Overview\noverview.hide =')
                          .replace("note['activate'] =", "// stock: ui/messageTray.js Notification\nnote['activate'] ="))
        clean = self.check('--stock', '51.2')
        self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)

    def test_diff(self):
        self.stock('51.1', 'ui/test.js', """\
            export class Test {
                constructor() { this.x = 1; }
                patched() { return 1; }
                stable() { return 'a b'; }
                removed() {}
                caller() { return this.patched(); }
            }
            """)
        self.stock('51.2', 'ui/test.js', """\
            export class Test {
                constructor() { this.x = 2; }
                patched() { return 2; }
                stable() { /* text change only */ return 'a b'; }
                caller() { return 1 + this.patched(); }
            }
            """)
        self.write('extension.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            for (const method of ['patched', 'stable', 'removed']) {{
                manager.overrideMethod(Test.prototype, method, () => function () {{}});
            }}
            """)
        result = self.check('--diff', '51.1', '51.2')
        self.assertEqual(result.returncode, 0, result.stderr)
        for message in ('member changed: Test.patched', 'caller changed: Test.caller',
                        'class changed: Test constructor', 'member removed: Test.removed',
                        'Changed patched stock functions: 2'):
            self.assertIn(message, result.stdout)
        self.assertNotIn('stable', result.stdout)
        unchanged = self.check('--diff', '51.2', '51.2')
        self.assertEqual(unchanged.returncode, 0, unchanged.stderr)
        self.assertIn('Changed patched stock functions: 0', unchanged.stdout)

    def test_diff_resolves_fallback_members_and_callers(self):
        for tree, body in {
            '51.2': '''_checkHoveredMenu() {} _onMenuSourceEnter() { return 1; }
                       caller() { return this._checkHoveredMenu(); }
                       inactive() { return this._onMenuSourceEnter(); }
                       always() { return this._onMenuSourceEnter(); }''',
            '51.1': '''_checkHoveredMenu() {} _onMenuSourceEnter() { return 2; }
                       caller() { return this._checkHoveredMenu(); }
                       inactive() { return 1 + this._onMenuSourceEnter(); }
                       always() { return this._onMenuSourceEnter(); }''',
            '50.7': '''_onMenuSourceEnter() { return 3; }
                       caller() { return this._onMenuSourceEnter(); }
                       always() { /* format only */ return this._onMenuSourceEnter(); }''',
            '50.1': '',
        }.items():
            self.stock(tree, 'ui/popupMenu.js', f'export class PopupMenuManager {{ {body} }}')
        prototype = 'PopupMenu.PopupMenuManager.prototype'
        for receiver, tested, alias in (('manager', 'manager', ''),
                                        ('proto', 'proto', 'Object.getPrototypeOf(manager)'),
                                        ('proto', prototype, prototype)):
            with self.subTest(receiver=receiver, tested=tested):
                source = self.write('features/pressedPill.js', f"""\
                    const method = typeof {tested}._checkHoveredMenu === 'function'
                        ? '_checkHoveredMenu' : '_onMenuSourceEnter';
                    // stock: ui/popupMenu.js PopupMenuManager
                    injection.overrideMethod({receiver}, method, () => function () {{}});
                    """)
                if receiver == 'proto':
                    source.write_text(f"import * as PopupMenu from '{RESOURCE}ui/popupMenu.js';\n"
                                      f'const proto = {alias};\n' + source.read_text())
                for tree in ('51.2', '50.7'):
                    result = self.check('--stock', tree, '--check', '2')
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                inactive = self.check('--diff', '51.1', '51.2')
                self.assertIn('Changed patched stock functions: 0', inactive.stdout)
                for tree in ('50.7', '50.1'):
                    result = self.check('--diff', '51.2', tree)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn('member removed: PopupMenuManager._checkHoveredMenu', result.stdout)
                    self.assertIn('caller changed: PopupMenuManager.caller mentions PopupMenuManager._checkHoveredMenu',
                                  result.stdout)
                    self.assertNotIn('member added: PopupMenuManager._onMenuSourceEnter', result.stdout)
                    if tree == '50.7':
                        self.assertIn('switches to PopupMenuManager._onMenuSourceEnter', result.stdout)
                        self.assertIn('PopupMenuManager._checkHoveredMenu, PopupMenuManager._onMenuSourceEnter',
                                      result.stdout)
                        self.assertNotIn('caller changed: PopupMenuManager.always', result.stdout)

    def test_shell_easing_methods_on_gi_prototypes(self):
        for version in ('51.1', '51.2'):
            self.stock(version, 'ui/overviewControls.js', """\
                import St from 'gi://St';
                export class OverviewAdjustment extends St.Adjustment {}
                """)
        environment = """\
            Clutter.Actor.prototype.easeAsync = async function () {};
            St.Adjustment.prototype.ease = function () {};
            St.Adjustment.prototype.easeAsync = async function () {};
            """
        self.stock('51.1', 'ui/environment.js', environment)
        self.stock('51.2', 'ui/environment.js', environment.replace('.ease', '.renamedEase'))
        self.write('lib/desktopStartup.js', """\
            // stock: gi://Clutter Actor
            this._patch(actor, 'easeAsync', () => function () {});
            """)
        self.write('features/desksOverview.js', """\
            // stock: gi://St Adjustment
            this._patch(scroll, 'ease', () => function () {});
            // stock: ui/overviewControls.js OverviewAdjustment
            this._patch(adjustment, 'ease', () => function () {});
            // stock: ui/overviewControls.js OverviewAdjustment
            this._patch(adjustment, 'easeAsync', () => function () {});
            """)
        clean = self.check('--stock', '51.1', '--check', '2')
        self.assertEqual(clean.returncode, 0, clean.stdout + clean.stderr)
        self.assertIn('Unchecked GI members: 0', clean.stdout)
        missing = self.check('--stock', '51.2', '--check', '2')
        self.assertEqual(missing.returncode, 1, missing.stdout + missing.stderr)
        changes = self.check('--diff', '51.1', '51.2')
        self.assertEqual(changes.returncode, 0, changes.stdout + changes.stderr)
        for member in ('Actor.easeAsync', 'Adjustment.ease', 'OverviewAdjustment.ease', 'OverviewAdjustment.easeAsync'):
            self.assertIn(f': {member} is missing (ui/environment.js)', missing.stdout)
            self.assertIn(f'member removed: {member} (ui/environment.js)', changes.stdout)

    def test_fedora_listing(self):
        fixture = """\
            <a href="../">Parent Directory</a>
            <a href="12.fc45/">12.fc45</a>
            <a href="1.eln160,draft_3163657/">Draft</a>
            <a href="1.fc46/">Fedora 46</a>
            <a href="2.fc46/">Fedora 46 rebuild</a>
            <a href="8.fc99.test/">Test</a>
            """
        release = self.command(sys.executable, '-I', TOOLS / 'fedora-release.py', input=fixture)
        self.assertEqual(release.returncode, 0, release.stderr)
        self.assertEqual(release.stdout.strip(), '2.fc46')
        invalid = self.command(sys.executable, '-I', TOOLS / 'fedora-release.py', input='<a href="1.eln160/">eln</a>')
        self.assertEqual(invalid.returncode, 1)

    def test_login_probe_uses_the_checkout_lane(self):
        wrapper = self.root / 'checkout/tools/stock-check/login-probe.py'
        wrapper.parent.mkdir(parents=True)
        shutil.copyfile(TOOLS / 'login-probe.py', wrapper)
        self.write('checkout/tools/probe/coverage.json', '{"areas":{"login":{"steps":["greeter","bouncer"]}}}')
        self.write('checkout/tools/probe/probe_lanes.py', """\
            import fcntl
            from pathlib import Path

            LOCK = Path(__file__).with_name('primary.lock')
            flock = fcntl.flock

            def trace_lock(file, flags):
                if flags == fcntl.LOCK_EX:
                    assert Path(file.name) == LOCK
                    print('locking slot 1', flush=True)
                return flock(file, flags)

            fcntl.flock = trace_lock

            class ProbeInterrupted(Exception):
                pass

            class Interrupt:
                def handle(self, signum, frame):
                    raise ProbeInterrupted(signum)

            interrupt = Interrupt()

            def available_memory():
                with LOCK.open('a') as first:
                    try:
                        fcntl.flock(first, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        return int(LOCK.with_name('memory').read_text())
                raise AssertionError('memory read before acquiring slot 1')

            def lane_message(lane, message):
                assert lane == 's1'

            def run_probe(lane, mode, steps, path):
                assert (lane, mode, steps) == ('s1', 'gdm', ['greeter', 'bouncer'])
                assert available_memory() == 1048576 and path.name == 'gdm'
                path.mkdir()
                return True, set(), {'bouncer'}

            def report(lane, failures, skipped):
                assert lane == 's1' and not failures and skipped == {'bouncer'}
            """)
        memory = self.write('checkout/tools/probe/memory', '1048576')
        result = self.command(sys.executable, '-I', wrapper, self.root / 'fresh')
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertTrue((self.root / 'fresh/gdm').is_dir())
        with memory.with_name('primary.lock').open('a') as first:
            fcntl.flock(first, fcntl.LOCK_EX)
            with subprocess.Popen([sys.executable, '-I', wrapper, self.root / 'low'], text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE) as low:
                try:
                    self.assertTrue(select([low.stdout], [], [], 5)[0], 'runner did not reach the slot lock')
                    self.assertEqual(low.stdout.readline().strip(), 'locking slot 1')
                    memory.write_text('1048575')
                    fcntl.flock(first, fcntl.LOCK_UN)
                    out, err = low.communicate(timeout=5)
                finally:
                    if low.poll() is None:
                        low.kill()
                self.assertEqual(low.returncode, 3, out + err)
        self.assertFalse((self.root / 'low').exists())
        self.assertFalse(memory.with_name('primary.lock.2').exists())

    def test_extract_and_watch(self):
        tools = self.root / 'checkout/tools/stock-check'
        shutil.copytree(TOOLS, tools)
        self.write('checkout/extension.js', '// Fixture checkout\n')
        watch = self.root / 'watch dir'
        watch.mkdir()
        resource = self.write('org/gnome/shell/ui/test.js', 'export class Test {}\n')
        manifest = self.write('resources.xml', f"""\
            <gresources><gresource prefix="/">
            <file>{resource.relative_to(self.root)}</file>
            </gresource></gresources>
            """)
        library = watch / 'libshell-fixture.so'
        built = self.command('glib-compile-resources', '--sourcedir', self.root, '--target', library, manifest)
        self.assertEqual(built.returncode, 0, built.stderr)

        for name, script in {
            'gnome-shell': 'printf "GNOME Shell 51.2\\n"\n',
            'systemctl': 'printf "%s\\n" "$*" >> "$TEST_SYSTEMCTL"\n',
            'systemd-run': 'while [ "$1" != -- ]; do shift; done\nshift\n'
                           'if [ -n "$TEST_NOTIFY_COMMAND" ]; then\n'
                           '    printf "%s\\0" "$@" > "$TEST_NOTIFY_COMMAND"\n    exit 0\nfi\nexec "$@"\n',
            'notify-send': 'printf "%s\\n" "$@" >> "$TEST_NOTIFY"\n'
                           'if [ -n "$TEST_NOTIFY_FAIL" ]; then exit 1; fi\nprintf "7\\n"\n'
                           # The stamp must exist while the notification is still open.
                           'if [ -n "$TEST_STAMP" ]; then sleep 0.3; cat "$TEST_STAMP" >> "$TEST_STAMP_SEEN"; fi\n'
                           'printf "default\\n"\n',
            'xdg-open': 'printf "%s\\n" "$1" >> "$TEST_OPEN"\n',
        }.items():
            self.write(f'bin/{name}', '#!/bin/sh\n' + script).chmod(0o755)
        env = dict(os.environ, PATH=f'{self.root}/bin:{os.environ["PATH"]}',
                   XDG_CONFIG_HOME=str(self.root / 'config'), ANDROMEDA_STOCK_CACHE=str(self.cache),
                   ANDROMEDA_STOCK_WATCH_DIR=str(watch), ANDROMEDA_STOCK_SETTLE_SECONDS='0',
                   TEST_SYSTEMCTL=str(self.root / 'systemctl.log'), TEST_NOTIFY=str(self.root / 'notify.log'),
                   TEST_OPEN=str(self.root / 'open.log'))
        extract = self.command(tools / 'extract.sh', '--from', library, '--name', '51.1-fedora', env=env)
        self.assertEqual(extract.returncode, 0, extract.stderr)
        self.assertEqual((self.cache / '51.1-fedora/ui/test.js').read_text(), resource.read_text())
        bad = self.command(tools / 'extract.sh', '--from', manifest, '--name', '51.0', env=env)
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(list(self.cache.glob('.extract.*')), [])

        installed = self.command(tools / 'install-watch.sh', env=env)
        self.assertEqual(installed.returncode, 0, installed.stderr)
        units = self.root / 'config/systemd/user'
        self.assertIn(f'PathChanged={watch}', (units / 'andromeda-stock-check.path').read_text())
        self.assertIn(f'ANDROMEDA_STOCK_WATCH_DIR={watch}', (units / 'andromeda-stock-check.service').read_text())
        library.touch()
        result = self.command(tools / 'run.sh', '--watch', env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = self.cache / 'report-51.2.txt'
        self.assertEqual(result.stdout.strip(), str(report))
        self.assertIn('Stock trees: 51.1-fedora, 51.2', report.read_text())
        note = (self.root / 'notify.log').read_text()
        self.assertIn("GNOME Shell 51.2 is compatible with Andromeda's stock patches.", note)
        self.assertEqual((self.root / 'open.log').read_text().strip(), str(report))
        library.touch()
        again = self.command(tools / 'run.sh', '--watch', env=env)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(again.stdout, '')
        self.assertEqual((self.root / 'notify.log').read_text(), note)
        self.write('checkout/extension.js', f"""\
            import {{Test}} from '{RESOURCE}ui/test.js';
            injection.overrideMethod(Test.prototype, 'patch', () => function () {{}});
            """)
        self.stock('51.2', 'ui/test.js', 'export class Test { patch() {} }')
        self.stock('51.3', 'ui/test.js', 'export class Test {}')
        self.write('bin/gnome-shell', '#!/bin/sh\nprintf "GNOME Shell 51.3\\n"\n').chmod(0o755)
        stamp = self.cache / 'checked'
        pending = self.root / 'notify-command'
        deferred = dict(env, TEST_NOTIFY_COMMAND=str(pending))
        update = self.command(tools / 'run.sh', '--watch', env=deferred)
        self.assertEqual(update.returncode, 0, update.stderr)
        self.assertEqual(stamp.read_text(), '51.2\n')
        command = pending.read_text().rstrip('\0').split('\0')
        refused = self.command(*command, env=dict(env, TEST_NOTIFY_FAIL='1'))
        self.assertEqual(refused.returncode, 1, refused.stderr)
        self.assertEqual(stamp.read_text(), '51.2\n')
        self.assertEqual((self.root / 'open.log').read_text().strip(), str(report))
        seen = self.root / 'stamp-seen'
        retried = self.command(tools / 'run.sh', '--watch', env=dict(env, TEST_STAMP=str(stamp), TEST_STAMP_SEEN=str(seen)))
        self.assertEqual(seen.read_text(), '51.3\n')
        self.assertEqual(retried.returncode, 0, retried.stderr)
        self.assertEqual(stamp.read_text(), '51.3\n')
        self.assertEqual((self.root / 'open.log').read_text().splitlines()[-1], str(self.cache / 'report-51.3.txt'))
        self.assertIn("GNOME Shell 51.3 breaks 1 of Andromeda's stock patches.", (self.root / 'notify.log').read_text())
        self.assertIn("1 patched stock functions changed in GNOME Shell 51.3.", (self.root / 'notify.log').read_text())

        removed = self.command(tools / 'install-watch.sh', '--remove', env=env)
        self.assertEqual(removed.returncode, 0, removed.stderr)
        self.assertEqual(list(units.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
