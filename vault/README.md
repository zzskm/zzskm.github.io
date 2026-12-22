# 잠금 공용 모듈 (vault)

코드 하나를 넣어야 열리는 페이지를 만드는 공용 모듈이다. 이 저장소와 Pages는 공개이므로, 잠긴 페이지는 암호문으로만 올라가고 브라우저에서 코드로 푼다. 서버가 없어서 "누가 열 수 있는가"를 정하는 것은 코드뿐이다.

- 여는 화면: `vault/`(목록), `vault/?p=<id>`(잠긴 페이지 하나)
- 봉인 도구: `scripts/vault_seal.mjs` (Node, 의존성 없음)
- 형식과 암호: `vault/vault-core.js` (브라우저와 도구가 같은 파일을 쓴다)

## 지키는 것과 지키지 못하는 것

공개되는 것

- 암호문(페이지 묶음, 목록, 데이터 파일)과 열쇠 칸(`keys.json`)
- 범위 이름(`me`, `family`, `trip`), 열쇠 칸 이름, 페이지 id, 페이지 개수
- 파일 크기(페이지는 8 KiB 단위, 목록과 데이터는 512바이트 단위로 올린 값)와 바뀐 때(커밋 기록)
- 묶음에 넣지 못한 파일(봉인할 때 도구가 알려 준다)

공개되지 않는 것

- 페이지의 내용, 제목, 설명
- 코드와 범위 키

**보호는 코드의 강도가 전부다.** 암호문은 누구나 내려받을 수 있고, 내려받은 뒤에는 횟수 제한 없이 코드를 대입할 수 있다. 틀린 횟수를 세거나 잠시 막는 장치는 둘 수 없다. PBKDF2 60만 번은 시도 하나를 느리게 할 뿐이다.

- 그래픽 카드 한 장이 1초에 1만 번쯤 시도한다고 어림하면, 숫자 6자리는 2분 안에, 영소문자 8자는 1년 안에 모두 대입된다.
- 생성기로 만든 무작위 단어 5개 이상이나 무작위 영소문자·숫자 12자 이상을 쓴다. 직접 지은 문장, 이름, 날짜는 길어도 약하다. 도구는 짧거나 단순해 보이는 코드에 경고만 한다(막지 않는다).
- 긴 코드는 비밀번호 관리자에 넣어 두고 자동 입력으로 쓰면 된다. 입력 칸은 비밀번호 칸이다.

**올린 암호문은 되돌릴 수 없다.** 파일을 지워도 커밋 기록과 남이 받아 간 복사본에 남는다. 코드가 새면, 그 코드로 열리던 범위에 그때까지 올라간 암호문은 모두 열린 것으로 봐야 한다.

## 구성

| 파일 | 하는 일 |
| --- | --- |
| `vault/index.html`, `page.js`, `vault.css` | 여는 화면(목록, 코드 입력, 잠긴 페이지 열기) |
| `vault/vault.js` | 코드 입력 칸, 범위 키 보관, 봉투 풀기(전역 `Vault`) |
| `vault/vault-core.js` | 형식과 암호(전역 `VaultCore`) |
| `vault/keys.json` | 열쇠 칸. 코드마다 한 칸(도구가 만든다) |
| `vault/index.enc.json` | 범위마다 암호화한 목록: id, 제목, 설명(도구가 만든다) |
| `vault/b/<id>.enc.json` | 페이지 묶음 하나(도구가 만든다) |
| `scripts/vault_seal.mjs` | 봉인 도구 |

- **범위**: 같이 열리는 페이지의 모음. 기본은 `me`(나만), `family`(가족도), `trip`(여행 멤버와 같이)이다. 범위마다 무작위 256비트 키가 하나 있다.
- **범위 키 파일**: 범위 키가 든 파일. 저장소 밖에 두고 도구만 읽는다.
- **열쇠 칸**: 코드 하나로 범위 키 몇 개를 감싸 둔 것. 내 코드의 칸은 세 범위를 모두 열고, 가족에게 준 코드의 칸은 `family`만, 여행 멤버에게 준 코드의 칸은 `trip`만 연다.
- **묶음**: 페이지와 그 페이지가 부르는 CSS·스크립트·그림을 HTML 하나로 합쳐 암호화한 것.

`vault/`에는 위 파일만 둔다(테스트가 확인한다). 범위 이름과 칸 이름은 공개되므로 사람 이름 같은 것을 쓰지 않는다.

## 처음 만들 때

Node 22가 필요하다(`.node-version`). 저장소 루트에서 실행한다.

