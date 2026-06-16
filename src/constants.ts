import type { OnboardingSlide } from './types';

export const DISMISSAL_COPY =
  '본 앱은 건강 및 자세에 대한 참고 정보를 제공하며, 의료 진단·치료를 대체하지 않습니다. 건강 관련 결정은 전문 의료진과 상의하세요.';

export const ONBOARDING_SLIDES: OnboardingSlide[] = [
  {
    title: '몸 변화를 눈으로 확인하는 기준 스캔',
    subtitle: '첫 사진을 기준으로 이후 변화를 같은 규칙으로 비교합니다.',
    bullets: [
      '기준 스캔과 현재 스캔을 분리 저장',
      '기준 사진 오버레이 가이드로 자세 정렬',
      '무료 4주 히스토리, Pro는 무제한 히스토리',
    ],
  },
  {
    title: '자세 분석 6항목 + 3탭 결과',
    subtitle: 'Phase 1 기준 핵심 분석 항목과 결과 UX를 먼저 구현했습니다.',
    bullets: [
      'CVA / 어깨 비대칭 / 골반 기울기',
      '고관절 틸트 / 무릎 각도 / 종합 점수',
      '체형 · 자세 · 추세 3탭 결과',
    ],
  },
  {
    title: '온디바이스 우선 + 클라우드 동기화 기본 OFF',
    subtitle: '법적/개인정보 요구사항을 Phase 1 구조에 반영했습니다.',
    bullets: [
      '연령 제한 14세 이상',
      '클라우드 동기화는 명시적 동의 후 ON',
      '결과 화면과 설정 화면에 면책 문구 노출',
    ],
  },
];

export const MIRROR_GUIDES = [
  '좌우 반전이 자동 보정되는 전신 거울 모드입니다.',
  '어깨와 골반이 수평이 되도록 거울 정중앙에 섭니다.',
  '전면 1장 + 측면 1장을 촬영합니다.',
  '몸에 맞는 복장과 균일한 조명을 권장합니다.',
];

export const TRIPOD_GUIDES = [
  '삼각대/거치대 + 10초 타이머 모드입니다.',
  '권장 거리 2m, 카메라 높이는 배꼽 부근입니다.',
  '전면 1장 + 측면 1장을 촬영합니다.',
  '기준 스캔과 동일한 구도·복장·조명을 맞추는 것이 중요합니다.',
];

export const RESULT_TABS = [
  { id: 'body', label: '체형 변화' },
  { id: 'posture', label: '자세 분석' },
  { id: 'trend', label: '추세' },
] as const;
