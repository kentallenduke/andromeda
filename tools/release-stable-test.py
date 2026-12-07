"""Exercise stable releases against local, temporary bare repositories."""
import os
from pathlib import Path
import shlex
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
        self.git("push", "-q", str(self.public), f"{self.old}:refs/heads/stable")
        (self.checkout / "tracked.txt").write_text("Next version\n")
        self.git("commit", "-qam", "Update the existing file")
        vendor = self.checkout / "vendor"
        vendor.mkdir()
        (vendor / "asset.txt").write_text("Vendored content\n")
        self.git("add", "-f", "vendor/asset.txt")
        self.git("commit", "-qm", "Add the vendored file")
        self.git("push", "-q", str(self.private), "master")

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
        self.git("push", "-q", str(self.private), "master")
        self.assert_refused(f"tracked.txt:1:{marker}")

    def test_refuses_public_check_hit_missing_from_checkout(self):
        marker = "~" + "/ct/fixture"
        blocked = self.checkout / "blocked.txt"
        blocked.write_text(f"{marker}\n")
        self.git("add", blocked.name)
        self.git("commit", "-qm", "Track a private path")
        self.git("push", "-q", str(self.private), "master")
        self.git("update-index", "--skip-worktree", blocked.name)
        blocked.unlink()
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assert_refused(f"{blocked.name}:1:{marker}")

    def test_refuses_same_tree(self):
        tree = self.git("rev-parse", f"{self.old}^{{tree}}")
        snapshot = self.git("commit-tree", tree, "-p", "HEAD", "-m", "Restore the public tree")
        self.git("reset", "-q", "--hard", snapshot)
        self.git("push", "-q", str(self.private), "master")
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

    def test_fetches_stable_branch_when_a_stable_tag_exists(self):
        parent = self.advance_public()
        self.git("tag", "stable", self.old, cwd=self.public)
        self.release("--yes")
        self.assertEqual(self.git("show", "-s", "--format=%P", self.tip(), cwd=self.public), parent)

    def test_push_refuses_a_rewound_public_branch(self):
        parent = self.advance_public()
        real_git = shlex.quote(shutil.which("git", path=self.env["PATH"]))
        public = shlex.quote(str(self.public))
        wrapper = self.root / "git"
        # Rewind to an ancestor so a push without the lease could still fast-forward.
        wrapper.write_text(f"""#!/bin/bash
set -e
if [[ $* == *' push --no-recurse-submodules '* ]]; then
    {real_git} --git-dir={public} update-ref refs/heads/stable {self.old} {parent}
fi
exec {real_git} "$@"
""")
        wrapper.chmod(0o700)
        self.env["PATH"] = f"{self.root}:{self.env['PATH']}"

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


if __name__ == "__main__":
    unittest.main()
