import type { PoseMeasurementResult } from './measurement-poc';
import type {
  AiSummary,
  PoseMeasurementSnapshot,
  ScanMetric,
  ScanMode,
  ScanRecord,
  TrendPoint,
} from './types';

interface BuildResultInput {
  isBaseline: boolean;
  mode: ScanMode;
  frontUri?: string;
  sideUri?: string;
  history: ScanRecord[];
  isPro: boolean;
  matchScoreOverride?: number;
  pcsScoreOverride?: number;
  measurement?: PoseMeasurementResult | null;
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

function normalize(seed: number, min: number, max: number) {
  const ratio = (seed % 1000) / 1000;
  return min + ratio * (max - min);
}

function metricStatusFromScore(score: number): ScanMetric['status'] {
  if (score >= 80) return 'good';
  if (score >= 65) return 'watch';
  return 'improve';
}

function buildMetric(
  id: string,
  title: string,
  description: string,
  category: ScanMetric['category'],
  value: number,
  unit: string,
  lockedForFree: boolean,
  isPro: boolean,
  baselineValue?: number,
): ScanMetric {
  return {
    id,
    title,
    description,
    category,
    value,
    unit,
    baselineValue,
    trendDelta: baselineValue === undefined ? undefined : value - baselineValue,
    status: !isPro && lockedForFree ? 'locked' : metricStatusFromScore(value),
    lockedForFree,
  };
}

function findMetricValue(record: ScanRecord | null, id: string) {
  if (!record) return undefined;
  const metric = [...record.bodyMetrics, ...record.postureMetrics].find((item) => item.id === id);
  return metric?.value;
}

function findMetricValueFromCandidates(record: ScanRecord | null, ids: string[]) {
  for (const id of ids) {
    const value = findMetricValue(record, id);
    if (value !== undefined) return value;
  }
  return undefined;
}

function buildAiSummary(bodyMetrics: ScanMetric[], postureMetrics: ScanMetric[]): AiSummary {
  const visibleMetrics = [...bodyMetrics, ...postureMetrics].filter((metric) => metric.status !== 'locked');
  const sorted = [...visibleMetrics].sort((a, b) => b.value - a.value);
  const strongest = sorted[0];
  const weakest = sorted[sorted.length - 1];

  return {
    strength: strongest
      ? `${strongest.title}이(가) 안정적입니다. ${strongest.description}`
      : '기본 자세 흐름이 안정적입니다.',
    improvement: weakest
      ? `${weakest.title} 보정이 우선입니다. 동일한 조명과 거리에서 재측정을 권장합니다.`
      : '재측정으로 추세를 더 확인해보세요.',
    nextAction: '다음 측정까지 같은 복장·같은 거리·같은 시간대 조건을 유지해 주세요.',
  };
}

function makeTrend(history: ScanRecord[], postureScore: number): TrendPoint[] {
  const recent = history
    .slice(0, 3)
    .reverse()
    .map((item, index) => ({
      label: `기록 ${index + 1}`,
      score: item.postureScore,
    }));

  return [...recent, { label: '이번', score: postureScore }];
}

function buildMeasurementSnapshot(
  measurement?: PoseMeasurementResult | null,
): PoseMeasurementSnapshot | undefined {
  if (!measurement) return undefined;
  return {
    source: measurement.source,
    label: measurement.label,
    distanceScale: measurement.distanceScale,
    angles: measurement.angles,
    front: measurement.front,
    side: measurement.side,
  };
}

export function buildPhase1Record(input: BuildResultInput): ScanRecord {
  const seed = hashSeed(
    `${input.mode}:${input.frontUri ?? 'front'}:${input.sideUri ?? 'side'}:${input.history.length}`,
  );
  const baselineRecord = input.history.find((record) => record.isBaseline) ?? null;
  const measurement = input.measurement;

  const shoulder = measurement?.scores.shoulder ?? normalize(seed, 72, 94);
  const pelvis = measurement?.scores.pelvis ?? normalize(seed >> 1, 68, 92);
  const cva = measurement?.scores.cva ?? normalize(seed >> 2, 61, 88);
  const hipTilt = measurement?.scores.hipTilt ?? normalize(seed >> 3, 58, 87);
  const kneeAngle = measurement?.scores.knee ?? normalize(seed >> 4, 56, 85);
  const armLine = measurement?.scores.armLine ?? normalize(seed >> 7, 69, 91);
  const waistLine = measurement?.scores.waistAb ?? normalize(seed >> 8, 66, 89);
  const hipLine = measurement?.scores.hipGlute ?? normalize(seed >> 9, 68, 92);
  const lowerBodyLine = measurement?.scores.lowerBody ?? normalize(seed >> 10, 64, 88);
  const upperBodyLine = measurement?.scores.upperBody ?? shoulder;

  const postureScore =
    measurement?.scores.posture ?? Math.round((shoulder + pelvis + cva + hipTilt + kneeAngle) / 5);
  const matchScore =
    input.matchScoreOverride ?? measurement?.poseMatchScore ?? Math.round(normalize(seed >> 5, 83, 95));
  const pcsScore =
    input.pcsScoreOverride ?? measurement?.pcsScore ?? Math.round(normalize(seed >> 6, 88, 97));

  const bodyMetrics: ScanMetric[] = [
    buildMetric(
      'upper-body-line',
      '상체 라인',
      '상체 폭과 실루엣 흐름을 보는 체형 변화 지표',
      'body',
      Math.round(upperBodyLine),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['upper-body-line', 'shoulder-symmetry']),
    ),
    buildMetric(
      'arm-line',
      '팔 라인',
      '팔 실루엣과 좌우 볼륨감을 간접 비교하는 지표',
      'body',
      Math.round(armLine),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['arm-line', 'shoulder-symmetry']),
    ),
    buildMetric(
      'waist-ab-line',
      '허리 / 복부 라인',
      '허리 라인과 복부 실루엣 변화를 보는 체형 지표',
      'body',
      Math.round(waistLine),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['waist-ab-line', 'posture-score']),
    ),
    buildMetric(
      'hip-glute-line',
      '골반 / 둔부 라인',
      '골반 폭과 둔부 실루엣 흐름을 보는 체형 지표',
      'body',
      Math.round(hipLine),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['hip-glute-line', 'pelvic-balance']),
    ),
    buildMetric(
      'lower-body-line',
      '하체 라인',
      '허벅지와 다리 실루엣 흐름을 보는 체형 지표',
      'body',
      Math.round(lowerBodyLine),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['lower-body-line', 'knee-angle']),
    ),
  ];

  const postureMetrics: ScanMetric[] = [
    buildMetric(
      'shoulder-symmetry',
      '어깨 균형',
      '좌우 어깨 높이와 정렬 안정성을 보는 자세 지표',
      'posture',
      Math.round(shoulder),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['shoulder-symmetry', 'upper-body-line']),
    ),
    buildMetric(
      'pelvic-balance',
      '골반 균형',
      '좌우 골반 기울기와 중심 정렬을 보는 자세 지표',
      'posture',
      Math.round(pelvis),
      '점',
      false,
      input.isPro,
      findMetricValueFromCandidates(baselineRecord, ['pelvic-balance', 'hip-glute-line']),
    ),
    buildMetric(
      'cva',
      'CVA',
      '거북목 경향을 가늠하는 목-어깨 각도 지표',
      'posture',
      Math.round(cva),
      '점',
      false,
      input.isPro,
      findMetricValue(baselineRecord, 'cva'),
    ),
    buildMetric(
      'hip-tilt',
      '고관절 틸트',
      'Phase 1 확장 항목 — 현재는 앱 구조에 반영',
      'posture',
      Math.round(hipTilt),
      '점',
      true,
      input.isPro,
      findMetricValue(baselineRecord, 'hip-tilt'),
    ),
    buildMetric(
      'knee-angle',
      '무릎 각도',
      'Phase 1 확장 항목 — 현재는 앱 구조에 반영',
      'posture',
      Math.round(kneeAngle),
      '점',
      true,
      input.isPro,
      findMetricValue(baselineRecord, 'knee-angle'),
    ),
    buildMetric(
      'posture-score',
      '종합 자세 점수',
      '전체 자세 흐름을 0-100 스케일로 표현',
      'posture',
      postureScore,
      '점',
      false,
      input.isPro,
      baselineRecord?.postureScore,
    ),
  ];

  const aiSummary = buildAiSummary(bodyMetrics, postureMetrics);
  const trend = makeTrend(input.history, postureScore);
  const measurementSnapshot = buildMeasurementSnapshot(measurement);
  const label = input.isBaseline ? '기준 스캔' : `측정 ${input.history.length + 1}`;

  return {
    id: `scan-${Date.now()}`,
    createdAt: new Date().toISOString(),
    label,
    mode: input.mode,
    isBaseline: input.isBaseline,
    matchScore,
    pcsScore,
    postureScore,
    bodyMetrics,
    postureMetrics,
    trend,
    aiSummary,
    measurement: measurementSnapshot,
    photos: {
      front: input.frontUri,
      side: input.sideUri,
    },
  };
}
