/* vault/index.html의 화면. 주소에 ?p=<id>가 있으면 그 잠긴 페이지를 열고, 없으면 열린 범위의 목록을 보여 준다.
   잠긴 페이지는 풀어서 이 문서에 그대로 써 넣는다(주소는 vault/?p=<id>로 남는다). */
(function () {
  'use strict';

  const Vault = window.Vault;
  const ID_RE = window.VaultCore.ID_RE;
  const statusEl = document.getElementById('vault-status');
  const entryEl = document.getElementById('vault-entry');
  const listEl = document.getElementById('vault-list');
  const lockEl = document.getElementById('vault-lock');
  const homeEl = document.getElementById('vault-home');

  const pageId = new URLSearchParams(window.location.search).get('p');
  let run = 0; // 늦게 끝난 이전 시도의 결과를 버리는 데 쓴다
  let asking = false;
  let rendered = false; // 잠긴 페이지를 이 문서에 써 넣었는가
  let linkNote = ''; // 주소의 코드가 맞지 않거나 만료됐을 때 입력 칸에 한 번 보여 주는 안내

  function setStatus(text) {
    statusEl.textContent = text;
    statusEl.hidden = !text;
  }

  function clearEntry() {
    asking = false;
    entryEl.replaceChildren();
    entryEl.hidden = true;
  }

  // 숨기기만 하지 않고 지운다. 잠근 뒤에 제목이 문서에 남지 않게 한다.
  function clearList() {
    listEl.replaceChildren();
    listEl.hidden = true;
  }

  function stop(text) {
    clearEntry();
    clearList();
    lockEl.hidden = !Vault.isUnlocked();
    setStatus(text);
  }

  function askCode(given) {
    const note = given || linkNote;
    linkNote = '';
    clearList();
    lockEl.hidden = !Vault.isUnlocked();
    setStatus('');
    if (asking) {
      // 입력 칸은 그대로 두고 안내만 바꾼다(쓰던 것을 지우지 않는다).
      if (note) asking.setMessage(note);
      return;
    }
    entryEl.hidden = false;
    asking = Vault.mountEntry(entryEl, { message: note, onUnlocked: () => start(true) });
    asking.focus();
  }

  // 다른 사이트가 이 화면을 틀 안에 넣어 입력을 가로채지 못하게 한다.
  function framedByOther() {
    if (window.top === window.self) return false;
    try {
      return window.top.location.origin !== window.location.origin;
    } catch {
      return true;
    }
  }

  function render(html) {
    // 잠그면(이 탭에서든 다른 탭에서든) 열려 있던 내용을 화면에서 내린다.
    Vault.onLock(() => window.location.reload());
    rendered = true;
    document.open();
    document.write(html);
    document.close();
  }

  async function showPage(id, justUnlocked) {
    const mine = run;
    if (!ID_RE.test(id)) {
      stop('주소가 올바르지 않습니다.');
      return;
    }
    let html;
    try {
      html = await Vault.openPage(id);
    } catch (error) {
      if (mine !== run) return;
      if (error.code === 'locked') askCode(justUnlocked ? '이 코드로는 이 페이지를 열 수 없습니다.' : '');
      else if (error.code === 'stale') askCode(Vault.message(error));
      else if (error.code === 'expired') askCode('만료되었습니다. 코드를 다시 넣어 주세요.');
      else stop(Vault.message(error));
      return;
    }
    if (mine !== run) return;
    render(html);
  }

  // 목록에 붙이는 범위의 이름. 'trip-2612'처럼 '-' 뒤에 덧붙인 범위는 앞부분의 이름을 쓴다. 모르는 범위는 이름 그대로 보인다.
  const SCOPE_LABELS = { me: '개인', family: '가족', trip: '여행' };
  const scopeLabel = (scope) => SCOPE_LABELS[scope] || SCOPE_LABELS[scope.split('-')[0]] || scope;

  function renderList(pages) {
    const showScope = new Set(pages.map((page) => page.scope)).size > 1;
    const items = pages.map((page) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'vault-list__link';
      link.href = `?p=${page.id}`;
      const title = document.createElement('span');
      title.className = 'vault-list__title';
      title.textContent = page.title;
      link.append(title);
      if (page.summary) {
        const summary = document.createElement('span');
        summary.className = 'vault-list__summary';
        summary.textContent = page.summary;
        link.append(summary);
      }
      if (showScope) {
        const scope = document.createElement('span');
        scope.className = 'vault-list__scope';
        scope.textContent = scopeLabel(page.scope);
        link.append(scope);
      }
      item.append(link);
      return item;
    });
    listEl.replaceChildren(...items);
    listEl.hidden = !items.length;
  }

  async function showList() {
    const mine = run;
    try {
      if (!Vault.isUnlocked()) {
        const notice = Vault.takeNotice();
        const made = await Vault.exists();
        if (mine !== run) return;
        if (made) {
          const note = notice === 'stale' ? '잠금이 바뀌었습니다. 코드를 다시 넣어 주세요.'
            : notice === 'expired' ? '만료되었습니다. 코드를 다시 넣어 주세요.' : '';
          askCode(note);
        } else {
          stop('아직 잠긴 페이지가 없습니다.');
        }
        return;
      }
      const pages = await Vault.listPages();
      if (mine !== run) return;
      if (!Vault.isUnlocked()) {
        // 가진 키가 모두 예전 것이었다.
        askCode('잠금이 바뀌었습니다. 코드를 다시 넣어 주세요.');
        return;
      }
      clearEntry();
      lockEl.hidden = false;
      renderList(pages);
      setStatus(pages.length ? '' : '아직 잠긴 페이지가 없습니다.');
    } catch (error) {
      if (mine !== run) return;
      stop(Vault.message(error));
    }
  }

  async function start(justUnlocked) {
    if (rendered) return;
    run += 1;
    const mine = run;
    await Vault.ready();
    if (mine !== run) return;
    const linkErr = Vault.takeLinkError();
    if (linkErr) {
      if (linkErr.code === 'code') {
        linkNote = '이 주소로는 열 수 없습니다. 코드를 넣어 주세요.';
      } else if (linkErr.code === 'expired') {
        linkNote = '만료된 주소입니다. 코드를 넣어 주세요.';
      } else if (!Vault.isUnlocked()) {
        stop(Vault.message(linkErr));
        return;
      }
    }
    const unlockedByLink = Vault.takeLinkUnlocked();
    if (pageId !== null) await showPage(pageId, justUnlocked === true || unlockedByLink);
    else await showList();
  }

  if (framedByOther()) {
    stop('다른 사이트 안에서는 열 수 없습니다.');
    return;
  }

  homeEl.hidden = pageId === null;
  lockEl.addEventListener('click', async () => {
    lockEl.disabled = true;
    const cleared = await Vault.lock();
    lockEl.disabled = false;
    if (!cleared) setStatus('보관된 키를 지우지 못했습니다. 브라우저의 사이트 데이터를 지워 주세요.');
  });
  // 잠갔을 때(어느 탭에서든)와 다른 탭에서 열었을 때 화면을 다시 맞춘다. 이 탭에서 연 것은 입력 칸이 직접 알려 준다.
  window.addEventListener('vault:change', (event) => {
    const { type, local } = event.detail;
    if (type === 'lock') {
      clearEntry();
      start(false);
    } else if (!local) {
      start(false);
    }
  });
  start(false);
})();
