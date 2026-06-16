# FormCheck AI

Expo 기반 Phase 1 / PoC 앱입니다.  
기준 스캔, 결과 3탭, 시각화 보강, 웹 실측 PoC, 웹캠 PoC 캡처 경로를 포함합니다.

## 실행

```bash
npm install
npx expo start
```

웹으로 PoC를 볼 때:

```bash
npx expo start --web
```

## 현재 포함된 PoC 범위

- 기준 스캔 / 현재 스캔 분리
- 모드별 baseline 분리 저장
- 결과 3탭
  - Body: 전후 비교 슬라이더 / 윤곽선
  - Posture: 골격선 / 각도 / 컬러존
  - Trend: 추세선 / 신뢰구간 음영
- Web 실측 PoC
  - `@tensorflow-models/pose-detection` 기반 keypoint 추론
  - `H1/H0`, PCS, 포즈 매치율, 각도 카드 실측값 반영
- WebCam PoC
  - 브라우저 `getUserMedia`로 전면/측면 프레임 저장
  - 업로드/모바일 카메라와 별도인 web-only 검증 경로

## WebCam PoC 사용법

1. 웹에서 캡처 화면으로 이동
2. 각 슬롯의 `웹캠 사용 (PoC)` 버튼 선택
3. 미리보기 프레임을 맞춘 뒤 `현재 프레임 저장`
4. 전면/측면 두 장이 준비되면 기존 분석 플로우와 동일하게 진행

참고:

- 웹캠 미리보기는 **저장 프레임과 기준 오버레이가 동일하게 보이도록 비반전(unmirrored)** 으로 표시합니다.
- 이 경로는 **PoC 검증용 별도 버전**입니다.

## 알려진 제약

- 실측 PoC 런타임은 현재 `jsDelivr` UMD 로드를 사용합니다.
  - 인터넷/CSP 환경에 따라 실패할 수 있습니다.
  - 실패 시 앱은 기존 MVP 가이드 점수 경로로 fallback 합니다.
- WebCam 캡처 이미지는 현재 `data URL(base64)` 형태로 세션/로컬 저장소에 들어갑니다.
  - 장기 저장 구조가 아니라 **PoC 검증용**입니다.
- CVA 각도 의미는 후속 보정 예정입니다.
  - 현재는 PoC 실측 각도 노출이 우선입니다.
- MoveNet 측면 안정성은 제한이 있어 측면 프로필 정확도는 BlazePose 계열보다 낮을 수 있습니다.

## 검증

최근 확인 기준:

- `npm run typecheck`
- `npx expo-doctor`

둘 다 통과 상태입니다.
