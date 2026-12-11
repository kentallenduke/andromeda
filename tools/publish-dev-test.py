"""Exercise the publishing CLI against local, temporary bare repositories."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("publish-dev.sh").resolve()
ORIGIN_ERROR = "This checkout's origin isn't the Dev repository."
STABLE_BLOCKED = "Stable is released to the public repository with tools/release-stable.sh."


class PublishDevTest(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory(prefix="andromeda-publish-"))
        self.root = Path(tmp)
        self.checkout = self.root / "source"
        self.remote = self.root / "remote.git"
        self.env = {
            key: value for key, value in os.environ.items()
            if not key.startswith(("GIT_", "PUBLISH_DEV_"))
        } | {
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ALLOW_PROTOCOL": "file",
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.invalid",
            "PUBLISH_DEV_TESTING": "1",
            "PUBLISH_DEV_TEST_REMOTE": str(self.remote),
            "PUBLISH_DEV_TEST_CMD": str(self.stub("tests", "echo 'Unit suite: 2 passed, 0 failed'")),
            "PUBLISH_DEV_LINT_CMD": str(self.stub("lint", "exit 0")),
        }
        self.git("init", "-q", "--bare", str(self.remote), cwd=self.root)
        self.git("init", "-q", "-b", "master", str(self.checkout), cwd=self.root)
        self.git("remote", "add", "origin", str(self.remote))
        self.env["ANDROMEDA_TEST_REAL_GIT"] = shutil.which("git")
        self.env["ANDROMEDA_TEST_GIT_ROOT"] = str(self.root)
        self.git_fixture = SCRIPT.with_name("release-git-fixture.py")
        self.wrap_push("")
        self.old = self.commit('First "commit"')
        self.git("--git-dir", self.remote, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")

    def stub(self, name, body):
        path = self.root / name
        path.write_text(f"#!/bin/bash\n{body}\n")
        path.chmod(0o700)
        return path

    def git(self, *args, cwd=None):
        return subprocess.run(
            ["git", *args], cwd=cwd or self.checkout, env=self.env,
            capture_output=True, text=True, check=True,
        ).stdout.strip()

    def commit(self, subject):
        self.git("commit", "-q", "--allow-empty", "-m", subject)
        return self.git("rev-parse", "HEAD")

    def tip(self):
        return self.git("rev-parse", "refs/heads/master", cwd=self.remote)

    def wrap_push(self, body):
        git = shlex.quote(self.env["ANDROMEDA_TEST_REAL_GIT"])
        self.stub("git", f"""
real_git={git}
if [[ $* == *' push --no-recurse-submodules --porcelain '* ]]; then
    :
    {body}
