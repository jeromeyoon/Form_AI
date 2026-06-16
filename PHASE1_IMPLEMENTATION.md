# FormCheck AI Phase 1 구현 메모

## 구현 범위

- Expo 기반 모바일 앱 뼈대 구성
- Phase 1 핵심 플로우 구현
  - 온보딩 3화면
  - 연령 제한(14세 이상) 체크
  - 클라우드 동기화 기본 OFF
  - 기준 스캔 / 현재 스캔 분리
  - 촬영 모드 2종(거울 / 삼각대)
  - 촬영 가이드 화면
  - 전면/측면 사진 촬영 또는 앨범 선택
  - 6개 분석 항목 구조
  - 결과 3탭(체형 / 자세 / 추세)
  - AI 코멘트 카드
  - Free / Pro 차등 구조
  - 설정 / 개인정보 / 면책 화면

## PRD 매핑

### A. 기준 스캔 가이드 시스템
- 기준 스캔과 현재 스캔 흐름 분리
- 기준 스캔 등록 후 baselineScanId 저장
- PCS / match score 구조 반영

### B. 촬영 모드 2종
- Mode 1: 거울
- Mode 2: 거치대 + 10초 타이머(현재 UI/플로우 우선 구현)

### C. 스캔 가이드 UI
- 모드별 가이드 문구
- 전면 / 측면 촬영 분리
- 기준 스캔 / 현재 스캔 텍스트 분리

### D. 자세 분석 6항목
- 어깨 비대칭
- 골반 균형
- CVA
- 고관절 틸트
- 무릎 각도
- 종합 자세 점수

### E. 시각화 3탭
- 체형 변화
- 자세 분석
- 추세

### F. AI 코멘트
- 강점 1개
- 개선 1개
- 다음 행동 1개

### G. 온보딩
- 3개 화면
- 기준 사진 개념 설명
- 면책 문구 노출

### H. 계정 / 결제
- 로컬 프로필 구조
- Pro 잠금/해제 데모
- RevenueCat 실제 연동은 후속 작업

## 아직 데모/구조 단계인 항목

- 실제 MediaPipe / TFLite 기반 측정 엔진
- RN Skia 또는 Vision Camera 오버레이
- Supabase Auth 실연동
- RevenueCat 실결제 연동
- AES-256 실제 사진 암호화 저장
- App Store 제출용 메타데이터/카피

## 실행

```bash
npm install
npm run start
```

권장 추가 설치:

```bash
npx expo install expo-image-picker @react-native-async-storage/async-storage
```