1. 범위 키 파일의 자리를 정한다. 저장소 밖이어야 한다(도구는 저장소 안의 경로를 받지 않는다).

   ```
   # PowerShell
   $env:VAULT_KEYS_FILE = "$HOME\.zzskm-vault\keys.json"
   # bash
   export VAULT_KEYS_FILE="$HOME/.zzskm-vault/keys.json"
   ```

2. 범위 키를 만든다(`me`, `family`, `trip`).

   ```
   node scripts/vault_seal.mjs init
   ```

3. 코드로 여는 칸을 만든다. 코드는 터미널에서 두 번 묻고, 친 글자는 화면에 나오지 않는다. 칸마다 다른 코드를 쓴다.

   ```
   node scripts/vault_seal.mjs slot add --slot main --scopes me,family,trip
   node scripts/vault_seal.mjs slot add --slot trip --scopes trip --link
   node scripts/vault_seal.mjs slot add --slot shared --scopes family
   ```

   둘째 줄은 여행 멤버에게 보낼 공유 주소가 필요할 때("여행 멤버와 같이 보기"), 셋째 줄은 가족에게 줄 코드가 있을 때만 한다.

4. 페이지를 봉인한다. 끝나면 id와 여는 주소(`vault/?p=<id>`)가 나온다. 여행 페이지는 `--scope trip`으로 봉인한다.

   ```
   node scripts/vault_seal.mjs seal --scope me --title "제목" --summary "한 줄 설명" <page.html>
   ```

5. 확인하고 `vault/`만 커밋한다. `--with-code`는 코드를 한 번 더 받아서 그 코드로 칸이 열리는지도 본다.

   ```
   node scripts/vault_seal.mjs verify --with-code
   git add vault
   git commit -m "vault: update"
   ```

알아 둘 것

- **범위 키 파일을 잃으면** 새 페이지를 봉인할 수도, 코드를 바꿀 수도 없다(이미 올린 페이지는 코드로 계속 열린다). 저장소 밖의 안전한 곳에 백업한다. Windows에서는 파일 권한을 따로 좁히지 않으므로 내 사용자 폴더 안에 둔다.
- **평문 원본은 저장소 밖에 둔다.** 저장소가 추적 중인 파일은 이미 공개된 것이라 도구가 봉인을 거절한다. 지금 공개돼 있는 페이지를 처음 잠글 때만 `--allow-tracked`를 붙이고, 봉인한 뒤 `git rm`으로 내린다. 이전 커밋에는 평문이 그대로 남는다.
- Git Bash(mintty)에서는 코드를 묻는 입력이 되지 않을 수 있다. PowerShell이나 Windows 터미널에서 실행하거나, 코드를 한 줄로 적은 저장소 밖의 파일을 `--code-file <파일>`로 넘긴다. 환경 변수 `VAULT_CODE`도 받지만 셸 기록에 남을 수 있어 테스트에만 쓴다.
- 커밋 메시지와 `vault/`의 파일에는 제목이나 내용을 적지 않는다.

## 고치기, 옮기기, 지우기

```
node scripts/vault_seal.mjs list                         # 범위, id, 제목 (이 터미널에만 나온다)
node scripts/vault_seal.mjs seal --id <id> --scope me --title "제목" <page.html>   # 같은 id로 다시 봉인
node scripts/vault_seal.mjs remove --id <id>             # 묶음과 목록 항목을 지운다
node scripts/vault_seal.mjs slot list                    # 칸과 그 칸이 여는 범위·만료일
node scripts/vault_seal.mjs slot remove --slot shared    # 칸을 지우고 열쇠 판번호(rev)를 올려 저장된 키를 모두 만료시킨다
node scripts/vault_seal.mjs slot revoke                  # 칸을 지우지 않고 열쇠 판번호(rev)만 올려 저장된 키를 모두 만료시킨다
```

- 내용과 제목이 그대로면 파일을 다시 쓰지 않는다. 제목만 바꾸면 목록만 바뀐다.
- 같은 id를 다른 `--scope`로 봉인하면 그 범위로 옮겨 간다.
- 다른 페이지에서 잠긴 페이지로 가는 링크는 `vault/?p=<id>`로 건다. id는 비밀이 아니다.

## 여행 멤버와 같이 보기

여행 페이지는 `trip` 범위에 봉인하고, 멤버에게는 코드가 담긴 주소 하나를 보낸다. 멤버는 그 주소를 누르면 코드를 치지 않고 바로 연다.