fi
exec /usr/bin/python3 -I {shlex.quote(str(self.git_fixture))} "$@"
""")
        self.env["PATH"] = f"{self.root}:{self.env['PATH']}"

    def command(self, *args, check=True):
        result = subprocess.run(
            [SCRIPT, *args], cwd=self.checkout, env=self.env, capture_output=True, text=True,
        )
        if check:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_publish_and_undo(self):
        new = self.commit('Unicode “subject” and a "quote"')
        status = json.loads(self.command("status").stdout)
        self.assertEqual(status, dict(branch="master", head=new, origin=str(self.remote),
                                      upstream=self.old, commits=['Unicode “subject” and a "quote"'], dirty=False,
                                      blocked=None))
        result = self.command("publish")
        self.assertIn("step\tunit-tests\tcomplete\t2/2\n", result.stdout)
        self.assertIn("step\tlint\tcomplete\t0 issues\n", result.stdout)
        self.assertIn("step\tpush\tcomplete", result.stdout)
        self.assertIn(f"result\tpublished\t{self.old}\t{new}\tmaster", result.stdout)
        self.assertEqual(self.tip(), new)
        self.command("undo", self.old, new)
        self.assertEqual(self.tip(), self.old)

    def test_stable_is_blocked(self):
        self.git("switch", "-q", "-c", "stable")
        self.commit("Local stable change")
        status = json.loads(self.command("status").stdout)
        self.assertEqual(status["branch"], "stable")
        self.assertEqual(status["blocked"], STABLE_BLOCKED)
        result = self.command("publish", check=False)
        self.assertEqual(result.stderr.strip(), STABLE_BLOCKED)
        self.assertEqual(result.stdout, "")
        self.assertEqual(self.git("for-each-ref", "--format=%(refname)", cwd=self.remote), "refs/heads/master")

    def test_status_publish_and_undo_use_the_single_push_url(self):
        public = self.root / "other.git"
        self.git("init", "-q", "--bare", str(public), cwd=self.root)
        self.git("remote", "set-url", "origin", str(public))
        self.git("remote", "set-url", "--push", "origin", str(self.remote))
        new = self.commit("Reviewed change")
        status = json.loads(self.command("status").stdout)
        self.assertEqual((status["origin"], status["upstream"], status["commits"]),
                         (str(self.remote), self.old, ["Reviewed change"]))
        self.command("publish")
        self.assertEqual(self.tip(), new)
        self.command("undo", self.old, new)
        self.assertEqual(self.tip(), self.old)
        self.assertEqual(self.git("for-each-ref", cwd=public), "")

    def assert_wrong_origin(self):
        for args in (("status",), ("publish",), ("undo", self.old, "a" * 40)):
            with self.subTest(args=args):
                result = self.command(*args, check=False)
                self.assertEqual(result.stderr.strip(), ORIGIN_ERROR)
                self.assertEqual(result.stdout, "")

    def test_wrong_missing_and_multiple_push_urls_are_refused(self):
        self.git("remote", "set-url", "--push", "origin", str(self.root / "other.git"))
        self.assert_wrong_origin()
        self.git("remote", "set-url", "--add", "--push", "origin", str(self.remote))
        self.assert_wrong_origin()
        self.git("remote", "remove", "origin")
        self.assert_wrong_origin()

    def test_local_override_requires_testing_flag(self):
        self.env["PUBLISH_DEV_TESTING"] = "0"
        self.assert_wrong_origin()

    def test_override_accepts_only_local_test_destinations(self):
        public = "https://github.com/kentallenduke/andromeda.git"
        self.env["PUBLISH_DEV_TEST_REMOTE"] = public
        self.git("remote", "set-url", "--push", "origin", public)
        self.assert_wrong_origin()

    def test_only_dev_repo_forms_pass_the_production_guard(self):
        del self.env["PUBLISH_DEV_TESTING"]
        for good in ("https://github.com/kentallenduke/andromeda-dev", "git@github.com:kentallenduke/andromeda-dev.git",
                     "ssh://git@github.com/kentallenduke/andromeda-dev.git"):
            with self.subTest(url=good):
                self.git("remote", "set-url", "--push", "origin", good)
                result = self.command("status", check=False)
                # Git is configured to allow only file transport in this test.
                self.assertRegex(result.stderr, "transport '(https|ssh)' not allowed")
        for bad in ("https://github.com/kentallenduke/andromeda.git",
                    "https://github.com/other/andromeda-dev.git",
                    "https://github.com/kentallenduke/andromeda-dev-extra",
                    "https://github.com.example.org/kentallenduke/andromeda-dev.git"):
            with self.subTest(url=bad):
                self.git("remote", "set-url", "--push", "origin", bad)
                self.assert_wrong_origin()

    def test_literal_push_url_cannot_be_rewritten_to_another_destination(self):
        self.git("remote", "set-url", "--push", "origin", str(self.remote))
        self.git("config", f"url.{self.root / 'other'}.pushInsteadOf", str(self.remote))
        # Explicit origin.pushurl suppresses this rewrite for origin, but a literal Git URL can reapply it.
        self.assertEqual(self.git("remote", "get-url", "--push", "--all", "origin"), str(self.remote))
        self.assert_wrong_origin()

    def test_undo_refuses_third_push(self):
        new = self.commit("Second commit")
        self.command("publish")
        third = self.commit("Someone else publishes")
        self.git("--git-dir", self.remote, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")
        self.assertIn("stale info", self.command("undo", self.old, new, check=False).stderr)
        self.assertEqual(self.tip(), third)

    def test_dirty_and_nothing_to_publish(self):
        self.assertEqual(json.loads(self.command("status").stdout)["commits"], [])
        self.assertIn("Nothing to publish", self.command("publish", check=False).stderr)
        self.commit("Second commit")
        (self.checkout / "untracked").touch()
        self.assertTrue(json.loads(self.command("status").stdout)["dirty"])
        self.assertIn("Commit or stash", self.command("publish", check=False).stderr)
        self.assertEqual(self.tip(), self.old)

    def test_failed_checks_stop_before_the_push(self):
        self.commit("Second commit")
        self.env["PUBLISH_DEV_LINT_CMD"] = str(self.stub("bad-lint", "echo '✖ 1 problem'; exit 1"))
        result = self.command("publish", check=False)
        self.assertIn("step\tlint\tfailed\t1 problem", result.stdout)
        self.assertNotIn("step\tpush", result.stdout)
        self.assertEqual(self.tip(), self.old)

    def test_detached_and_new_branch(self):
        self.git("checkout", "--detach", "-q")
        self.assertIn("Check out a branch", self.command("publish", check=False).stderr)
        self.git("checkout", "-q", "-b", "topic/example")
        status = json.loads(self.command("status").stdout)
        self.assertIsNone(status["upstream"])
        self.assertEqual(status["commits"], ['First "commit"'])
        self.assertIn(f"result\tpublished\tnew branch\t{self.old}\ttopic/example", self.command("publish").stdout)

    def test_checkout_changed_after_review(self):
        reviewed = self.commit("Reviewed change")
        self.env.update(PUBLISH_DEV_BRANCH="master", PUBLISH_DEV_HEAD=reviewed)
        self.commit("Unreviewed change")
        result = self.command("publish", check=False)
        self.assertIn("The checkout changed", result.stderr)
        self.assertEqual(self.tip(), self.old)

    def test_head_moving_at_push_still_sends_the_reviewed_commit(self):
        reviewed = self.commit("Reviewed change")
        later = self.commit("Unreviewed change")
        self.git("update-ref", "HEAD", reviewed)
        self.wrap_push(f'"$real_git" update-ref HEAD {later} {reviewed} || exit 1')
        result = self.command("publish")
        self.assertEqual(self.git("rev-parse", "HEAD"), later)
        self.assertEqual(self.tip(), reviewed)
        self.assertIn(f"result\tpublished\t{self.old}\t{reviewed}\tmaster", result.stdout)

    def test_success_requires_porcelain_confirmation_of_the_reviewed_commit(self):
        reviewed = self.commit("Reviewed change")
        other = "a" * 40
        self.wrap_push(f"printf ' \\t%s\\t%s\\n' '{reviewed}:refs/heads/master' '{self.old}..{other}'; exit 0")
        result = self.command("publish", check=False)
        self.assertIn("step\tpush\tfailed", result.stdout)
        self.assertNotIn("result\tpublished", result.stdout)
        self.assertIn("Git did not confirm the reviewed commit", result.stderr)

    def test_diverged_remote_is_never_force_pushed(self):
        remote = self.commit("Third-party change")
        self.git("--git-dir", self.remote, "fetch", "-q", self.checkout, "HEAD:refs/heads/master")
        self.git("reset", "--hard", self.old)
        self.commit("Local change")
        self.assertIn("step\tpush\tfailed", self.command("publish", check=False).stdout)
        self.assertEqual(self.tip(), remote)


if __name__ == "__main__":
    unittest.main()
