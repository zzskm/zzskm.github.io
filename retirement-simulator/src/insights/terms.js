import { ASSUMPTIONS } from '../model/assumptions.js';

// 결과 옆의 ?와 아래쪽 용어 설명이 같은 글을 쓴다.
export const TERMS = {
 chance:`수익률이 해마다 오르내린다고 보고 ${ASSUMPTIONS.monteCarlo.runs.toLocaleString()}번 계산했을 때(몬테카를로), 계획 수명까지 한 해도 돈이 모자라지 않은 비율입니다. 오르내리는 폭은 가진 돈의 세부 설정에서 바꿉니다.`,
 gap:'퇴직 후 월 생활비를 이만큼 줄이면 부족한 해가 없어지는 가장 작은 금액입니다. 연금을 받기 전과 받는 동안의 생활비를 똑같이 줄인다고 보고 찾습니다.',
 band:'해마다 수익률이 입력한 값보다 이만큼 낮거나 높을 때 금융자산이 움직이는 범위입니다.',
};
