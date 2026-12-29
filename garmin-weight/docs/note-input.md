# 투약 기록 입력 페이지 (`me/dose/`)

Garmin Connect 웹의 `캘린더 > 메모 추가` 과정을 대신하는 개인 입력 페이지다. 브라우저에서 메모를 **공개키(`RSA-OAEP-256 + AES-256-GCM`)로 암호화**해 `zzskm/feeds`의 GitHub Actions 워크플로로 보내면, 워크플로가 복호화해 Garmin 캘린더 메모로 등록하고 이어서 `garmin weight sync`를 실행한다.

- **페이지 주소:** `me/dose/` (`pages.json`에 `audience: "personal"`, `noindex`)
- **기존 기록 연동:** `Vault`(`me` 범위)를 열면 `/feeds/garmin-weight/data/private.enc.json`과 `summary.json`을 브라우저 안에서 풀어 다음 정보를 자동 표시한다(쓰기에는 쓰지 않음).
  - 현재 용량·주차, 다음 예정일, 현재 펜 남은 클릭 수·사용 기한
  - **일정 대비 정보:** 직전 투약일로부터 경과일, 7일 예정일과의 차이, 최근 간격 평균, 같은 날 중복 메모 감지
  - **투약 후 클릭 잔여량:** 입력한 용량·클릭 수를 뺀 뒤 남은 클릭 수·회분, 잔여 클릭 부족 시 `새 펜` 원탭 체크
  - **증량 판단:** `garmin-weight`의 `GWPrivateLog.analyze`를 그대로 재사용해 4가지 조건 체크리스트와 다음 단계 용량/클릭 수 표시
  - **투여 부위 추천:** 기존 메모에서 용량을 적은 줄의 `/` 칸만 보고(추가 메모의 "왼팔", "배" 같은 낱말은 부위로 읽지 않는다) 부위를 읽어 순환 추천(`복부 왼`/`복부 오른`/`허벅지 왼`/`허벅지 오른`, 기본 `복부 왼`, 좌우만 적은 메모는 복부로 읽음) 및 사용 횟수 표시
- **보낸 메모:** 보내면 화면의 기록, 펜, 중복 경고에 바로 더하고 "보냄 · 반영 전"으로 표시한다. 아직 Garmin 번호가 없어서 수정 대상으로 고를 수 없다. 새 자료에 같은 메모가 나오면 그것으로 바뀐다. 실패한 메모는 더하지 않는다.
- **되묻기:** 단계표에 없는 용량(단계표를 모르면 10mg 초과)이나 오늘보다 7일 넘게 뒤, 31일 넘게 앞인 날짜는 한 번 되묻는다. 한 번 더 누르면 보낸다.
- **열어 둔 탭:** 탭이 다시 보일 때와 저장하기 직전에 날이 바뀌었는지 본다. 바뀌었으면 날짜를 오늘로 옮기고 기록을 새로 받는다. 수정 중이거나 직접 고른 날짜는 그대로 두고 "오늘이 아닙니다"라고 알린다.
- **수정 모드:** 기존 메모를 고칠 때는 입력 칸을 접고 탭을 잠근다. 날짜, 제목, 내용 칸을 직접 고친다. 끝내면 쓰던 새 메모로 돌아간다.
- **잠그기:** 입력 칸과 안내를 처음 상태로 되돌리고 보낸 메모의 기록도 지운다. 메모 제목은 이 브라우저에 기억하는 값이라 남는다.
- **복사 모드:** 연동 설정(공개키·PAT)을 하지 않아도 입력, 클릭 수 계산, 한 번에 복사, `Garmin 캘린더 열기`는 바로 쓸 수 있다.

## 1. 암호화 키 쌍 만들기

개인키는 **저장소 밖**에 만들고 GitHub 시크릿에만 넣는다. 공개키 `me/dose/note-key.json`(`v`, `alg`, `kid`, `spki`)은 커밋해도 안전하다.

```sh
python garmin-weight/scripts/add_garmin_note.py --keygen \
  --private-out "$HOME/.zzskm-vault/garmin_note_private.pem" \
  --public-out me/dose/note-key.json
```

개인키 전체를 `zzskm/feeds` 시크릿 `GARMIN_NOTE_PRIVATE_KEY`에 저장한다.

```sh
gh secret set GARMIN_NOTE_PRIVATE_KEY --repo zzskm/feeds < "$HOME/.zzskm-vault/garmin_note_private.pem"
```

## 2. 저장 워크플로

따로 만들지 않는다. `zzskm/feeds`의 `garmin weight sync`(`garmin_weight_sync.yml`)가 `payload` 입력을 받으면, 수집 전에 `add_garmin_note.py`로 메모를 저장한다. Garmin 계정 시크릿, 토큰 캐시, 실행 순서를 수집과 함께 쓴다.