```
node scripts/vault_seal.mjs slot add --slot trip --scopes trip --link [--expires 2026-12-31]   # 코드를 묻지 않고 만든다. 공유 주소가 나온다
node scripts/vault_seal.mjs seal --scope trip --title "제목" --summary "한 줄 설명" <page.html>
node scripts/vault_seal.mjs link --slot trip --id <id>                    # 그 페이지의 공유 주소
node scripts/vault_seal.mjs link --slot trip                              # 목록(trip 범위의 페이지 전부)의 공유 주소
```

공유 주소는 `https://<사이트>/vault/?p=<id>#k=<코드>` 모양이다. `vault.js`를 불러 쓰는 데이터 잠금 페이지에서도 `#k=<코드>`를 붙이면 같은 방식으로 열린다.

- 코드는 주소의 `#` 뒤에 있다. `#` 뒤는 서버로 가지 않고, 다른 사이트로 넘어갈 때도 따라가지 않는다. 여는 화면은 읽자마자 주소창에서 지운다.
- 코드는 도구가 만든 무작위 128비트 값이다. 사람이 치지 않으므로 대입으로는 풀 수 없다. 도구는 이 코드를 범위 키 파일에 같이 두고(공개 파일에는 없다) `link`로 다시 보여 준다.
- **주소를 가진 사람은 누구나 연다.** 주소가 곧 열쇠다. 대화방에 올리면 그 방의 사람과 그 대화를 받은 사람이 모두 열 수 있다.
- 주소는 연 기기의 방문 기록에 코드째로 남는다(Chrome에서 확인). 그 기기를 쓰는 사람은 다시 열 수 있다.
- 그래서 `me` 범위는 `--link` 칸에 넣을 수 없고(도구가 거절한다), 내 코드로는 공유 주소를 만들지 않는다.
- 그 주소로 연 사람에게는 `trip` 범위의 페이지만 보인다. 다른 범위의 페이지는 제목도 보이지 않는다.
- 공유 주소로 열면 **이 기기에 12시간 동안 저장**된다(칸에 만료일이 더 이르면 그때까지). 12시간 안에는 탭을 닫고 다시 열거나 코드 없는 일반 주소(`vault/`, `vault/?p=<id>`)로 들어와도 바로 열리고, 12시간이 지나면 자동으로 만료된다.
- `--expires`로 칸 자체의 만료일을 정할 수 있다(`2026-12-31`, `7d`, `12h`, ISO 시각). 만료 시각은 인증 데이터(AAD)에 묶여 공개 파일에서 임의로 늘릴 수 없다.
- 사이트 주소는 origin 원격에서 어림한다. 다르면 `--site https://…`나 환경 변수 `VAULT_SITE`로 정한다.

여행마다 멤버가 다르면 여행별 범위를 따로 만든다(예: `trip-2612`). `trip` 주소를 받은 사람은 `trip` 범위의 페이지를 모두 열기 때문이다.

```
node scripts/vault_seal.mjs init --scopes trip-2612
node scripts/vault_seal.mjs slot add --slot trip-2612 --scopes trip-2612 --link
node scripts/vault_seal.mjs slot add --slot main --scopes me,family,trip,trip-2612   # 내 칸도 다시 만든다(같은 코드를 넣어도 된다)
```

- 범위 이름과 칸 이름은 공개되므로 목적지나 사람 이름을 넣지 않는다.
- 주소를 바꾸려면 같은 명령(`slot add … --link`)을 다시 돌린다. 새 주소가 나오고 예전 주소는 지금의 열쇠 칸을 열지 못한다. 다만 이전 커밋의 열쇠 칸은 예전 주소로 열리므로, 주소가 퍼졌다고 보이면 `rotate --scope trip`으로 범위 키까지 바꾼다. 그때까지 올린 내용은 예전 주소로 계속 열린다("코드를 바꿀 때").
- 주소 대신 직접 정한 코드를 쓰려면 `--link` 없이 칸을 만든다. 그때는 페이지 주소(`vault/?p=<id>`)와 코드를 서로 다른 길로 전한다.

## 묶을 때 달라지는 것

잠긴 페이지는 원래 주소가 아니라 `vault/?p=<id>`에서 열린다. 도구가 맞춰 주는 것과 알려 주기만 하는 것이 있다.

