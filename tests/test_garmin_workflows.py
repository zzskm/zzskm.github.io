"""garmin-weight 워크플로의 셸 스텝 테스트 (재검토 SY3, TD1).

수집 워크플로(garmin_weight_sync.yml)와 그 스텝 테스트는 2026-12-09에 zzskm/feeds로 옮겼다
(feeds의 tests/test_garmin_sync_workflow.py). 여기에는 probe와, feeds의 수집을 깨우는 resync가 남는다.

워크플로 YAML에서 스텝 본문을 떼어 bash로 실제로 돌린다. 스텝 안의 `python`은 인자만 적는 셸 함수로 바꾼다.
테스트는 표준 라이브러리만 쓰므로 YAML은 파서 없이 들여쓰기로 읽는다.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
PROBE_WORKFLOW = "garmin_weight_probe.yml"
RESYNC_WORKFLOW = "garmin_weight_resync.yml"


def find_bash() -> str | None:
    candidates: list[str | None] = [shutil.which("bash")]
    if sys.platform == "win32":
        # PATH의 bash가 WSL 실행기(System32)일 수 있다. Git Bash를 먼저 찾는다.
        candidates = [r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files\Git\usr\bin\bash.exe", *candidates]
    for candidate in candidates:
        if candidate and Path(candidate).exists() and "system32" not in candidate.lower():
            return candidate
    return None


BASH = find_bash()


def step_scripts(workflow: str) -> dict[str, str]:
    """{스텝 이름: `run: |` 본문}. 이름 없는 스텝과 `run: >-`처럼 접는 본문은 넣지 않는다."""
    lines = (WORKFLOWS / workflow).read_text(encoding="utf-8").splitlines()
    scripts: dict[str, str] = {}
    name: str | None = None
    index = 0
    while index < len(lines):
        stripped = lines[index].strip()
        if stripped.startswith("- "):
            name = stripped[len("- name:"):].strip() if stripped.startswith("- name:") else None
        if stripped == "run: |" and name:
            key_indent = len(lines[index]) - len(lines[index].lstrip())
            body: list[str] = []
            index += 1
            while index < len(lines) and (not lines[index].strip() or len(lines[index]) - len(lines[index].lstrip()) > key_indent):
                body.append(lines[index])
                index += 1
            indent = min(len(line) - len(line.lstrip()) for line in body if line.strip())
            scripts[name] = "\n".join(line[indent:] for line in body).rstrip() + "\n"
            continue
        index += 1
    return scripts


def step_block(workflow: str, step_name: str) -> str:
    """이름으로 찾은 스텝의 YAML 원문(다음 스텝 전까지)."""
    lines = (WORKFLOWS / workflow).read_text(encoding="utf-8").splitlines()
    start = next(index for index, line in enumerate(lines) if line.strip() == f"- name: {step_name}")
    indent = len(lines[start]) - len(lines[start].lstrip())
    block = [lines[start]]
    for line in lines[start + 1:]:
        if line.strip().startswith("- ") and len(line) - len(line.lstrip()) == indent:
            break
        block.append(line)
    return "\n".join(block)


def step_condition(workflow: str, step_name: str) -> str | None:
    for line in step_block(workflow, step_name).splitlines():
        if line.strip().startswith("if:"):
            return line.strip()[len("if:"):].strip()
    return None


def run_bash(script: str, env: dict[str, str] | None = None, *extra_args: str,
             cwd: Path | None = None) -> subprocess.CompletedProcess:
    assert BASH is not None
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "step.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        return subprocess.run([BASH, *extra_args, str(path)], env={**os.environ, **(env or {})}, cwd=cwd,
                              capture_output=True, text=True, encoding="utf-8", timeout=120)


def posix(path: Path) -> str:
    """bash와 Windows용 openssl·git이 모두 읽는 경로(C:/…)."""
    return str(path).replace("\\", "/")


class WorkflowLayoutTests(unittest.TestCase):
    """수집은 feeds에서만 돈다. 두 곳에서 돌면 같은 Garmin 계정에 로그인이 겹치고 결과가 두 갈래로 갈라진다."""

    def test_the_sync_runs_in_feeds_not_here(self) -> None:
        self.assertFalse((WORKFLOWS / "garmin_weight_sync.yml").exists())
        text = (WORKFLOWS / RESYNC_WORKFLOW).read_text(encoding="utf-8")
        self.assertIn("repos/zzskm/feeds/actions/workflows/garmin_weight_sync.yml/dispatches", text)
        for path in ("garmin-weight/config.json", "garmin-weight/scripts/**", "requirements.txt"):
            with self.subTest(path=path):
                self.assertIn(f"- {path}", text)

    def test_probe_uses_its_own_token_cache(self) -> None:
        for name in ("Restore probe token cache", "Save probe token cache"):
            with self.subTest(step=name):
                block = step_block(PROBE_WORKFLOW, name)
                self.assertIn("garmin-tokens-probe-v1-", block)
                self.assertNotIn("garmin-tokens-v1-", block)


@unittest.skipUnless(BASH or os.environ.get("CI"), "bash not found")
class StepSyntaxTests(unittest.TestCase):
    def test_every_multiline_step_parses(self) -> None:
        for workflow in (PROBE_WORKFLOW, RESYNC_WORKFLOW):
            scripts = step_scripts(workflow)
            self.assertTrue(scripts, workflow)
            for name, script in scripts.items():
                with self.subTest(workflow=workflow, step=name):
                    self.assertNotIn("${{", script, "expressions belong in env:, not in the script")
                    done = run_bash(script, None, "-n")
                    self.assertEqual(0, done.returncode, done.stderr)

    def test_expected_steps_are_found(self) -> None:
        self.assertEqual({"Dispatch the feeds sync"}, set(step_scripts(RESYNC_WORKFLOW)))
        self.assertLessEqual({"Decrypt token cache", "Encrypt tokens for the probe cache",
                              "Commit results to the probe branch"}, set(step_scripts(PROBE_WORKFLOW)))


@unittest.skipUnless(BASH or os.environ.get("CI"), "bash not found")
class TokenStepTests(unittest.TestCase):
    """토큰 캐시 스텝(재검토 TD1). 암호화와 복호화가 서로 맞는지, 키가 없거나 틀릴 때, 토큰이 그대로일 때를 본다.

    스텝 본문을 그대로 돌린다. 로컬(Git Bash)에 jq가 없으면 같은 검사를 하는 셸 함수로 대신한다. CI는 실제 jq를 쓴다.
    """

    JQ_STUB = (
        "command -v jq >/dev/null 2>&1 || "
        "jq() { grep -q '\"di_token\"' \"$3\" && grep -q '\"di_refresh_token\"' \"$3\"; }\n"
    )
    TOKENS = '{"di_token": "access-1", "di_refresh_token": "refresh-1", "di_client_id": "client"}\n'
    STEPS = ((PROBE_WORKFLOW, "Encrypt tokens for the probe cache"),)

    def run_step(self, workflow: str, name: str, runner_temp: Path, **env: str) -> subprocess.CompletedProcess:
        script = self.JQ_STUB + step_scripts(workflow)[name]
        return run_bash(script, {"RUNNER_TEMP": posix(runner_temp), "GITHUB_ENV": posix(runner_temp / "github_env"),
                                 "GITHUB_OUTPUT": posix(runner_temp / "github_output"), "BAD_KEY": "false", **env})

    @staticmethod
    def read(path: Path) -> str:
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def encrypt(self, workflow: str, step: str, runner_temp: Path, key: str = "key-1") -> subprocess.CompletedProcess:
        return self.run_step(workflow, step, runner_temp, GARMIN_TOKEN_KEY=key,
                             GARMIN_TOKEN_DIR=posix(runner_temp / "garmin-tokens"))

    def test_saved_tokens_come_back_on_the_next_run(self) -> None:
        for workflow, encrypt_step in self.STEPS:
            with self.subTest(workflow=workflow), tempfile.TemporaryDirectory() as tmp:
                first, second = Path(tmp) / "run1", Path(tmp) / "run2"
                (first / "garmin-tokens").mkdir(parents=True)
                second.mkdir()
                (first / "garmin-tokens" / "garmin_tokens.json").write_text(self.TOKENS, encoding="utf-8", newline="\n")

                done = self.encrypt(workflow, encrypt_step, first)
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                encrypted = first / "garmin-token-cache" / "garmin_tokens.json.enc"
                self.assertTrue(encrypted.is_file())
                self.assertNotIn(b"refresh-1", encrypted.read_bytes())
                self.assertIn("save=true", self.read(first / "github_output"))

                # 다음 실행의 러너에는 캐시만 있다.
                shutil.copytree(first / "garmin-token-cache", second / "garmin-token-cache")
                done = self.run_step(workflow, "Decrypt token cache", second, GARMIN_TOKEN_KEY="key-1")
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                restored = second / "garmin-tokens" / "garmin_tokens.json"
                self.assertEqual(self.TOKENS, self.read(restored))
                self.assertEqual(f"GARMIN_TOKEN_DIR={posix(second)}/garmin-tokens\n", self.read(second / "github_env"))

                # 토큰이 그대로면 다시 저장하지 않는다. 바뀌었으면 저장한다.
                done = self.encrypt(workflow, encrypt_step, second)
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                self.assertNotIn("save=true", self.read(second / "github_output"))
                restored.write_text(self.TOKENS.replace("access-1", "access-2"), encoding="utf-8", newline="\n")
                done = self.encrypt(workflow, encrypt_step, second)
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                self.assertIn("save=true", self.read(second / "github_output"))

    def test_a_wrong_key_falls_back_without_a_token_file(self) -> None:
        for workflow, encrypt_step in self.STEPS:
            with self.subTest(workflow=workflow), tempfile.TemporaryDirectory() as tmp:
                first, second = Path(tmp) / "run1", Path(tmp) / "run2"
                (first / "garmin-tokens").mkdir(parents=True)
                second.mkdir()
                (first / "garmin-tokens" / "garmin_tokens.json").write_text(self.TOKENS, encoding="utf-8", newline="\n")
                self.assertEqual(0, self.encrypt(workflow, encrypt_step, first).returncode)
                shutil.copytree(first / "garmin-token-cache", second / "garmin-token-cache")

                done = self.run_step(workflow, "Decrypt token cache", second, GARMIN_TOKEN_KEY="another-key")
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                restored = second / "garmin-tokens" / "garmin_tokens.json"
                # 틀린 키는 거의 항상 복호화 오류다. 256번에 한 번쯤은 채움 검사를 지나 쓰레기 값이 나온다.
                # 어느 쪽이든 평문 토큰이 복원되면 안 된다.
                self.assertNotEqual(self.TOKENS, self.read(restored))
                if not restored.exists():
                    self.assertIn("::warning::garmin token cache could not be decrypted; using password", done.stdout)
                # 로그인은 비밀번호로 하고, 새 토큰은 이 디렉터리에 쓴다.
                self.assertIn("GARMIN_TOKEN_DIR=", self.read(second / "github_env"))

    def test_probe_can_decrypt_with_a_wrong_key_on_purpose(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            first, second = Path(tmp) / "run1", Path(tmp) / "run2"
            (first / "garmin-tokens").mkdir(parents=True)
            second.mkdir()
            (first / "garmin-tokens" / "garmin_tokens.json").write_text(self.TOKENS, encoding="utf-8", newline="\n")
            self.assertEqual(0, self.encrypt(PROBE_WORKFLOW, "Encrypt tokens for the probe cache", first).returncode)
            shutil.copytree(first / "garmin-token-cache", second / "garmin-token-cache")
            done = self.run_step(PROBE_WORKFLOW, "Decrypt token cache", second, GARMIN_TOKEN_KEY="key-1", BAD_KEY="true")
            self.assertEqual(0, done.returncode, done.stdout + done.stderr)
            self.assertIn("::notice::probe decrypting with a wrong key on purpose", done.stdout)
            self.assertNotEqual(self.TOKENS, self.read(second / "garmin-tokens" / "garmin_tokens.json"))

    def test_without_a_key_or_a_cache_the_step_does_nothing(self) -> None:
        for workflow, _ in self.STEPS:
            with self.subTest(workflow=workflow), tempfile.TemporaryDirectory() as tmp:
                runner_temp = Path(tmp)
                done = self.run_step(workflow, "Decrypt token cache", runner_temp, GARMIN_TOKEN_KEY="")
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                self.assertEqual("", self.read(runner_temp / "github_env"))
                self.assertFalse((runner_temp / "garmin-tokens").exists())
                # 키는 있지만 캐시가 아직 없다(첫 실행): 토큰 디렉터리만 정해 둔다.
                done = self.run_step(workflow, "Decrypt token cache", runner_temp, GARMIN_TOKEN_KEY="key-1")
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                self.assertIn("GARMIN_TOKEN_DIR=", self.read(runner_temp / "github_env"))
                self.assertFalse((runner_temp / "garmin-tokens" / "garmin_tokens.json").exists())

    def test_incomplete_tokens_are_not_saved(self) -> None:
        for workflow, encrypt_step in self.STEPS:
            with self.subTest(workflow=workflow), tempfile.TemporaryDirectory() as tmp:
                runner_temp = Path(tmp)
                (runner_temp / "garmin-tokens").mkdir()
                # 로그인 도중에 끊겨 리프레시 토큰이 없는 파일, 그리고 파일이 아예 없는 경우.
                for content in ('{"di_token": "access-1"}\n', None):
                    target = runner_temp / "garmin-tokens" / "garmin_tokens.json"
                    if content is None:
                        target.unlink()
                    else:
                        target.write_text(content, encoding="utf-8", newline="\n")
                    done = self.encrypt(workflow, encrypt_step, runner_temp)
                    self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                    self.assertFalse((runner_temp / "garmin-token-cache").exists())
                    self.assertNotIn("save=true", self.read(runner_temp / "github_output"))


@unittest.skipUnless(BASH or os.environ.get("CI"), "bash not found")
class ResyncStepTests(unittest.TestCase):
    """feeds의 수집을 깨우는 스텝. curl은 받은 인자를 적고 정해 둔 상태 코드를 내는 셸 함수로 바꾼다."""

    STUB = (
        'curl() { printf \'%s\\n\' "$@" > "$RUNNER_TEMP/curl.args"; printf \'%s\' "$FAKE_STATUS"; }\n'
    )

    def run_step(self, token: str, status: str = "204") -> tuple[subprocess.CompletedProcess, str]:
        with tempfile.TemporaryDirectory() as tmp:
            script = self.STUB + step_scripts(RESYNC_WORKFLOW)["Dispatch the feeds sync"]
            done = run_bash(script, {"RUNNER_TEMP": posix(Path(tmp)), "FEEDS_DISPATCH_TOKEN": token, "FAKE_STATUS": status,
                                     "DISPATCH_URL": "https://api.example.invalid/dispatches"})
            args = Path(tmp, "curl.args")
            return done, args.read_text(encoding="utf-8") if args.exists() else ""

    def test_without_a_token_it_only_leaves_a_notice(self) -> None:
        done, args = self.run_step("")
        self.assertEqual(0, done.returncode, done.stdout + done.stderr)
        self.assertIn("::notice::FEEDS_DISPATCH_TOKEN is not set", done.stdout)
        self.assertEqual("", args)

    def test_dispatches_main_of_the_feeds_workflow(self) -> None:
        done, args = self.run_step("token-1")
        self.assertEqual(0, done.returncode, done.stdout + done.stderr)
        self.assertIn("::notice::feeds garmin weight sync dispatched", done.stdout)
        lines = args.splitlines()
        self.assertIn("https://api.example.invalid/dispatches", lines)
        self.assertIn('{"ref":"main"}', lines)
        self.assertIn("Authorization: Bearer token-1", lines)
        self.assertNotIn("token-1", done.stdout + done.stderr)

    def test_a_refused_dispatch_fails_the_run(self) -> None:
        for status in ("401", "404", "422", "000"):
            with self.subTest(status=status):
                done, _ = self.run_step("token-1", status)
                self.assertEqual(1, done.returncode, done.stdout + done.stderr)
                self.assertIn(f"::error::feeds sync dispatch failed with HTTP {status}", done.stdout)


if __name__ == "__main__":
    unittest.main()