- 대기 중인 메모 실행이 뒤의 실행에 밀려 취소되지 않게 `concurrency`에 `queue: max`를 둔다.
- 메모 저장이 실패해도 수집은 하고, 실행은 실패로 끝난다.
- **같은 메모는 한 번만 저장한다.** 새 메모를 만들기 전에 그날의 메모를 읽어, 날짜·제목·내용이 같은 것이 있으면 만들지 않고 `duplicate`로 성공 종료한다(앞뒤 빈칸과 줄바꿈 방식의 차이는 무시한다). 그날 메모를 읽지 못하면 만들지 않고 실패로 끝낸다. 그래서 다시 보내도 겹치지 않는다. 수정(`noteId`가 있는 메모)은 확인하지 않는다.

### 저장 결과 보기

페이지는 실행을 요청할 때 `return_run_details`를 넣어 만든 실행의 번호를 받고, 같은 토큰으로 그 실행의 단계를 본다. 보낸 지 15초 뒤부터 10초마다, 약 3분까지만 본다.

| 화면 | 뜻 |
| --- | --- |
| Garmin에 저장됐습니다 | 메모 단계가 성공했다(이미 있던 메모도 같다). 수집만 실패했으면 그 사실을 덧붙인다 |
| 저장하지 못했습니다 | 메모 단계가 실패했거나 거기까지 가지 못했다. "다시 보내기"로 같은 내용을 보낸다 |
| 아직 확인하지 못했습니다 | 시간 안에 끝나지 않았거나, 실행이 취소됐거나, 페이지를 떠났다. 실행 상태를 보고 정한다 |

- 메모 단계(`Add calendar note`)는 `continue-on-error`라서 실패해도 성공으로 보일 수 있다. 마지막 단계(`Report a failed note`)가 돌았는지를 함께 본다. **feeds에서 두 단계의 이름을 바꾸면 `dose-entry.js`의 `NOTE_STEP`, `NOTE_FAILED_STEP`도 바꾼다.** 이름이 맞지 않으면 저장됐다고 하지 않고 "아직 확인하지 못했습니다"가 나온다.
- 실행 번호가 오지 않으면(204) 요청을 보낸 것까지만 알린다. 그때는 GitHub의 실패 알림을 보고 다시 보낸다.
- 페이지를 잠그거나 떠나면 보기를 멈춘다.

## 3. 전송 토큰

1. GitHub에서 **fine-grained PAT**를 새로 발급한다. 저장소는 `zzskm/feeds` 하나, 권한은 **Actions: Read and write**, 만료일을 정한다. 다른 곳의 토큰을 같이 쓰지 않는다(따로 폐기할 수 있게).
2. `me/dose/`의 `연동 설정`에 붙여넣고 저장한다(그 브라우저의 `localStorage`에 남는다). 기기마다 한 번 하면 된다.

기기마다 넣기 번거로우면 토큰을 잠금에 봉인한다(선택).

1. 범위 키 파일이 있는 PC의 PowerShell에서, 저장소 루트에서 봉인한다. 토큰은 화면에 나오지 않고 평문 파일은 바로 지운다.

   ```powershell
   $env:VAULT_KEYS_FILE = "$HOME\.zzskm-vault\keys.json"
   $plain = Join-Path $env:TEMP "dose-auth.json"
   $token = Read-Host "PAT" -MaskInput
   @{ githubToken = $token } | ConvertTo-Json | Set-Content $plain
   node scripts/vault_seal.mjs data --scope me --out me/dose/auth.enc.json $plain
   Remove-Item $plain
   ```

2. `me/dose/auth.enc.json`을 커밋해 푸시한다. 이후에는 잠금을 풀면 토큰을 자동으로 쓴다(`garmin-weight`에서 "이 기기에 기억"으로 연 기기는 그대로 열린다).

암호문은 공개 저장소의 이력에 남고 보호는 코드의 강도가 전부다. 코드가 샜다고 보이면 **GitHub에서 토큰을 폐기**한다. 토큰으로는 `feeds`의 워크플로를 실행·취소·비활성화할 수 있다. 만료되면 새로 발급해 다시 봉인한다.

## 보안 규칙

- `workflow_dispatch` 입력값은 브라우저에서 공개키로 암호화한 뒤 전송하며, 평문은 512바이트 단위로 공백 패딩해 길이 노출도 줄인다.
- `add_garmin_note.py`의 로그·주석에는 상태(`created`/`updated`/`duplicate`/`dry_run`/`failed`), 인증 방식, 예외 클래스와 HTTP 상태만 남긴다. 제목·내용·날짜·예외 메시지는 출력하지 않는다.
- 브라우저 테스트는 `tests/test_garmin_dose_browser.py`다. 지어낸 기록을 쓰고 GitHub로 가는 요청을 모두 가로챈다.
- 공개 HTML/JS 파일에는 특정 약품명이나 개인 메모 제목을 적지 않는다.