- 페이지가 부르는 로컬 스크립트, 스타일시트, `<img>`, CSS의 `url()`, 아이콘은 묶음 안에 넣는다. 512 KB가 넘는 그림과 글꼴은 넣지 않는다.
- 남은 상대 주소(링크 등)는 사이트 루트 기준으로 고친다. 원본이 저장소 밖에 있으면 `--site-path /원래/주소.html`로 원래 자리를 알려 준다.
- 묶음에 넣지 못한 파일은 공개 주소에서 그대로 불러온다. **그 파일은 잠기지 않는다.** 봉인할 때 목록이 경고로 나온다.
- 스크립트가 상대 주소로 `fetch`하거나 서비스 워커를 등록하는 페이지는 주소가 달라져 그대로는 동작하지 않는다(경고가 나온다). 그런 페이지는 아래의 "데이터만 잠그기"를 쓴다.
- 외부(CDN) 자원은 그대로 둔다. `<object>`와 `<embed>`는 여는 화면이 막는다.
- 여는 화면의 `Vault`가 남아 있어서, 잠긴 페이지 안에서 `Vault.lock()`으로 잠글 수 있다.

## 데이터만 잠그기

페이지는 공개로 두고 데이터 파일만 잠글 수 있다.

```
node scripts/vault_seal.mjs data --scope me --out some/data.enc.json <data.json>
node scripts/vault_seal.mjs verify some/data.enc.json
```

```html
<div id="gate"></div>
<script src="/vault/vault-core.js"></script>
<script src="/vault/vault.js"></script>
<script>
  (async function show() {
    try {
      const data = await Vault.fetchJson('/some/data.enc.json');
      document.getElementById('gate').textContent = '';
      // data를 쓴다
    } catch (error) {
      if (error.code === 'locked' || error.code === 'stale') Vault.mountEntry(document.getElementById('gate'), { onUnlocked: show });
      else document.getElementById('gate').textContent = Vault.message(error);
    }
  })();
</script>
```

- 봉투는 `--out`에 적은 사이트 경로에 묶인다. 파일을 다른 자리로 옮기면 풀리지 않는다.
- 입력 칸의 모양은 `vault/vault.css`의 `.vault-entry`에 있다. 쓰려면 그 파일을 같이 부른다.
- `Vault`가 주는 것: `ready()`, `exists()`, `isUnlocked(scope?)`, `scopes()`, `unlockWithCode(code, { remember })`, `lock()`, `onLock(fn)`, `fetchJson(url)`, `decryptEnvelope(envelope, name)`, `listPages()`, `openPage(id)`, `mountEntry(container, options)`, `message(error)`. 열리거나 잠기면 `window`에 `vault:change` 이벤트가 난다.

## 브라우저가 키를 두는 방식

- 입력한 코드와 주소의 `#k=` 코드는 어디에도 저장하지 않는다. 입력 칸은 읽자마자 비우고 주소의 `#k=`도 바로 지운다.
- 코드로 푼 범위 키는 **꺼낼 수 없는** 복호화 전용 키로만 가진다. 키의 바이트는 스크립트에 나오지 않는다.
- 공유 주소(`#k=<코드>`)로 들어오면 그 코드로 열고, **이 기기에 12시간 동안 저장**한다(칸의 만료일이 더 이르면 그때까지). 12시간 동안은 코드 없는 주소로 다시 열거나 새 탭에서도 바로 열린다. 코드가 맞지 않거나 만료됐으면 입력 칸이 나온다.
- 직접 코드를 넣을 때 "이 기기에 기억"을 켜면 키를 IndexedDB에 둔다(칸에 만료일이 있으면 그때까지, 없으면 기한 없이). 끄면 그 탭의 것으로 표시해 두고 12시간 뒤에 지운다.
- 보관된 키가 있으면 접속할 때마다 `vault/keys.json`의 **열쇠 판번호(`rev`)·칸·만료일**을 확인한다. 관리자가 `slot remove`나 `slot revoke`로 판번호를 올리면, 소비자 기기에 저장된 모든 키는 다음 접속 때 즉시 만료·삭제된다.
- "잠그기"는 이 브라우저에 보관된 키를 모두 지운다. 다른 탭에 열려 있던 잠긴 페이지도 내려간다.
- 범위 키가 바뀌면(`rotate`) 가지고 있던 예전 키를 버리고 코드를 다시 묻는다.

## 코드를 바꿀 때

```
node scripts/vault_seal.mjs slot add --slot main --scopes me,family,trip   # 같은 이름으로 다시 만들면 코드가 바뀐다
```

- 이것으로 되는 것: 지금의 `keys.json`은 예전 코드로 열리지 않는다.
- 되지 않는 것: 이전 커밋의 `keys.json`은 예전 코드로 여전히 열리고, 거기서 나온 범위 키는 지금의 묶음도 푼다. 예전 코드가 **새어 나갔다면** 범위 키까지 바꿔야 한다.

