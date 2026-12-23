"""Exercise stable releases against local, temporary bare repositories."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest


TOOLS = Path(__file__).resolve().parent
SCRIPT = TOOLS / "release-stable.sh"
MESSAGE = "1.0 Beta 7.2: Extend the fixture"
IDENTITY = "Kent Duke <10662332+kentallenduke@users.noreply.github.com>"
PARSE_RELEASES = runpy.run_path(str(TOOLS.parent / "helper/andromeda-update"))["parse_releases"]
CATALOG = "lib/whatsNew.js"
PUBLIC_NAME = "Public Beta 1"
DEV_NAME = "nightly-12232026"


def entry(name, day, *titles):
    return {"version": name, "date": f"December {day}, 2026", "items": [{"title": title} for title in titles]}


def catalog(entries):
    return f"export const RELEASES = {json.dumps(entries, indent=4)};\n"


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

    def _write_catalog(self, entries):
        path = self.checkout / CATALOG
        path.parent.mkdir(exist_ok=True)
        path.write_text(entries if isinstance(entries, str) else catalog(entries), encoding="utf-8")

    def _write_metadata(self, name, version):
        (self.checkout / "metadata.json").write_text(json.dumps({"version": version, "version-name": name}) + "\n")

    def _push_dev(self):
        self.git("add", ".")
        self.git("commit", "-qm", "Dev build")
        self.git("--git-dir", self.private, "fetch", "-q", self.checkout, "+HEAD:refs/heads/master")

    def _publish_public_beta(self, *, public=None, dev=None, version=63):
        if public is None:
            public = [entry(PUBLIC_NAME, 22, "Public item"), entry("nightly-12212026", 21, "Public history")]
        if dev is None:
            dev = [entry(DEV_NAME, 23, "Dev item"), entry("nightly-12222026", 22, "Dev from yesterday")]
        self._write_metadata(PUBLIC_NAME, 63)
        self._write_catalog(public)
        self.git("add", ".")
        self.git("commit", "-qm", "Public Beta 1 tree")
        parent = self.git("commit-tree", "HEAD^{tree}", "-p", self.old, "-m", "Public Beta 1")
        self.git("--git-dir", self.public, "fetch", "-q", self.checkout, f"+{parent}:refs/heads/stable")
        self._write_metadata(DEV_NAME, version)
        self._write_catalog(dev)
        self._push_dev()
        return public

    def _published_catalog(self):
        return PARSE_RELEASES(self.git("show", f"{self.tip()}:{CATALOG}", cwd=self.public))

    def test_non_quiet_adds_dev_items_to_the_public_tree(self):
        public = self._publish_public_beta(version=64, dev=[
            entry(DEV_NAME, 23, "New A"),
            entry("nightly-12232026-1", 23, "New B"),
            entry("nightly-12222026", 22, "On the cutoff"),
            entry("nightly-12212026", 21, "Dev only"),
        ])
        master_tree = self.git("rev-parse", "HEAD^{tree}")
        dev_catalog = self.git("show", f"HEAD:{CATALOG}")
        result = self.release("--yes", "--version-name", PUBLIC_NAME)
        new = self.tip()
        self.assertIn(f"Public version-name: {PUBLIC_NAME} (Dev: {DEV_NAME})", result.stdout)
        self.assertIn('"version-name": "Public Beta 1"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        self.assertEqual(self._published_catalog(), [
            entry(PUBLIC_NAME, 23, "New A", "New B"), entry(PUBLIC_NAME, 22, "On the cutoff", "Public item"), public[1],
        ])
        self.assertEqual(self.git("show", f"{new}:tracked.txt", cwd=self.public), "Next version")
        self.assertEqual(self.git("show", f"HEAD:{CATALOG}"), dev_catalog)
        self.assertEqual(self.git("rev-parse", "HEAD^{tree}"), master_tree)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_without_a_public_catalog_quiet_refuses_and_non_quiet_starts_one(self):
        self._write_metadata(DEV_NAME, 64)
        self._write_catalog([entry(DEV_NAME, day, f"Day {day}") for day in range(23, 15, -1)])
        self._push_dev()
        result = self.release("--yes", "--quiet", "--version-name", PUBLIC_NAME, check=False)
        self.assertIn(f"Public stable has no {CATALOG} to keep.", result.stderr)
        self.assertEqual(self.tip(), self.old)
        self.release("--yes", "--version-name", PUBLIC_NAME)
        self.assertEqual(self._published_catalog(), [entry(PUBLIC_NAME, day, f"Day {day}") for day in range(23, 16, -1)])

    def test_dev_only_items_are_reported_and_excluded(self):
        dev = entry(DEV_NAME, 23, "New public item")
        dev["items"].append({"title": "Held back", "channel": "dev"})
        public = self._publish_public_beta(dev=[dev], version=64)
        before = self.tip()
        flags = ("--yes", "--version-name", PUBLIC_NAME)
        message = "Dev only, not in public What's New: Held back"

        dry_run = self.release(*flags, "--dry-run")
        self.assertEqual((dry_run.stdout + dry_run.stderr).splitlines().count(message), 1)
        self.assertEqual(self.tip(), before)

        result = self.release(*flags)
        self.assertEqual((result.stdout + result.stderr).splitlines().count(message), 1)
        self.assertEqual(self._published_catalog(), [entry(PUBLIC_NAME, 23, "New public item"), *public])

    def test_quiet_keeps_the_public_name_and_whats_new(self):
        public = self._publish_public_beta()
        self.release("--yes", "--quiet", "--version-name", PUBLIC_NAME)
        self.assertIn('"version-name": "Public Beta 1"', self.git("show", f"{self.tip()}:metadata.json", cwd=self.public))
        self.assertEqual(self._published_catalog(), public)
        self.assertIn(DEV_NAME, self.git("show", f"HEAD:{CATALOG}"))

    def test_quiet_add_items_creates_a_day_from_only_the_newest_dev_entry(self):
        public = self._publish_public_beta(dev=[
            entry(DEV_NAME, 23, "New A", "New B", "Public history"),
            entry("nightly-12232026-1", 23, "Dev only"),
        ])
        flags = ("--yes", "--quiet", "--add-items", "--version-name", PUBLIC_NAME)
        self.release(*flags)
        self.assertEqual(self._published_catalog(), [entry(PUBLIC_NAME, 23, "New A", "New B"), *public])
        before = self.tip()
        result = self.release(*flags, check=False)
        self.assertIn("already has this tree", result.stderr)
        self.assertEqual(self.tip(), before)

    def test_quiet_add_items_reads_large_dev_catalogs_from_files(self):
        title = "a" * (140 * 1024)
        self._publish_public_beta(dev=[entry(DEV_NAME, 23, title)])
        self.release("--yes", "--quiet", "--add-items", "--version-name", PUBLIC_NAME)
        self.assertEqual(self._published_catalog()[0], entry(PUBLIC_NAME, 23, title))

    def test_add_items_needs_quiet(self):
        self._publish_public_beta()
        result = self.release("--yes", "--add-items", "--version-name", PUBLIC_NAME, check=False)
        self.assertIn("--add-items only goes with --quiet", result.stderr)

    def test_add_items_needs_both_newest_item_lists(self):
        dev = {"version": DEV_NAME, "date": "December 23, 2026"}
        self._publish_public_beta(dev=[dev])
        before = self.tip()
        result = self.release("--yes", "--quiet", "--add-items", "--version-name", PUBLIC_NAME, check=False)
        self.assertIn(f"--add-items needs items in the newest entry of both catalogs in {CATALOG}", result.stderr)
        self.assertEqual(self.tip(), before)

    def test_quiet_release_can_keep_the_public_catalog_when_dev_has_none(self):
        public = self._publish_public_beta()
        (self.checkout / CATALOG).unlink()
        self._push_dev()
        before = self.tip()
        flags = ("--yes", "--quiet", "--version-name", PUBLIC_NAME)
        result = self.release(*flags, "--add-items", check=False)
        self.assertIn(f"--add-items needs Dev's {CATALOG}.", result.stderr)
        self.assertEqual(self.tip(), before)
        self.release(*flags)
        self.assertEqual(self._published_catalog(), public)

    def test_quiet_refuses_a_new_public_name(self):
        self._publish_public_beta()
        before = self.tip()
        result = self.release("--yes", "--quiet", "--version-name", "Public Beta 2", check=False)
        self.assertIn("keeps the public name Public Beta 1", result.stderr)
        self.assertEqual(self.tip(), before)
        result = self.release("--yes", "--quiet", check=False)
        self.assertIn("needs the current --version-name", result.stderr)

    def test_quiet_rename_updates_the_public_name_and_catalog(self):
        self._publish_public_beta(public=[entry(PUBLIC_NAME, 22, "One"), entry(PUBLIC_NAME, 21, "Two")])
        master = self.git("rev-parse", "HEAD")
        self.release("--yes", "--quiet", "--rename-from", PUBLIC_NAME, "--version-name", "Public Beta")
        self.assertIn('"version-name": "Public Beta"', self.git("show", f"{self.tip()}:metadata.json", cwd=self.public))
        self.assertEqual(self._published_catalog(), [entry("Public Beta", 22, "One"), entry("Public Beta", 21, "Two")])
        self.assertEqual(self.git("rev-parse", "HEAD"), master)

    def test_quiet_rename_and_add_items(self):
        public = self._publish_public_beta()
        flags = ("--yes", "--quiet", "--add-items", "--version-name", "Public Beta")
        rename = ("--rename-from", PUBLIC_NAME)
        self.release(*flags, *rename)
        new = self.tip()
        self.assertIn('"version-name": "Public Beta"', self.git("show", f"{new}:metadata.json", cwd=self.public))
        self.assertEqual(self._published_catalog(), [
            entry("Public Beta", 23, "Dev item"), entry("Public Beta", 22, "Public item"), public[1],
        ])
        result = self.release(*flags, *rename, check=False)
        self.assertIn('current version-name is "Public Beta"', result.stderr)
        result = self.release(*flags, check=False)
        self.assertIn("already has this tree", result.stderr)
        self.assertEqual(self.tip(), new)

    def test_quiet_catalog_override_uses_the_callers_relative_path(self):
        self._publish_public_beta()
        corrected = [entry(PUBLIC_NAME, 22, "Corrected"), entry("nightly-12222026", 22, "Same day")]
        path = self.root / "corrected catalog.js"
        path.write_text(catalog(corrected), encoding="utf-8")
        self.release("--yes", "--quiet", "--catalog", f"../../{path.name}", "--version-name", PUBLIC_NAME)
        self.assertEqual(self._published_catalog(), [entry(PUBLIC_NAME, 22, "Corrected", "Same day")])
        self.assertEqual(path.read_text(encoding="utf-8"), catalog(corrected))
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_refuses_a_public_check_hit_in_the_catalog_override(self):
        self._publish_public_beta()
        before = self.tip()
        marker = "~" + "/ct/fixture"
        path = self.root / "blocked catalog.js"
        path.write_text(catalog([entry(PUBLIC_NAME, 23, marker)]), encoding="utf-8")
        flags = ("--yes", "--quiet", "--catalog", str(path), "--version-name", PUBLIC_NAME)
        for extra in (("--dry-run",), ()):
            with self.subTest(extra=extra):
                result = self.release(*flags, *extra, check=False)
                self.assertIn("The release commit failed the public-content check.", result.stderr)
                self.assertIn(marker, result.stdout)
                self.assertEqual(self.tip(), before)

    def test_catalog_override_requires_quiet_and_refuses_add_items(self):
        before = self.tip()
        flags = ("--yes", "--catalog", "corrected.js", "--version-name", PUBLIC_NAME)
        result = self.release(*flags, check=False)
        self.assertIn("--catalog only goes with --quiet", result.stderr)
        result = self.release(*flags, "--quiet", "--add-items", check=False)
        self.assertIn("--catalog cannot go with --add-items", result.stderr)
        self.assertEqual(self.tip(), before)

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

    def test_catalog_with_trailing_comments_matches_the_worker(self):
        self._write_metadata(DEV_NAME, 64)
        dev = [entry(DEV_NAME, 23, "Today"), entry("nightly-12222026", 22, "Yesterday")]
        self._write_catalog(catalog(dev).replace("    },\n", "    }, // note\n"))
        self._push_dev()
        self.release("--yes", "--version-name", PUBLIC_NAME)
        self.assertEqual(self._published_catalog(), [entry(PUBLIC_NAME, 23, "Today"), entry(PUBLIC_NAME, 22, "Yesterday")])

    def test_refuses_a_catalog_the_worker_cannot_parse(self):
        self._write_metadata(DEV_NAME, 64)
        self._write_catalog("export const RELEASES = getReleases();\n")
        self._push_dev()
        result = self.release("--yes", "--version-name", PUBLIC_NAME, check=False)
        self.assertIn(f"Could not read the release catalog in {CATALOG}", result.stderr)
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
