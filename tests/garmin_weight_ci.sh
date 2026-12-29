#!/usr/bin/env bash
# CI에서 unittest를 돌리고, 실패하면 테스트의 이름, 실패한 줄, 오류의 첫 줄(비교한 값)을 실행 주석(::error::)으로 남긴다.
# 실행 로그는 GitHub에 로그인해야 볼 수 있지만 주석은 공개 API로 읽을 수 있다.
# 테스트는 지어낸 자료와 일회용 키만 쓰고 이 잡에는 비밀 값을 넘기지 않으므로 값이 보여도 된다. 실제 자료를 읽는 명령에는 쓰지 않는다.
#
# 사용: bash tests/garmin_weight_ci.sh <unittest 인자...>
#   예: bash tests/garmin_weight_ci.sh tests.test_garmin_weight_browser
#       bash tests/garmin_weight_ci.sh tests.test_garmin_dose_browser
#       bash tests/garmin_weight_ci.sh discover -s tests -p 'test_garmin*.py'
set -uo pipefail

log="$(mktemp)"
python -m unittest "$@" -v 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  PYTHONUTF8=1 python - "$log" <<'PY' || true
import re
import sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
notes = []
for block in re.split(r"^={70}\n", text, flags=re.M)[1:]:
    name = block.split("\n", 1)[0]
    # 테스트 파일에서 마지막으로 지나간 줄과, 들여쓰지 않은 첫 오류 줄.
    lines = re.findall(r'^  File ".*?([^/\\]+\.py)", line (\d+)', block, re.M)
    lines = [f"{file}:{line}" for file, line in lines if file.startswith("test_")]
    error = re.search(r"^[\w.]+(?:Error|Exception|Exit|Interrupt|Failed)\b.*", block, re.M)
    note = " | ".join([name, *lines[-1:], *([error.group()] if error else [])])
    if re.match(r"(FAIL|ERROR): ", name) and note not in notes:
        notes.append(note)
for note in notes[:20]:
    print("::error::" + note[:600].replace("%", "%25"))
PY
fi
rm -f "$log"
exit "$status"