```
node scripts/vault_seal.mjs rotate --scope me
```

- 범위 키를 새로 만들고 그 범위의 묶음과 목록을 다시 암호화한다. 그 범위를 열던 칸은 다시 만들어야 하고(도구가 명령을 알려 준다), `data`로 봉인한 파일도 다시 봉인한다.
- 중간에 멈췄으면 `git restore vault`로 되돌리고 다시 한다(키 파일은 마지막에 바뀐다).
- 바꾼 뒤에 봉인하는 내용만 지켜진다. 이미 올라간 예전 암호문은 예전 키로 계속 열린다.

## 형식

- 봉투 v2: `{"v":2,"alg":"A256GCM","scope","kid","iv","data"}`. AES-256-GCM, IV 12바이트(암호화할 때마다 새로 뽑는다). 평문은 JSON 객체를 공백으로 블록 배수까지 채운 것이다.
- 인증 데이터(AAD): `zzskm-vault/v2/A256GCM/<범위>/<키 번호>/<파일의 사이트 경로>`. 범위나 키 번호를 고쳐 쓰거나 다른 자리로 옮긴 파일은 풀리지 않는다.
- 열쇠 칸 파일(`keys.json`): `{"v":1,"rev":1,"slots":[...]}`. `rev`는 관리자가 칸을 지우거나 회수할 때마다 1씩 올라가는 판번호다.
- 열쇠 칸: `{"id","kdf":"PBKDF2-SHA256","iterations","salt","expires"?,"keys":{<범위>:{"kid","iv","data"}}}`. 코드(NFC, 앞뒤 공백 제거) → PBKDF2-SHA256 → AES-256-GCM으로 범위 키를 감싼다. 반복 횟수는 10만~500만만 받고 기본은 60만이다. AAD는 `zzskm-vault/slot/v1/<칸>/<범위>/<키 번호>`(만료일이 있으면 뒤에 `/<만료 시각>` 추가)다.
- 목록: `{"v":1,"lists":{<범위>: 봉투({"pages":[{"id","title","summary"}]})}}`
- 묶음: 봉투(`{"type":"page","html"}`)

## 한계와 아직 없는 것

- **같은 출처의 스크립트는 열려 있는 키를 쓸 수 있다.** 이 사이트의 다른 페이지나 그 페이지가 부른 외부 스크립트가 나쁜 코드를 돌리면, 키를 꺼내 가지는 못해도 열려 있는 동안 내용을 풀 수 있다. 잠긴 페이지 자체는 이 출처에서 스크립트를 그대로 돌린다.
- 기억하지 않은 키는 탭을 닫아도 길게는 12시간 보관소에 남는다(다른 탭은 쓰지 않는다). 공용 기기에서는 "잠그기"를 누른다.
- 열어 본 기기를 가진 사람, 브라우저 확장, 화면을 보는 사람은 막지 못한다.
- 열어 본 잠긴 페이지의 제목은 그 기기의 탭과 방문 기록에 남는다.
- 예전 커밋의 파일을 대신 내놓는 것(되돌리기)은 구분하지 못한다. 저장소에 쓸 수 있는 사람만 할 수 있다.
- 서비스 워커가 없다. 잠긴 페이지는 오프라인에서 열리지 않는다.
- garmin-weight의 비공개 기록도 이 모듈(봉투 v2, `me` 범위)로 잠근다. 예전 방식(봉투 v1, 비밀번호)은 화면에서 뺐다(2026-12-22).
- 봉인 도구의 HTML 처리는 완전한 파서가 아니다. `srcset`, `@import`, 모듈 스크립트의 `import`는 고치지 않고 경고만 한다. 봉인한 뒤 한 번 열어 본다.

## 테스트

```
node --test tests/vault_core.test.mjs tests/vault_seal.test.mjs
python -m unittest tests.test_vault_browser
```

- 브라우저 테스트는 Playwright가 있어야 돈다(없으면 건너뛴다). `BROWSER_EXECUTABLE`로 브라우저를 정할 수 있다.
- 테스트의 코드와 키는 모두 테스트용이다(`tests/fixtures/vault/`). 형식을 일부러 바꿨을 때만 `node tests/fixtures/vault/make_fixture.mjs`로 픽스처를 다시 만든다.
- CI(`.github/workflows/vault_tests.yml`)는 실제 금고의 코드와 키를 모른다. 실제 금고는 키 없이 볼 수 있는 것만 본다: `vault/`에 정해진 파일만 있는지, 지금 형식으로 읽히는지.
