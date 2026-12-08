// 잠금 테스트용. <head>에서 defer로 불린다. 묶을 때 본문 끝으로 옮기지 않으면 #out이 아직 없어 실패한다.
document.getElementById('out').textContent = 'late-script-ran';
