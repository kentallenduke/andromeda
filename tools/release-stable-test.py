"""Exercise stable releases against local, temporary bare repositories."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


TOOLS = Path(__file__).resolve().parent
SCRIPT = TOOLS / "release-stable.sh"
MESSAGE = "1.0 Beta 7.2: Extend the fixture"
IDENTITY = "Kent Duke <10662332+kentallenduke@users.noreply.github.com>"


class ReleaseStableTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="andromeda-release-")))
        self.checkout = self.root / "source"
        self.private = self.root / "private.git"
        self.public = self.root / "public.git"
        self.env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(("GIT_", "RELEASE_STABLE_"))
        } | {
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ALLOW_PROTOCOL": "file",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.invalid",
            "RELEASE_STABLE_TESTING": "1",
            "RELEASE_STABLE_TEST_ORIGIN": str(self.private),
            "RELEASE_STABLE_TEST_PUBLIC": str(self.public),
        }
        self.env["ANDROMEDA_TEST_REAL_GIT"] = shutil.which("git")
        self.env["ANDROMEDA_TEST_GIT_ROOT"] = str(self.root)
        wrapper = self.root / "git"
        shutil.copy2(TOOLS / "release-git-fixture.py", wrapper)
        wrapper.chmod(0o700)
        self.env["PATH"] = f"{self.root}:{self.env['PATH']}"
        self.git("init", "-q", "--bare", str(self.private), cwd=self.root)
        self.git("init", "-q", "--bare", str(self.public), cwd=self.root)
        self.git("init", "-q", "-b", "master", str(self.checkout), cwd=self.root)
        self.git("remote", "add", "origin", str(self.public))
        tools = self.checkout / "tools"
        tools.mkdir()
        shutil.copy2(TOOLS / "check-public.sh", tools)
        (self.checkout / ".gitignore").write_text("vendor/\n")
        (self.checkout / "tracked.txt").write_text("Initial release\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Initial private commit")
        self.old = self.git("commit-tree", "HEAD^{tree}", "-m", "Initial public release")
        self.git("--git-dir", self.public, "fetch", "-q", self.checkout, f"{self.old}:refs/heads/stable")
        (self.checkout / "tracked.txt").write_text("Next version\n")
        self.git("commit", "-qam", "Update the existing file")
        vendor = self.checkout / "vendor"
        vendor.mkdir()
        (vendor / "asset.txt").write_text("Vendored content\n")
        self.git("add", "-f", "vendor/asset.txt")
        self.git("commit", "-qm", "Add the vendored file")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")

    def git(self, *args, cwd=None):
        return subprocess.run(
            ["git", *args], cwd=cwd or self.checkout, env=self.env,
            capture_output=True, text=True, check=True,
        ).stdout.strip()

    def tip(self):
        return self.git("rev-parse", "refs/heads/stable", cwd=self.public)

    def advance_public(self):
        new = self.git("commit-tree", f"{self.old}^{{tree}}", "-p", self.old,
                       "-m", "Advance public stable", cwd=self.public)
        self.git("update-ref", "refs/heads/stable", new, self.old, cwd=self.public)
        return new

    def release(self, *flags, check=True):
        result = subprocess.run(
            [SCRIPT, *flags, MESSAGE], cwd=self.checkout / "tools", env=self.env,
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=15,
        )
        if check:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def assert_refused(self, message):
        result = self.release("--yes", check=False)
        self.assertIn(message, result.stdout + result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_refuses_dirty_checkout(self):
        (self.checkout / "untracked").touch()
        self.assert_refused("Commit or stash your changes first.")

    def test_refuses_other_branch(self):
        self.git("switch", "-qc", "topic")
        self.assert_refused("Check out master first.")

    def test_refuses_unpublished_master(self):
        self.git("commit", "-qm", "Unpublished change", "--allow-empty")
        self.assert_refused("Push master to the Dev repository first.")

    def test_refuses_public_check_hit(self):
        marker = "~" + "/ct/fixture"
        (self.checkout / "tracked.txt").write_text(f"{marker}\n")
        self.git("commit", "-qam", "Add a private path")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")
        self.assert_refused(f"tracked.txt:1:{marker}")

    def test_refuses_public_check_hit_missing_from_checkout(self):
        marker = "~" + "/ct/fixture"
        blocked = self.checkout / "blocked.txt"
        blocked.write_text(f"{marker}\n")
        self.git("add", blocked.name)
        self.git("commit", "-qm", "Track a private path")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")
        self.git("update-index", "--skip-worktree", blocked.name)
        blocked.unlink()
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assert_refused(f"{blocked.name}:1:{marker}")

    def test_refuses_same_tree(self):
        tree = self.git("rev-parse", f"{self.old}^{{tree}}")
        snapshot = self.git("commit-tree", tree, "-p", "HEAD", "-m", "Restore the public tree")
        self.git("reset", "-q", "--hard", snapshot)
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")
        self.assert_refused("Public stable already has this tree.")

    def test_test_remotes_must_be_absolute_paths(self):
        for key in ("RELEASE_STABLE_TEST_ORIGIN", "RELEASE_STABLE_TEST_PUBLIC"):
            with self.subTest(key=key):
                absolute = self.env[key]
                self.env[key] = Path(absolute).as_uri()
                try:
                    self.assert_refused("Test remotes must be absolute paths.")
                finally:
                    self.env[key] = absolute

    def test_rejects_rewritten_public_push_url(self):
        self.git("config", f"url.{self.private}.pushInsteadOf", str(self.public))
        self.assert_refused("Git rewrites the public repository URL.")

    def test_dry_run_prints_the_release_without_pushing(self):
        result = self.release("--dry-run", "--yes")
        self.assertRegex(result.stdout, r"Release commit: [0-9a-f]+\n")
        self.assertIn("vendor/asset.txt", result.stdout)
        self.assertNotIn("Public stable:", result.stdout)
        self.assertEqual(self.tip(), self.old)

    def test_fetches_the_latest_stable_branch(self):
        parent = self.advance_public()
        self.release("--yes")
        self.assertEqual(self.git("show", "-s", "--format=%P", self.tip(), cwd=self.public), parent)

    def test_push_refuses_a_rewound_public_branch(self):
        self.advance_public()
        self.env["ANDROMEDA_TEST_REWIND"] = self.old

        result = self.release("--yes", check=False)
        self.assertEqual(self.tip(), self.old)
        self.assertIn("(stale info)", result.stderr)
        self.assertNotIn("Public stable:", result.stdout)

    def test_yes_releases_one_commit_with_masters_tree(self):
        master = self.git("rev-parse", "HEAD")
        result = self.release("--yes")
        new = self.tip()
        self.assertIn(f"Public stable: {new}", result.stdout)
        self.assertEqual(self.git("rev-list", f"{self.old}..{new}", cwd=self.public), new)
        self.assertEqual(self.git("show", "-s", "--format=%P", new, cwd=self.public), self.old)
        self.assertEqual(self.git("rev-parse", f"{new}^{{tree}}", cwd=self.public),
                         self.git("rev-parse", "HEAD^{tree}"))
        self.assertEqual(self.git("show", f"{new}:vendor/asset.txt", cwd=self.public), "Vendored content")
        self.assertEqual(self.git("show", "-s", "--format=%an <%ae>%n%cn <%ce>%n%B", new, cwd=self.public),
                         f"{IDENTITY}\n{IDENTITY}\n{MESSAGE}")
        self.assertEqual(self.git("rev-parse", "HEAD"), master)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_version_name_renames_only_the_public_tree(self):
        (self.checkout / "metadata.json").write_text(
            '{\n  "version": 63,\n  "version-name": "nightly-12212026",\n  "uuid": "andromeda@kent"\n}\n')
        (self.checkout / "lib").mkdir()
        (self.checkout / "lib" / "whatsNew.js").write_text(
            "export const RELEASES = [\n" + "".join(f"    {{\n        version: '{name}',\n    }},\n" for name in
            ('nightly-12212026', 'nightly-12202026', 'nightly-12192026', 'nightly-12182026', 'nightly-12172026')) +
            "];\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Version 63")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")
        master_tree = self.git("rev-parse", "HEAD^{tree}")
        result = self.release("--yes", "--version-name", "Public Beta 1")
        new = self.tip()
        self.assertIn("Public version-name: Public Beta 1 (Dev: nightly-12212026)", result.stdout)
        self.assertIn('"version-name": "Public Beta 1"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        whats_new = self.git("show", f"{new}:lib/whatsNew.js", cwd=self.public)
        self.assertIn("version: 'Public Beta 1'", whats_new)
        self.assertIn("version: 'nightly-12202026'", whats_new)
        self.assertIn("version: 'nightly-12192026'", whats_new)
        self.assertNotIn("nightly-12182026", whats_new)
        self.assertEqual(whats_new.count("version: "), 3)
        self.assertIn("nightly-12172026", self.git("show", "HEAD:lib/whatsNew.js"))
        self.assertEqual(self.git("show", f"{new}:tracked.txt", cwd=self.public), "Next version")
        self.assertEqual(self.git("rev-parse", "HEAD^{tree}"), master_tree)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def _publish_public_beta(self, *, with_items=False):
        def entry(name, title=None):
            items = ""
            if with_items and title is not None:
                items = f"        items: [\n            {{\n                title: '{title}',\n            }},\n        ],\n"
            return f"    {{\n        version: '{name}',\n{items}    }},\n"

        (self.checkout / "metadata.json").write_text('{\n  "version": 63,\n  "version-name": "Public Beta 1"\n}\n')
        (self.checkout / "lib").mkdir()
        header = "export const RELEASES = [\n"
        entries = entry('Public Beta 1', 'Public item') + entry('nightly-12202026-4') + entry('nightly-12202026-3')
        (self.checkout / "lib" / "whatsNew.js").write_text(header + entries + entry('nightly-12202026-2') + "];\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Public Beta 1 tree")
        beta = self.git("commit-tree", "HEAD^{tree}", "-p", self.old, "-m", "Public Beta 1")
        self.git("--git-dir", self.public, "fetch", "-q", self.checkout, f"+{beta}:refs/heads/stable")
        (self.checkout / "metadata.json").write_text('{\n  "version": 64,\n  "version-name": "nightly-12222026"\n}\n')
        (self.checkout / "lib" / "whatsNew.js").write_text(
            header + entry('nightly-12222026', 'Dev item') + entry('nightly-12212026', 'Dev history') + "];\n")
        self.git("commit", "-qam", "Version 64")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")
        return header + entries + "];\n"

    def test_quiet_keeps_the_public_name_and_whats_new(self):
        published = self._publish_public_beta()
        self.release("--yes", "--quiet", "--version-name", "Public Beta 1")
        new = self.tip()
        self.assertIn('"version-name": "Public Beta 1"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        self.assertEqual(self.git("show", f"{new}:lib/whatsNew.js", cwd=self.public), published.rstrip("\n"))
        self.assertNotIn('nightly-12202026-2', published)
        self.assertIn("nightly-12222026", self.git("show", "HEAD:lib/whatsNew.js"))

    def test_quiet_add_items_puts_dev_items_first_in_the_public_entry(self):
        self._publish_public_beta()
        item = lambda title: f"            {{\n                title: '{title}',\n            }},\n"
        entry = lambda name, *titles: (f"    {{\n        version: '{name}',\n        items: [\n" + "".join(map(item, titles)) +
                                       "        ],\n    },\n")
        public = "export const RELEASES = [\n" + entry('Public Beta 1', 'Old one') + entry('nightly-12202026-4', 'Older') + "];\n"
        (self.checkout / "lib" / "whatsNew.js").write_text(public)
        (self.checkout / "metadata.json").write_text('{\n  "version": 63,\n  "version-name": "Public Beta 1"\n}\n')
        self.git("commit", "-qam", "Public items")
        beta = self.git("commit-tree", "HEAD^{tree}", "-p", self.tip(), "-m", "Public Beta 1 items")
        self.git("--git-dir", self.public, "fetch", "-q", self.checkout, f"+{beta}:refs/heads/stable")
        (self.checkout / "lib" / "whatsNew.js").write_text(
            "export const RELEASES = [\n" + entry('nightly-12222026', 'New A', 'New B') + entry('nightly-12212026', 'Dev only') + "];\n")
        (self.checkout / "metadata.json").write_text('{\n  "version": 64,\n  "version-name": "nightly-12222026"\n}\n')
        self.git("commit", "-qam", "Version 64 items")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")
        self.release("--yes", "--quiet", "--add-items", "--version-name", "Public Beta 1")
        whats_new = self.git("show", f"{self.tip()}:lib/whatsNew.js", cwd=self.public)
        self.assertLess(whats_new.index("New A"), whats_new.index("New B"))
        self.assertLess(whats_new.index("New B"), whats_new.index("Old one"))
        self.assertLess(whats_new.index("Old one"), whats_new.index("nightly-12202026-4"))
        self.assertNotIn("Dev only", whats_new)
        self.assertNotIn("nightly-12222026", whats_new)
        self.assertEqual(whats_new.count("version: "), 2)
        before = self.tip()
        result = self.release("--yes", "--quiet", "--add-items", "--version-name", "Public Beta 1", check=False)
        self.assertIn("already has this tree", result.stdout + result.stderr)
        self.assertEqual(self.tip(), before)

    def test_add_items_needs_quiet(self):
        self._publish_public_beta()
        result = self.release("--yes", "--add-items", "--version-name", "Public Beta 1", check=False)
        self.assertIn("--add-items only goes with --quiet", result.stderr)

    def test_quiet_refuses_a_new_public_name(self):
        self._publish_public_beta()
        before = self.tip()
        result = self.release("--yes", "--quiet", "--version-name", "Public Beta 2", check=False)
        self.assertIn("keeps the public name Public Beta 1", result.stderr)
        self.assertEqual(self.tip(), before)
        result = self.release("--yes", "--quiet", check=False)
        self.assertIn("needs the current --version-name", result.stderr)

    def test_quiet_rename_updates_the_public_name_and_catalog(self):
        published = self._publish_public_beta(with_items=True)
        master = self.git("rev-parse", "HEAD")
        self.release("--yes", "--quiet", "--rename-from", "Public Beta 1", "--version-name", "Public Beta")
        new = self.tip()
        self.assertIn('"version-name": "Public Beta"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        self.assertEqual(self.git("show", f"{new}:lib/whatsNew.js", cwd=self.public),
                         published.replace("version: 'Public Beta 1'", "version: 'Public Beta'").rstrip("\n"))
        self.assertEqual(self.git("rev-parse", "HEAD"), master)

    def test_quiet_rename_adds_dev_items_to_the_renamed_entry(self):
        self._publish_public_beta(with_items=True)
        flags = ("--yes", "--quiet", "--add-items", "--version-name", "Public Beta")
        rename = ("--rename-from", "Public Beta 1")
        self.release(*flags, *rename)
        new = self.tip()
        self.assertIn('"version-name": "Public Beta"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        whats_new = self.git("show", f"{new}:lib/whatsNew.js", cwd=self.public)
        self.assertLess(whats_new.index("version: 'Public Beta'"), whats_new.index("Dev item"))
        self.assertLess(whats_new.index("Dev item"), whats_new.index("Public item"))
        self.assertLess(whats_new.index("Public item"), whats_new.index("nightly-12202026-4"))
        self.assertNotIn("Public Beta 1", whats_new)
        self.assertNotIn("Dev history", whats_new)
        self.assertEqual(whats_new.count("Dev item"), 1)
        self.assertEqual(whats_new.count("version: "), 3)
        result = self.release(*flags, *rename, check=False)
        self.assertIn('current version-name is "Public Beta"', result.stderr)
        result = self.release(*flags, check=False)
        self.assertIn("already has this tree", result.stderr)
        self.assertEqual(self.tip(), new)

    def test_quiet_rename_refuses_a_wrong_public_name_before_reading_the_catalog(self):
        self._publish_public_beta()
        before = self.tip()
        result = self.release("--yes", "--quiet", "--rename-from", "Public Beta 2",
                              "--version-name", "Public Beta", check=False)
        self.assertIn('current version-name is "Public Beta 1"', result.stderr)
        self.assertNotIn("No Public Beta 2 in lib/whatsNew.js", result.stderr)
        self.assertNotIn("Release commit:", result.stdout)
        self.assertEqual(self.tip(), before)

    def test_rename_from_needs_quiet(self):
        result = self.release("--yes", "--rename-from", "Public Beta 1", "--version-name", "Public Beta", check=False)
        self.assertIn("--rename-from only goes with --quiet", result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_rename_from_refuses_quotes(self):
        result = self.release("--yes", "--quiet", "--rename-from", "Public Beta 1's",
                              "--version-name", "Public Beta", check=False)
        self.assertIn("--rename-from uses only letters", result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_refuses_a_catalog_the_worker_reads_differently(self):
        (self.checkout / "metadata.json").write_text('{\n  "version": 63,\n  "version-name": "nightly-12212026"\n}\n')
        (self.checkout / "lib").mkdir()
        entries = "".join(f"    {{\n        version: '{name}',\n    }}, // note\n" for name in
            ('nightly-12212026', 'nightly-12202026', 'nightly-12192026', 'nightly-12182026'))
        (self.checkout / "lib" / "whatsNew.js").write_text(f"export const RELEASES = [\n{entries}    {{\n        version: 'x',\n    }},\n];\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Version 63")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")
        result = self.release("--yes", "--version-name", "Public Beta 1", check=False)
        self.assertIn("reads lib/whatsNew.js differently", result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_refuses_a_nightly_public_build(self):
        (self.checkout / "metadata.json").write_text('{"version": 63, "version-name": "nightly-12212026"}\n')
        self.git("add", ".")
        self.git("commit", "-qm", "Version 63")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")
        result = self.release("--yes", check=False)
        self.assertIn("would be named nightly-12212026", result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_version_name_refuses_quotes(self):
        result = self.release("--yes", "--version-name", "Public Beta 1's", check=False)
        self.assertIn("uses only letters", result.stderr)

    def test_version_name_refuses_a_nightly_name(self):
        result = self.release("--yes", "--version-name", "nightly-12212026", check=False)
        self.assertIn("must not start with nightly-", result.stderr)
        self.assertEqual(self.tip(), self.old)


if __name__ == "__main__":
    unittest.main()
