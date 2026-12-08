// 잠금 테스트용. 본문 끝에서 불려 #marker를 볼 수 있다. '</script>'는 묶을 때 바뀌어야 한다.
document.documentElement.dataset.external = document.getElementById('marker') ? 'ran' : 'early';
window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.dataset.dcl = 'fired';
});
