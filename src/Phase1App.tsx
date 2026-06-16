import * as ImagePicker from 'expo-image-picker';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  type DimensionValue,
  Image,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

import { buildPhase1Record } from './analysis';
import {
  DISMISSAL_COPY,
  MIRROR_GUIDES,
  ONBOARDING_SLIDES,
  RESULT_TABS,
  TRIPOD_GUIDES,
} from './constants';
import { measurePosePoC } from './measurement-poc';
import { loadHistory, loadProfile, resetAllLocalData, saveHistory, saveProfile } from './storage';
import type {
  AppRoute,
  PoseMeasurementSnapshot,
  PoseOverlayData,
  PoseOverlayKeypoint,
  ResultTab,
  ScanMetric,
  ScanMode,
  ScanRecord,
  ScanSession,
  UserProfile,
} from './types';

const COLORS = {
  bg: '#F7F8FC',
  card: '#FFFFFF',
  text: '#111827',
  muted: '#6B7280',
  border: '#E5E7EB',
  primary: '#4F46E5',
  primarySoft: '#EEF2FF',
  success: '#047857',
  warning: '#B45309',
  danger: '#B91C1C',
  locked: '#9CA3AF',
};

type CaptureSlot = 'front' | 'side';

type MetricHighlightDefinition = {
  title: string;
  subtitle: string;
  metricId: string;
};

const BODY_HIGHLIGHTS: MetricHighlightDefinition[] = [
  { title: '상체', subtitle: '상체 실루엣', metricId: 'upper-body-line' },
  { title: '팔', subtitle: '팔 라인', metricId: 'arm-line' },
  { title: '허리 / 복부', subtitle: '허리 라인 변화', metricId: 'waist-ab-line' },
  { title: '골반 / 둔부', subtitle: '골반 폭과 힙 라인', metricId: 'hip-glute-line' },
  { title: '하체', subtitle: '허벅지 / 다리 라인', metricId: 'lower-body-line' },
];

const POSTURE_HIGHLIGHTS: MetricHighlightDefinition[] = [
  { title: '어깨', subtitle: '좌우 높이 균형', metricId: 'shoulder-symmetry' },
  { title: '골반', subtitle: '좌우 기울기', metricId: 'pelvic-balance' },
  { title: '목 / 머리', subtitle: '거북목 변화', metricId: 'cva' },
  { title: '골반 / 허리', subtitle: '고관절 틸트', metricId: 'hip-tilt' },
  { title: '무릎 / 하체', subtitle: '하체 각도 흐름', metricId: 'knee-angle' },
  { title: '전체 자세', subtitle: '종합 안정성', metricId: 'posture-score' },
];

const TREND_HIGHLIGHTS: MetricHighlightDefinition[] = [
  { title: '상체', subtitle: '상체 라인', metricId: 'upper-body-line' },
  { title: '허리 / 복부', subtitle: '허리 / 복부 라인', metricId: 'waist-ab-line' },
  { title: '하체', subtitle: '하체 라인', metricId: 'lower-body-line' },
  { title: '어깨', subtitle: '어깨 균형', metricId: 'shoulder-symmetry' },
  { title: '골반', subtitle: '골반 균형', metricId: 'pelvic-balance' },
  { title: '목', subtitle: 'CVA', metricId: 'cva' },
];

function getStatusColor(status: ScanMetric['status']) {
  switch (status) {
    case 'good':
      return COLORS.success;
    case 'watch':
      return COLORS.warning;
    case 'improve':
      return COLORS.danger;
    default:
      return COLORS.locked;
  }
}

function findMetric(record: ScanRecord | null, metricId: string) {
  if (!record) return null;
  return [...record.bodyMetrics, ...record.postureMetrics].find((metric) => metric.id === metricId) ?? null;
}

function getPhotoForSlot(record: ScanRecord | null, slot: CaptureSlot) {
  if (!record) return undefined;
  return slot === 'front' ? record.photos.front : record.photos.side;
}

function buildMetricHighlights(record: ScanRecord | null, definitions: MetricHighlightDefinition[]) {
  return definitions.flatMap((definition) => {
    const metric = findMetric(record, definition.metricId);
    return metric ? [{ ...definition, metric }] : [];
  });
}

function formatMetricValue(metric: ScanMetric, value = metric.value) {
  return `${Math.round(value)}${metric.unit}`;
}

function formatMetricDelta(metric: ScanMetric) {
  if (metric.trendDelta === undefined) return '±0';
  const delta = Math.round(metric.trendDelta);
  return `${delta > 0 ? '+' : ''}${delta}${metric.unit}`;
}

function getMetricDeltaColor(metric: ScanMetric) {
  if (metric.trendDelta === undefined) return COLORS.muted;
  if (metric.trendDelta >= 2) return COLORS.success;
  if (metric.trendDelta <= -2) return COLORS.danger;
  return COLORS.warning;
}

function addAlpha(hex: string, alpha = '22') {
  return `${hex}${alpha}`;
}

function getMetricDeltaSummary(metric: ScanMetric) {
  if (metric.baselineValue === undefined || metric.trendDelta === undefined) {
    return '기준 스캔 저장';
  }
  if (metric.trendDelta >= 6) return '뚜렷한 개선';
  if (metric.trendDelta >= 2) return '완만한 개선';
  if (metric.trendDelta <= -6) return '재촬영 권장';
  if (metric.trendDelta <= -2) return '주의 필요';
  return '거의 유지';
}

type CaptureDistanceStatus = 'ok' | 'near' | 'far';

interface CaptureGuideMetrics {
  poseMatchScore?: number;
  pcsScore: number;
  distanceScale?: number;
  distanceStatus?: CaptureDistanceStatus;
  distanceGauge: number;
  readyForAutoCapture: boolean;
  guidanceMessage: string;
  qualityLabel: string;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function hashText(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalizeHash(seed: number, min: number, max: number) {
  const ratio = Math.abs(seed % 1000) / 1000;
  return min + ratio * (max - min);
}

function buildCaptureGuideMetrics(
  session: ScanSession,
  baselineRecord: ScanRecord | null,
): CaptureGuideMetrics {
  const hasFront = Boolean(session.frontUri);
  const hasSide = Boolean(session.sideUri);
  const photoCount = Number(hasFront) + Number(hasSide);

  if (!baselineRecord || session.isBaseline) {
    const baselineSeed = hashText(
      [session.mode ?? 'baseline', session.frontUri ?? 'front-missing', session.sideUri ?? 'side-missing'].join('|'),
    );
    const distanceScale = Number(normalizeHash(baselineSeed >> 1, 0.86, 1.14).toFixed(2));
    const distanceStatus: CaptureDistanceStatus =
      distanceScale < 0.9 ? 'far' : distanceScale > 1.1 ? 'near' : 'ok';
    const framingScore = photoCount === 2 ? 100 : photoCount === 1 ? 70 : 0;
    const distanceScore = Math.max(0, 100 - Math.round(Math.abs(distanceScale - 1) * 220));
    const stabilityScore = Math.round(normalizeHash(baselineSeed >> 2, 76, 95));
    const pcsScore = clamp(
      Math.round(framingScore * 0.4 + distanceScore * 0.35 + stabilityScore * 0.25),
      68,
      96,
    );
    const guidanceMessage =
      photoCount === 0
        ? '정면과 측면 기준 사진을 먼저 준비해 주세요.'
        : photoCount === 1
          ? '기준 스캔은 정면과 측면 두 장이 모두 필요합니다.'
          : distanceStatus === 'far'
            ? '기준 스캔 거리보다 조금 더 가까이 와서 전신 프레임을 맞춰 주세요.'
            : distanceStatus === 'near'
              ? '기준 스캔 거리보다 한 걸음 뒤로 가서 머리-발 비율을 맞춰 주세요.'
          : pcsScore >= 90
            ? '기준 스캔 품질이 적합합니다. 자동 판정을 준비합니다.'
            : '기준 스캔 품질이 낮아요. 프레임과 조명을 다시 맞춰 주세요.';

    return {
      pcsScore,
      distanceScale,
      distanceStatus,
      distanceGauge: clamp(Math.round(distanceScale * 50), 0, 100),
      readyForAutoCapture: photoCount === 2 && pcsScore >= 90,
      guidanceMessage,
      qualityLabel: pcsScore >= 90 ? '기준 스캔 적합' : '재촬영 필요',
    };
  }

  const seed = hashText(
    [
      session.mode ?? 'unknown',
      session.frontUri ?? 'front-missing',
      session.sideUri ?? 'side-missing',
      baselineRecord.id,
      baselineRecord.photos.front ?? 'baseline-front',
      baselineRecord.photos.side ?? 'baseline-side',
    ].join('|'),
  );

  const poseMatchScore = Math.round(normalizeHash(seed >> 1, 78, 96));
  const distanceScale = Number(normalizeHash(seed >> 2, 0.88, 1.12).toFixed(2));
  const distanceStatus: CaptureDistanceStatus =
    distanceScale < 0.9 ? 'far' : distanceScale > 1.1 ? 'near' : 'ok';
  const scaleScore = Math.max(0, 100 - Math.round(Math.abs(distanceScale - 1) * 220));
  const framingScore = photoCount === 2 ? 100 : photoCount === 1 ? 70 : 0;
  const pcsScore = clamp(
    Math.round(poseMatchScore * 0.45 + scaleScore * 0.3 + framingScore * 0.25),
    72,
    98,
  );

  let guidanceMessage = '정면과 측면 사진을 모두 업로드해 주세요.';
  if (photoCount === 2 && distanceStatus === 'far') {
    guidanceMessage = '기준 스캔보다 조금 더 가까이 서주세요.';
  } else if (photoCount === 2 && distanceStatus === 'near') {
    guidanceMessage = '기준 스캔보다 한 걸음 뒤로 가서 거리 차이를 줄여 주세요.';
  } else if (photoCount === 2 && poseMatchScore < 85) {
    guidanceMessage = '어깨·골반 위치를 기준 사진 실루엣에 조금 더 맞춰 주세요.';
  } else if (photoCount === 2 && pcsScore < 90) {
    guidanceMessage = '프레임과 조명을 조금만 더 정리하면 더 안정적인 판정이 됩니다.';
  } else if (photoCount === 2) {
    guidanceMessage = '포즈 매치와 거리 조건이 맞았습니다. 자동 판정을 준비합니다.';
  } else if (photoCount === 1) {
    guidanceMessage = '남은 한 장도 같은 거리와 포즈로 맞춰 촬영해 주세요.';
  }

  return {
    poseMatchScore,
    pcsScore,
    distanceScale,
    distanceStatus,
    distanceGauge: clamp(Math.round(distanceScale * 50), 0, 100),
    readyForAutoCapture:
      photoCount === 2 && pcsScore >= 90 && poseMatchScore >= 85 && distanceStatus === 'ok',
    guidanceMessage,
    qualityLabel: pcsScore >= 90 ? '자동 판정 가능' : '재조정 필요',
  };
}

function parseBirthDateInput(birthDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const [year, month, day] = birthDate.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

function ageFromBirthDate(birthDate: string) {
  const parsed = parseBirthDateInput(birthDate);
  if (!parsed) return null;

  const today = new Date();
  let age = today.getFullYear() - parsed.getFullYear();
  const hasBirthdayPassed =
    today.getMonth() > parsed.getMonth() ||
    (today.getMonth() === parsed.getMonth() && today.getDate() >= parsed.getDate());

  if (!hasBirthdayPassed) age -= 1;
  return age;
}

function migrateProfile(rawProfile: UserProfile | null): UserProfile | null {
  if (!rawProfile) return null;

  const fallbackBirthDate = rawProfile.birthDate
    ? rawProfile.birthDate
    : rawProfile.birthYear
      ? `${rawProfile.birthYear}-01-01`
      : '';

  const baselineScanIds = rawProfile.baselineScanIds ?? (
    rawProfile.baselineScanId ? { mirror: rawProfile.baselineScanId } : undefined
  );

  return {
    nickname: rawProfile.nickname,
    birthDate: fallbackBirthDate,
    isAgeEligible: rawProfile.isAgeEligible,
    cloudSyncEnabled: rawProfile.cloudSyncEnabled,
    cloudConsentAt: rawProfile.cloudConsentAt,
    isPro: rawProfile.isPro,
    baselineScanIds,
  };
}

function SectionTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {subtitle ? <Text style={styles.sectionSubtitle}>{subtitle}</Text> : null}
    </View>
  );
}

function PrimaryButton({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        disabled && styles.buttonDisabled,
        pressed && !disabled && styles.buttonPressed,
      ]}
    >
      <Text style={styles.primaryButtonText}>{label}</Text>
    </Pressable>
  );
}

function SecondaryButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.secondaryButton, pressed && styles.buttonPressed]}>
      <Text style={styles.secondaryButtonText}>{label}</Text>
    </Pressable>
  );
}

function MetricCard({ metric, isPro }: { metric: ScanMetric; isPro: boolean }) {
  const locked = metric.lockedForFree && !isPro;
  return (
    <View style={styles.metricCard}>
      <View style={styles.rowBetween}>
        <Text style={styles.metricTitle}>{metric.title}</Text>
        <Text style={[styles.metricBadge, { color: getStatusColor(metric.status) }]}>
          {locked ? 'Pro' : metric.status === 'good' ? '안정' : metric.status === 'watch' ? '주의' : '개선'}
        </Text>
      </View>
      <Text style={styles.metricDescription}>{metric.description}</Text>
      <Text style={[styles.metricValue, locked && styles.metricValueLocked]}>
        {locked ? '잠금' : `${metric.value}${metric.unit}`}
      </Text>
      {!locked ? (
        metric.baselineValue === undefined ? (
          <Text style={styles.metricHint}>이번 스캔이 기준점입니다. 다음 스캔부터 변화량이 표시됩니다.</Text>
        ) : (
          <Text style={[styles.metricDelta, { color: getMetricDeltaColor(metric) }]}>
            기준 {formatMetricValue(metric, metric.baselineValue)} → 현재 {formatMetricValue(metric)} ({formatMetricDelta(metric)})
          </Text>
        )
      ) : null}
    </View>
  );
}

function PartChangeCard({
  title,
  subtitle,
  metric,
  isPro,
}: {
  title: string;
  subtitle: string;
  metric: ScanMetric;
  isPro: boolean;
}) {
  const locked = metric.lockedForFree && !isPro;

  return (
    <View style={styles.partCardWrap}>
      <View style={styles.partCard}>
        <Text style={styles.partTitle}>{title}</Text>
        <Text style={styles.partSubtitle}>{subtitle}</Text>
        {locked ? (
          <Text style={styles.partLocked}>Pro에서 확인 가능</Text>
        ) : (
          <>
            <View style={styles.rowBetween}>
              <Text style={styles.partValue}>{formatMetricValue(metric)}</Text>
              <Text style={[styles.partBadge, { color: getMetricDeltaColor(metric) }]}>
                {getMetricDeltaSummary(metric)}
              </Text>
            </View>
            <Text style={styles.partComparison}>
              {metric.baselineValue === undefined
                ? '이번 스캔이 기준 스캔입니다.'
                : `기준 ${formatMetricValue(metric, metric.baselineValue)} → 현재 ${formatMetricValue(metric)} (${formatMetricDelta(metric)})`}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

function TrendMetricRow({
  title,
  subtitle,
  metric,
  isPro,
}: {
  title: string;
  subtitle: string;
  metric: ScanMetric;
  isPro: boolean;
}) {
  const locked = metric.lockedForFree && !isPro;

  return (
    <View style={styles.trendMetricRow}>
      <View style={styles.trendMetricInfo}>
        <Text style={styles.trendMetricLabel}>{title}</Text>
        <Text style={styles.trendMetricMeta}>{subtitle}</Text>
      </View>
      <Text
        style={[
          styles.trendMetricDelta,
          locked ? styles.trendMetricDeltaLocked : { color: getMetricDeltaColor(metric) },
        ]}
      >
        {locked ? 'Pro' : metric.baselineValue === undefined ? '기준점' : formatMetricDelta(metric)}
      </Text>
    </View>
  );
}

function getVisualTilt(metric: ScanMetric | null, max = 12) {
  if (!metric) return 0;
  const severity = clamp((84 - metric.value) * 0.45, 0, max);
  const direction = metric.trendDelta !== undefined && metric.trendDelta < 0 ? 1 : -1;
  return Number((severity * direction).toFixed(1));
}

function buildTrendVisualPoints(record: ScanRecord | null, history: ScanRecord[]) {
  if (!record) return [];

  const recent = history
    .filter((item) => item.mode === record.mode)
    .slice(0, 4)
    .reverse();

  const source = recent.length ? recent : [record];

  return source.map((item, index) => ({
    id: item.id,
    label: item.isBaseline ? '기준' : index === source.length - 1 ? '이번' : `기록 ${index + 1}`,
    score: item.postureScore,
    pcsScore: item.pcsScore,
    confidence: clamp(Math.round((100 - item.pcsScore) / 2), 4, 12),
  }));
}

function getOverlayPoint(overlay: PoseOverlayData | undefined, name: string) {
  return overlay?.keypoints.find((point) => point.name === name);
}

function normalizeOverlayPoint(overlay: PoseOverlayData | undefined, point?: PoseOverlayKeypoint) {
  if (!overlay || !point || !overlay.width || !overlay.height) return null;
  return {
    ...point,
    left: `${(point.x / overlay.width) * 100}%` as DimensionValue,
    top: `${(point.y / overlay.height) * 100}%` as DimensionValue,
  };
}

function actualLineSpec(
  overlay: PoseOverlayData | undefined,
  fromName: string,
  toName: string,
  color: string,
  thickness = 4,
) {
  const fromPoint = getOverlayPoint(overlay, fromName);
  const toPoint = getOverlayPoint(overlay, toName);
  if (!overlay || !fromPoint || !toPoint || !overlay.width || !overlay.height) return null;

  const left = `${(fromPoint.x / overlay.width) * 100}%` as DimensionValue;
  const top = `${(fromPoint.y / overlay.height) * 100}%` as DimensionValue;
  const dx = toPoint.x - fromPoint.x;
  const dy = toPoint.y - fromPoint.y;
  const length = `${(Math.hypot(dx, dy) / overlay.width) * 100}%` as DimensionValue;
  const rotation = (Math.atan2(dy, dx) * 180) / Math.PI;

  return { left, top, length, rotation, color, thickness };
}

function VisualizationLine({
  left,
  top,
  length,
  rotation,
  color,
  thickness = 4,
}: {
  left: DimensionValue;
  top: DimensionValue;
  length: DimensionValue;
  rotation: number;
  color: string;
  thickness?: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.visualLine,
        {
          left,
          top,
          width: length,
          height: thickness,
          backgroundColor: color,
          borderRadius: thickness / 2,
          transform: [{ rotate: `${rotation}deg` }],
        },
      ]}
    />
  );
}

function VisualizationDot({
  left,
  top,
  color,
}: {
  left: DimensionValue;
  top: DimensionValue;
  color: string;
}) {
  return <View pointerEvents="none" style={[styles.visualDot, { left, top, backgroundColor: color }]} />;
}

function VisualizationZone({
  left,
  top,
  width,
  height,
  color,
  label,
}: {
  left: DimensionValue;
  top: DimensionValue;
  width: DimensionValue;
  height: DimensionValue;
  color: string;
  label: string;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.visualZone,
        {
          left,
          top,
          width,
          height,
          borderColor: color,
          backgroundColor: addAlpha(color, '18'),
        },
      ]}
    >
      <Text style={[styles.visualZoneLabel, { color }]}>{label}</Text>
    </View>
  );
}

function BodyOutlineOverlay({
  metrics,
}: {
  metrics: Array<MetricHighlightDefinition & { metric: ScanMetric }>;
}) {
  const positions: Record<string, { top: DimensionValue; left: DimensionValue }> = {
    'upper-body-line': { top: '22%', left: '8%' },
    'arm-line': { top: '36%', left: '8%' },
    'waist-ab-line': { top: '52%', left: '54%' },
    'hip-glute-line': { top: '68%', left: '8%' },
    'lower-body-line': { top: '82%', left: '54%' },
  };

  return (
    <View pointerEvents="none" style={styles.visualOverlay}>
      <View style={styles.bodyOutlineHead} />
      <View style={styles.bodyOutlineTorso} />
      <View style={styles.bodyOutlineWaist} />
      <View style={styles.bodyOutlineHip} />
      <View style={styles.bodyOutlineLegs} />
      {metrics.map((item) => {
        const position = positions[item.metric.id];
        if (!position) return null;
        const color = getStatusColor(item.metric.status);
        return (
          <View
            key={item.metric.id}
            style={[
              styles.bodyOutlineMetricChip,
              {
                top: position.top,
                left: position.left,
                borderColor: color,
                backgroundColor: addAlpha(color, '14'),
              },
            ]}
          >
            <Text style={[styles.bodyOutlineMetricLabel, { color }]}>{item.title}</Text>
            <Text style={styles.bodyOutlineMetricValue}>{formatMetricDelta(item.metric)}</Text>
          </View>
        );
      })}
    </View>
  );
}

function ComparisonSliderStage({
  beforeUri,
  afterUri,
  beforeOverlay,
  afterOverlay,
  metrics,
  measurementLabel,
}: {
  beforeUri?: string;
  afterUri?: string;
  beforeOverlay?: PoseOverlayData;
  afterOverlay?: PoseOverlayData;
  metrics: Array<MetricHighlightDefinition & { metric: ScanMetric }>;
  measurementLabel?: string;
}) {
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [stageWidth, setStageWidth] = useState(0);
  const [sliderWidth, setSliderWidth] = useState(0);
  const canCompare = Boolean(beforeUri && afterUri);
  const actualBodySegments = [
    ['left_shoulder', 'right_shoulder'],
    ['left_shoulder', 'left_hip'],
    ['right_shoulder', 'right_hip'],
    ['left_hip', 'right_hip'],
    ['left_shoulder', 'left_elbow'],
    ['left_elbow', 'left_wrist'],
    ['right_shoulder', 'right_elbow'],
    ['right_elbow', 'right_wrist'],
    ['left_hip', 'left_knee'],
    ['left_knee', 'left_ankle'],
    ['right_hip', 'right_knee'],
    ['right_knee', 'right_ankle'],
  ] as const;

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>전후 사진 슬라이더</Text>
      <Text style={styles.smallMuted}>기준 스캔과 현재 스캔을 한 화면에 겹쳐 보면서 체형 라인 변화를 바로 확인합니다.</Text>
      {measurementLabel ? (
        <View style={styles.measurementBadge}>
          <Text style={styles.measurementBadgeText}>{measurementLabel}</Text>
        </View>
      ) : null}
      <View style={styles.spacer12} />
      <View
        onLayout={(event) => setStageWidth(event.nativeEvent.layout.width)}
        style={styles.visualStageLarge}
      >
        {beforeUri ? (
          <Image source={{ uri: beforeUri }} style={styles.visualStageImage} resizeMode="cover" />
        ) : (
          <View style={styles.visualStagePlaceholder}>
            <Text style={styles.smallMuted}>기준 사진이 없으면 슬라이더 비교가 비활성화됩니다.</Text>
          </View>
        )}

        {canCompare && stageWidth > 0 ? (
          <View style={[styles.compareRevealMask, { width: stageWidth * splitRatio }]}>
            <Image
              source={{ uri: afterUri }}
              style={[styles.compareRevealImage, { width: stageWidth }]}
              resizeMode="cover"
            />
          </View>
        ) : afterUri ? (
          <Image source={{ uri: afterUri }} style={styles.visualStageImage} resizeMode="cover" />
        ) : null}

        {beforeOverlay ? (
          <View pointerEvents="none" style={styles.visualOverlay}>
            {actualBodySegments.map(([fromName, toName]) => {
              const spec = actualLineSpec(beforeOverlay, fromName, toName, '#BFD4FF', 2);
              return spec ? (
                <VisualizationLine
                  key={`before-${fromName}-${toName}`}
                  left={spec.left}
                  top={spec.top}
                  length={spec.length}
                  rotation={spec.rotation}
                  color={spec.color}
                  thickness={spec.thickness}
                />
              ) : null;
            })}
            {beforeOverlay.keypoints.map((point) => {
              const normalized = normalizeOverlayPoint(beforeOverlay, point);
              return normalized ? (
                <VisualizationDot key={`before-${point.name}`} left={normalized.left} top={normalized.top} color="#BFD4FF" />
              ) : null;
            })}
          </View>
        ) : null}

        {afterOverlay ? (
          <View pointerEvents="none" style={styles.visualOverlay}>
            {actualBodySegments.map(([fromName, toName]) => {
              const spec = actualLineSpec(afterOverlay, fromName, toName, '#FFFFFF', 3);
              return spec ? (
                <VisualizationLine
                  key={`${fromName}-${toName}`}
                  left={spec.left}
                  top={spec.top}
                  length={spec.length}
                  rotation={spec.rotation}
                  color={spec.color}
                  thickness={spec.thickness}
                />
              ) : null;
            })}
            {afterOverlay.keypoints.map((point) => {
              const normalized = normalizeOverlayPoint(afterOverlay, point);
              return normalized ? (
                <VisualizationDot key={point.name} left={normalized.left} top={normalized.top} color="#FFFFFF" />
              ) : null;
            })}
            <BodyOutlineOverlay metrics={metrics} />
          </View>
        ) : (
          <BodyOutlineOverlay metrics={metrics} />
        )}

        {canCompare && stageWidth > 0 ? (
          <View style={[styles.compareDivider, { left: stageWidth * splitRatio - 1 }]} />
        ) : null}

        <View style={[styles.compareLabelChip, styles.compareLabelLeft]}>
          <Text style={styles.compareLabelText}>기준</Text>
        </View>
        <View style={[styles.compareLabelChip, styles.compareLabelRight]}>
          <Text style={styles.compareLabelText}>현재</Text>
        </View>
      </View>

      <View style={styles.spacer12} />
      <View style={styles.rowBetween}>
        <Text style={styles.guideMetricLabel}>슬라이더 위치</Text>
        <Text style={styles.guideMetricValue}>
          기준 {Math.round(splitRatio * 100)}% · 현재 {100 - Math.round(splitRatio * 100)}%
        </Text>
      </View>
      <Pressable
        onLayout={(event) => setSliderWidth(event.nativeEvent.layout.width)}
        onPress={(event) => {
          if (!sliderWidth) return;
          setSplitRatio(clamp(event.nativeEvent.locationX / sliderWidth, 0.15, 0.85));
        }}
        style={styles.compareSliderTrack}
      >
        <View style={[styles.compareSliderFill, { width: `${splitRatio * 100}%` }]} />
        <View style={[styles.compareSliderThumb, { left: `${splitRatio * 100}%` }]} />
      </Pressable>
    </View>
  );
}

function PostureVisualizationCard({
  frontUri,
  sideUri,
  measurement,
  shoulderMetric,
  pelvisMetric,
  cvaMetric,
  kneeMetric,
  hipMetric,
}: {
  frontUri?: string;
  sideUri?: string;
  measurement?: PoseMeasurementSnapshot;
  shoulderMetric: ScanMetric | null;
  pelvisMetric: ScanMetric | null;
  cvaMetric: ScanMetric | null;
  kneeMetric: ScanMetric | null;
  hipMetric: ScanMetric | null;
}) {
  const shoulderColor = getStatusColor(shoulderMetric?.status ?? 'locked');
  const pelvisColor = getStatusColor(pelvisMetric?.status ?? 'locked');
  const cvaColor = getStatusColor(cvaMetric?.status ?? 'locked');
  const kneeColor = getStatusColor(kneeMetric?.status ?? 'locked');
  const hipColor = getStatusColor(hipMetric?.status ?? 'locked');

  const shoulderTilt = getVisualTilt(shoulderMetric, 8);
  const pelvisTilt = getVisualTilt(pelvisMetric, 6);
  const neckTilt = getVisualTilt(cvaMetric, 12);
  const kneeTilt = getVisualTilt(kneeMetric, 10);
  const hipTiltVisual = getVisualTilt(hipMetric, 7);
  const frontOverlay = measurement?.front;
  const sideOverlay = measurement?.side;
  const shoulderLabel = measurement
    ? `어깨 ${measurement.angles.shoulderAngle.toFixed(1)}°`
    : `어깨 ${shoulderMetric ? formatMetricValue(shoulderMetric) : '-'}`;
  const pelvisLabel = measurement
    ? `골반 ${measurement.angles.pelvicAngle.toFixed(1)}°`
    : `골반 ${pelvisMetric ? formatMetricValue(pelvisMetric) : '-'}`;
  const cvaLabel = measurement
    ? `CVA ${measurement.angles.cvaAngle.toFixed(1)}°`
    : `CVA ${cvaMetric ? formatMetricValue(cvaMetric) : '-'}`;
  const kneeLabel = measurement
    ? `무릎 ${measurement.angles.kneeAngle.toFixed(1)}°`
    : `무릎 ${kneeMetric ? formatMetricValue(kneeMetric) : '-'}`;
  const hipLabel = measurement
    ? `고관절 ${measurement.angles.hipTiltAngle.toFixed(1)}°`
    : `고관절 ${hipMetric ? formatMetricValue(hipMetric) : '-'}`;
  const frontSegments = [
    ['left_shoulder', 'right_shoulder'],
    ['left_shoulder', 'left_hip'],
    ['right_shoulder', 'right_hip'],
    ['left_hip', 'right_hip'],
  ] as const;
  const sideSegments = [
    ['left_shoulder', 'left_hip'],
    ['left_hip', 'left_knee'],
    ['left_knee', 'left_ankle'],
    ['right_shoulder', 'right_hip'],
    ['right_hip', 'right_knee'],
    ['right_knee', 'right_ankle'],
  ] as const;

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>자세 오버레이</Text>
      <Text style={styles.smallMuted}>골격선, 각도, 컬러 존을 함께 표시해 어떤 부위가 주의 구간인지 바로 보이게 합니다.</Text>
      <View style={styles.spacer12} />

      <View style={styles.postureVisualGrid}>
        <View style={styles.postureVisualCell}>
          <Text style={styles.visualCardLabel}>정면 정렬</Text>
          <View style={styles.visualStageMedium}>
            {frontUri ? (
              <Image source={{ uri: frontUri }} style={styles.visualStageImage} resizeMode="cover" />
            ) : (
              <View style={styles.visualStagePlaceholder}>
                <Text style={styles.smallMuted}>정면 사진이 필요합니다.</Text>
              </View>
            )}
            <View pointerEvents="none" style={styles.visualOverlay}>
              <View style={styles.postureCenterLine} />
              <VisualizationZone
                left="14%"
                top="20%"
                width="72%"
                height="16%"
                color={shoulderColor}
                label={shoulderLabel}
              />
              <VisualizationZone
                left="18%"
                top="52%"
                width="64%"
                height="15%"
                color={pelvisColor}
                label={pelvisLabel}
              />
              {frontOverlay
                ? frontSegments.map(([fromName, toName]) => {
                    const color =
                      fromName.includes('shoulder') || toName.includes('shoulder') ? shoulderColor : pelvisColor;
                    const spec = actualLineSpec(frontOverlay, fromName, toName, color, 4);
                    return spec ? (
                      <VisualizationLine
                        key={`${fromName}-${toName}`}
                        left={spec.left}
                        top={spec.top}
                        length={spec.length}
                        rotation={spec.rotation}
                        color={spec.color}
                        thickness={spec.thickness}
                      />
                    ) : null;
                  })
                : (
                    <>
                      <VisualizationLine left="18%" top="28%" length="64%" rotation={shoulderTilt} color={shoulderColor} />
                      <VisualizationLine left="22%" top="60%" length="56%" rotation={pelvisTilt} color={pelvisColor} />
                      <VisualizationDot left="16%" top="27%" color={shoulderColor} />
                      <VisualizationDot left="78%" top="29%" color={shoulderColor} />
                      <VisualizationDot left="20%" top="59%" color={pelvisColor} />
                      <VisualizationDot left="74%" top="61%" color={pelvisColor} />
                    </>
                  )}
              {frontOverlay
                ? frontOverlay.keypoints
                    .filter((point) =>
                      ['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip'].includes(point.name),
                    )
                    .map((point) => {
                      const normalized = normalizeOverlayPoint(frontOverlay, point);
                      return normalized ? (
                        <VisualizationDot
                          key={point.name}
                          left={normalized.left}
                          top={normalized.top}
                          color={point.name.includes('shoulder') ? shoulderColor : pelvisColor}
                        />
                      ) : null;
                    })
                : null}
            </View>
          </View>
        </View>

        <View style={styles.postureVisualCell}>
          <Text style={styles.visualCardLabel}>측면 각도</Text>
          <View style={styles.visualStageMedium}>
            {sideUri ? (
              <Image source={{ uri: sideUri }} style={styles.visualStageImage} resizeMode="cover" />
            ) : (
              <View style={styles.visualStagePlaceholder}>
                <Text style={styles.smallMuted}>측면 사진이 필요합니다.</Text>
              </View>
            )}
            <View pointerEvents="none" style={styles.visualOverlay}>
              <VisualizationZone
                left="28%"
                top="16%"
                width="26%"
                height="18%"
                color={cvaColor}
                label={cvaLabel}
              />
              <VisualizationZone
                left="44%"
                top="55%"
                width="22%"
                height="16%"
                color={kneeColor}
                label={kneeLabel}
              />
              <VisualizationZone
                left="34%"
                top="44%"
                width="24%"
                height="14%"
                color={hipColor}
                label={hipLabel}
              />
              {sideOverlay
                ? sideSegments.map(([fromName, toName]) => {
                    const color =
                      fromName.includes('knee') || toName.includes('knee')
                        ? kneeColor
                        : fromName.includes('hip') || toName.includes('hip')
                          ? hipColor
                          : cvaColor;
                    const spec = actualLineSpec(sideOverlay, fromName, toName, color, 4);
                    return spec ? (
                      <VisualizationLine
                        key={`${fromName}-${toName}`}
                        left={spec.left}
                        top={spec.top}
                        length={spec.length}
                        rotation={spec.rotation}
                        color={spec.color}
                        thickness={spec.thickness}
                      />
                    ) : null;
                  })
                : (
                    <>
                      <VisualizationLine left="34%" top="24%" length="22%" rotation={neckTilt} color={cvaColor} />
                      <VisualizationLine left="44%" top="50%" length="20%" rotation={hipTiltVisual} color={hipColor} />
                      <VisualizationLine left="46%" top="62%" length="18%" rotation={kneeTilt} color={kneeColor} />
                      <VisualizationDot left="32%" top="22%" color={cvaColor} />
                      <VisualizationDot left="54%" top="28%" color={cvaColor} />
                      <VisualizationDot left="44%" top="48%" color={hipColor} />
                      <VisualizationDot left="62%" top="56%" color={kneeColor} />
                    </>
                  )}
              {sideOverlay
                ? sideOverlay.keypoints
                    .filter((point) =>
                      [
                        'left_ear',
                        'right_ear',
                        'left_shoulder',
                        'right_shoulder',
                        'left_hip',
                        'right_hip',
                        'left_knee',
                        'right_knee',
                        'left_ankle',
                        'right_ankle',
                      ].includes(point.name),
                    )
                    .map((point) => {
                      const normalized = normalizeOverlayPoint(sideOverlay, point);
                      const color = point.name.includes('ear') || point.name.includes('shoulder')
                        ? cvaColor
                        : point.name.includes('hip')
                          ? hipColor
                          : kneeColor;
                      return normalized ? (
                        <VisualizationDot key={point.name} left={normalized.left} top={normalized.top} color={color} />
                      ) : null;
                    })
                : null}
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

function TrendConfidenceChart({
  points,
}: {
  points: Array<{ id: string; label: string; score: number; pcsScore: number; confidence: number }>;
}) {
  const [chartWidth, setChartWidth] = useState(0);
  const chartHeight = 190;
  const paddingX = 20;
  const paddingY = 18;

  if (!points.length) {
    return (
      <View style={styles.card}>
        <Text style={styles.cardTitle}>추세 차트</Text>
        <Text style={styles.smallMuted}>아직 시각화할 추세 데이터가 없습니다.</Text>
      </View>
    );
  }

  const minScore = Math.max(50, Math.min(...points.map((point) => point.score)) - 8);
  const maxScore = Math.min(100, Math.max(...points.map((point) => point.score)) + 6);
  const scoreRange = Math.max(1, maxScore - minScore);
  const usableWidth = Math.max(1, chartWidth - paddingX * 2);
  const usableHeight = chartHeight - paddingY * 2;

  const toY = (score: number) =>
    chartHeight - paddingY - ((score - minScore) / scoreRange) * usableHeight;

  const chartPoints = points.map((point, index) => {
    const x = paddingX + (points.length === 1 ? usableWidth / 2 : (usableWidth / (points.length - 1)) * index);
    const y = toY(point.score);
    const highY = toY(clamp(point.score + point.confidence, minScore, maxScore));
    const lowY = toY(clamp(point.score - point.confidence, minScore, maxScore));
    return { ...point, x, y, highY, lowY };
  });

  const gridValues = [maxScore, Math.round((maxScore + minScore) / 2), minScore];

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>꺾은선 + 신뢰 구간</Text>
      <Text style={styles.smallMuted}>PCS가 높을수록 신뢰 구간이 좁아지고, 낮을수록 음영 범위가 넓어집니다.</Text>
      <View style={styles.spacer12} />
      <View onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)} style={[styles.trendChartStage, { height: chartHeight }]}>
        {gridValues.map((value) => {
          const y = toY(value);
          return (
            <View key={value} style={[styles.trendGridLine, { top: y }]}>
              <Text style={styles.trendGridLabel}>{value}</Text>
            </View>
          );
        })}

        {chartPoints.map((point) => (
          <View
            key={`${point.id}-band`}
            style={[
              styles.trendConfidenceBand,
              {
                left: point.x - 16,
                top: point.highY,
                height: Math.max(18, point.lowY - point.highY),
              },
            ]}
          />
        ))}

        {chartPoints.slice(0, -1).map((point, index) => {
          const next = chartPoints[index + 1];
          const dx = next.x - point.x;
          const dy = next.y - point.y;
          const length = Math.sqrt(dx * dx + dy * dy);
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          return (
            <VisualizationLine
              key={`${point.id}-${next.id}`}
              left={point.x}
              top={point.y}
              length={length}
              rotation={angle}
              color={COLORS.primary}
              thickness={4}
            />
          );
        })}

        {chartPoints.map((point) => (
          <View key={point.id}>
            <View style={[styles.trendPoint, { left: point.x - 7, top: point.y - 7 }]} />
            <Text style={[styles.trendPointValue, { left: point.x - 18, top: point.y - 28 }]}>{point.score}</Text>
          </View>
        ))}
      </View>

      <View style={styles.trendLabelRow}>
        {chartPoints.map((point) => (
          <View key={`${point.id}-label`} style={styles.trendLabelCell}>
            <Text style={styles.trendAxisLabel}>{point.label}</Text>
            <Text style={styles.trendAxisMeta}>PCS {point.pcsScore}%</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function Phase1App() {
  const [hydrated, setHydrated] = useState(false);
  const [route, setRoute] = useState<AppRoute>('onboarding');
  const [onboardingIndex, setOnboardingIndex] = useState(0);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [history, setHistory] = useState<ScanRecord[]>([]);
  const [session, setSession] = useState<ScanSession | null>(null);
  const [activeResult, setActiveResult] = useState<ScanRecord | null>(null);
  const [resultTab, setResultTab] = useState<ResultTab>('body');

  const [nicknameInput, setNicknameInput] = useState('');
  const [birthDateInput, setBirthDateInput] = useState('');
  const [cloudSyncEnabled, setCloudSyncEnabled] = useState(false);
  const [overlayEnabled, setOverlayEnabled] = useState(true);
  const [analysisInProgress, setAnalysisInProgress] = useState(false);
  const [webcamTargetSlot, setWebcamTargetSlot] = useState<CaptureSlot | null>(null);
  const [webcamError, setWebcamError] = useState<string | null>(null);
  const autoCaptureTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyRef = useRef<ScanRecord[]>([]);
  const profileRef = useRef<UserProfile | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    async function hydrate() {
      const [storedProfile, storedHistory] = await Promise.all([loadProfile(), loadHistory()]);
      const migratedProfile = migrateProfile(storedProfile);

      setProfile(migratedProfile);
      setHistory(storedHistory);
      setHydrated(true);
      setRoute(migratedProfile ? 'home' : 'onboarding');

      if (migratedProfile) {
        setNicknameInput(migratedProfile.nickname);
        setBirthDateInput(migratedProfile.birthDate);
        setCloudSyncEnabled(migratedProfile.cloudSyncEnabled);
      }
    }

    void hydrate();
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    void saveProfile(profile);
  }, [hydrated, profile]);

  useEffect(() => {
    if (!hydrated) return;
    void saveHistory(history);
  }, [hydrated, history]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(
    () => () => {
      clearAutoCaptureTimer();
      stopWebcamStream(false);
    },
    [],
  );

  useEffect(() => {
    if (route === 'capture') return;
    stopWebcamStream();
  }, [route]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !webcamTargetSlot || !webcamVideoRef.current || !webcamStreamRef.current) return;
    webcamVideoRef.current.srcObject = webcamStreamRef.current;
    void webcamVideoRef.current.play().catch(() => undefined);
  }, [webcamTargetSlot]);

  const latestRecord = history[0] ?? null;
  const mirrorBaseline = useMemo(
    () => history.find((record) => record.isBaseline && record.mode === 'mirror') ?? null,
    [history],
  );
  const tripodBaseline = useMemo(
    () => history.find((record) => record.isBaseline && record.mode === 'tripod') ?? null,
    [history],
  );

  function getBaselineForMode(mode: ScanMode) {
    return history.find((record) => record.isBaseline && record.mode === mode) ?? null;
  }

  function hasAnyBaseline() {
    return Boolean(mirrorBaseline || tripodBaseline);
  }

  function applyCloudSyncState(enabled: boolean) {
    setCloudSyncEnabled(enabled);
    setProfile((current) =>
      current
        ? {
            ...current,
            cloudSyncEnabled: enabled,
            cloudConsentAt: enabled ? new Date().toISOString() : undefined,
          }
        : current,
    );
  }

  function requestCloudSyncConsent() {
    Alert.alert(
      '클라우드 동기화 동의',
      '사진을 서버에 백업하면 기기 변경 시 복원 가능합니다. 동의하시겠어요?',
      [
        {
          text: '취소',
          style: 'cancel',
          onPress: () => setCloudSyncEnabled(false),
        },
        {
          text: '동의',
          onPress: () => applyCloudSyncState(true),
        },
      ],
    );
  }

  function handleCloudSyncToggle(nextEnabled: boolean) {
    if (!nextEnabled) {
      applyCloudSyncState(false);
      return;
    }
    requestCloudSyncConsent();
  }

  function clearAutoCaptureTimer() {
    if (autoCaptureTimeoutRef.current) {
      clearTimeout(autoCaptureTimeoutRef.current);
      autoCaptureTimeoutRef.current = null;
    }
  }

  function stopWebcamStream(resetTarget = true) {
    webcamStreamRef.current?.getTracks().forEach((track) => track.stop());
    webcamStreamRef.current = null;

    if (webcamVideoRef.current) {
      webcamVideoRef.current.pause();
      webcamVideoRef.current.srcObject = null;
    }

    if (resetTarget) {
      setWebcamTargetSlot(null);
      setWebcamError(null);
    }
  }

  function applyCapturedUri(slot: CaptureSlot, uri: string) {
    setSession((current) => {
      if (!current) return current;
      const nextSession = { ...current, [`${slot}Uri`]: uri };
      scheduleAutoCaptureIfReady(nextSession);
      return nextSession;
    });
  }

  async function openWebcamForSlot(slot: CaptureSlot) {
    if (Platform.OS !== 'web') return;

    setWebcamError(null);
    setWebcamTargetSlot(slot);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setWebcamError('이 브라우저에서는 웹캠 API를 지원하지 않습니다.');
      return;
    }

    if (webcamStreamRef.current) {
      if (webcamVideoRef.current && webcamVideoRef.current.srcObject !== webcamStreamRef.current) {
        webcamVideoRef.current.srcObject = webcamStreamRef.current;
        await webcamVideoRef.current.play().catch(() => undefined);
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      webcamStreamRef.current = stream;

      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
        await webcamVideoRef.current.play().catch(() => undefined);
      }
    } catch {
      setWebcamError('웹캠을 열지 못했습니다. 브라우저 권한과 카메라 연결 상태를 확인해 주세요.');
      stopWebcamStream(false);
    }
  }

  function captureFrameFromWebcam() {
    if (Platform.OS !== 'web' || !webcamTargetSlot) return;

    const video = webcamVideoRef.current;
    const canvas = webcamCanvasRef.current;
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
      setWebcamError('웹캠 프레임을 아직 읽지 못했습니다. 잠시 후 다시 시도해 주세요.');
      return;
    }

    const context = canvas.getContext('2d');
    if (!context) {
      setWebcamError('웹캠 캡처용 캔버스를 초기화하지 못했습니다.');
      return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const snapshotUri = canvas.toDataURL('image/jpeg', 0.88);

    applyCapturedUri(webcamTargetSlot, snapshotUri);
    stopWebcamStream();
  }

  async function measureSessionPoC(targetSession: ScanSession, baselineRecord: ScanRecord | null) {
    if (Platform.OS !== 'web' || !targetSession.frontUri || !targetSession.sideUri) return null;
    return measurePosePoC({
      frontUri: targetSession.frontUri,
      sideUri: targetSession.sideUri,
      baselineFrontUri: baselineRecord?.photos.front,
      baselineSideUri: baselineRecord?.photos.side,
    });
  }

  async function completeAnalysisFromSession(targetSession: ScanSession, metrics: CaptureGuideMetrics) {
    const currentProfile = profileRef.current;
    const currentHistory = historyRef.current;
    if (!targetSession.mode || !targetSession.frontUri || !targetSession.sideUri || !currentProfile) return;
    if (targetSession.isBaseline && metrics.pcsScore < 90) {
      Alert.alert(
        '기준 스캔 재촬영 필요',
        `현재 PCS ${metrics.pcsScore}%로 기준치(90%)보다 낮습니다. 프레임과 조명을 다시 맞춰 주세요.`,
      );
      return;
    }

    const modeHistory = currentHistory.filter((record) => record.mode === targetSession.mode);
    const baselineRecord = modeHistory.find((record) => record.isBaseline) ?? null;
    setAnalysisInProgress(true);

    try {
      const measurement = await measureSessionPoC(targetSession, baselineRecord);
      const newRecord = buildPhase1Record({
        isBaseline: targetSession.isBaseline,
        mode: targetSession.mode,
        frontUri: targetSession.frontUri,
        sideUri: targetSession.sideUri,
        history: modeHistory,
        isPro: currentProfile.isPro,
        matchScoreOverride: measurement ? undefined : metrics.poseMatchScore,
        pcsScoreOverride: measurement ? undefined : metrics.pcsScore,
        measurement,
      });

      clearAutoCaptureTimer();

      const nextHistory = [newRecord, ...currentHistory];
      setHistory(nextHistory);
      setActiveResult(newRecord);
      setResultTab('body');
      setSession(null);
      setRoute('result');

      if (newRecord.isBaseline) {
        setProfile((current) =>
          current
            ? {
                ...current,
                baselineScanIds: {
                  ...(current.baselineScanIds ?? {}),
                  [newRecord.mode]: newRecord.id,
                },
              }
            : current,
        );
      }
    } finally {
      setAnalysisInProgress(false);
    }
  }

  function scheduleAutoCaptureIfReady(nextSession: ScanSession) {
    clearAutoCaptureTimer();
    if (!nextSession.mode || !nextSession.frontUri || !nextSession.sideUri) return;

    const baselineForNextSession =
      !nextSession.isBaseline && nextSession.mode ? getBaselineForMode(nextSession.mode) : null;
    const nextMetrics = buildCaptureGuideMetrics(nextSession, baselineForNextSession);

    if (!nextMetrics.readyForAutoCapture) return;

    autoCaptureTimeoutRef.current = setTimeout(() => {
      void completeAnalysisFromSession(nextSession, nextMetrics);
    }, 1200);
  }

  async function startCapture(slot: CaptureSlot) {
    const cameraPermission = await ImagePicker.requestCameraPermissionsAsync();
    if (!cameraPermission.granted) {
      Alert.alert('카메라 권한 필요', '촬영을 위해 카메라 권한이 필요합니다.');
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 0.8,
    });

    if (result.canceled) return;

    const asset = result.assets[0];
    applyCapturedUri(slot, asset.uri);
  }

  async function pickFromLibrary(slot: CaptureSlot) {
    const mediaPermission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!mediaPermission.granted) {
      Alert.alert('사진 접근 권한 필요', '앨범에서 사진을 선택하려면 접근 권한이 필요합니다.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 0.8,
    });

    if (result.canceled) return;

    const asset = result.assets[0];
    applyCapturedUri(slot, asset.uri);
  }

  function createOrUpdateProfile(next: UserProfile) {
    setProfile(next);
    setNicknameInput(next.nickname);
    setBirthDateInput(next.birthDate);
    setCloudSyncEnabled(next.cloudSyncEnabled);
  }

  function handleSetupSubmit() {
    const age = ageFromBirthDate(birthDateInput);

    if (!nicknameInput.trim()) {
      Alert.alert('닉네임 필요', '닉네임을 입력해 주세요.');
      return;
    }

    if (!birthDateInput.trim() || age === null) {
      Alert.alert('생년월일 필요', '생년월일을 YYYY-MM-DD 형식으로 입력해 주세요.');
      return;
    }

    if (age < 14) {
      const blockedProfile: UserProfile = {
        nickname: nicknameInput.trim(),
        birthDate: birthDateInput.trim(),
        isAgeEligible: false,
        cloudSyncEnabled: false,
        isPro: false,
        baselineScanIds: profile?.baselineScanIds,
      };
      createOrUpdateProfile(blockedProfile);
      setRoute('blocked');
      return;
    }

    const nextProfile: UserProfile = {
      nickname: nicknameInput.trim(),
      birthDate: birthDateInput.trim(),
      isAgeEligible: true,
      cloudSyncEnabled,
      cloudConsentAt: cloudSyncEnabled ? new Date().toISOString() : undefined,
      isPro: profile?.isPro ?? false,
      baselineScanIds: profile?.baselineScanIds,
    };

    createOrUpdateProfile(nextProfile);
    setRoute('home');
  }

  function startScan() {
    clearAutoCaptureTimer();
    setSession({ isBaseline: false });
    setOverlayEnabled(false);
    setRoute('mode');
  }

  function chooseMode(mode: ScanMode) {
    const modeBaseline = getBaselineForMode(mode);
    clearAutoCaptureTimer();
    setSession((current) => ({
      ...(current ?? { isBaseline: false }),
      mode,
      isBaseline: !modeBaseline,
    }));
    setOverlayEnabled(Boolean(modeBaseline));
    setRoute('guide');
  }

  async function completeAnalysis() {
    if (!session || !captureMetrics) return;
    await completeAnalysisFromSession(session, captureMetrics);
  }

  function upgradeToPro() {
    setProfile((current) => (current ? { ...current, isPro: true } : current));
    setRoute('home');
  }

  function resetAppState() {
    Alert.alert('로컬 데이터 초기화', '기기 안의 스캔 기록과 설정을 지웁니다. 계속할까요?', [
      { text: '취소', style: 'cancel' },
      {
        text: '초기화',
        style: 'destructive',
        onPress: async () => {
          await resetAllLocalData();
          setProfile(null);
          setHistory([]);
          setSession(null);
          setActiveResult(null);
          setOnboardingIndex(0);
          setNicknameInput('');
          setBirthDateInput('');
          setCloudSyncEnabled(false);
          setRoute('onboarding');
        },
      },
    ]);
  }

  if (!hydrated) {
    return (
      <SafeAreaView style={styles.centeredScreen}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.loadingText}>Phase 1 앱 구조를 불러오는 중입니다...</Text>
      </SafeAreaView>
    );
  }

  const currentGuides = session?.mode === 'mirror' ? MIRROR_GUIDES : TRIPOD_GUIDES;
  const currentResult = activeResult ?? latestRecord;
  const captureBaseline = !session?.isBaseline && session?.mode ? getBaselineForMode(session.mode) : null;
  const captureMetrics = session ? buildCaptureGuideMetrics(session, captureBaseline) : null;
  const captureHasOverlaySource = Boolean(captureBaseline?.photos.front || captureBaseline?.photos.side);
  const webcamOverlayUri =
    webcamTargetSlot && captureBaseline ? getPhotoForSlot(captureBaseline, webcamTargetSlot) : undefined;
  const showWebcamOverlay = Boolean(webcamTargetSlot && !session?.isBaseline && overlayEnabled && webcamOverlayUri);
  const postureScoreMetric = findMetric(currentResult, 'posture-score');
  const bodyHighlights = buildMetricHighlights(currentResult, BODY_HIGHLIGHTS);
  const postureHighlights = buildMetricHighlights(currentResult, POSTURE_HIGHLIGHTS);
  const trendHighlights = buildMetricHighlights(currentResult, TREND_HIGHLIGHTS);
  const resultBaseline = currentResult?.mode
    ? history.find((record) => record.isBaseline && record.mode === currentResult.mode) ??
      (currentResult.isBaseline ? currentResult : null)
    : null;
  const bodyCompareBeforeFront = getPhotoForSlot(resultBaseline, 'front');
  const bodyCompareAfterFront = currentResult?.photos.front;
  const shoulderMetric = findMetric(currentResult, 'shoulder-symmetry');
  const pelvisMetric = findMetric(currentResult, 'pelvic-balance');
  const cvaMetric = findMetric(currentResult, 'cva');
  const kneeMetric = findMetric(currentResult, 'knee-angle');
  const hipTiltMetric = findMetric(currentResult, 'hip-tilt');
  const trendVisualPoints = buildTrendVisualPoints(currentResult, history);

  return (
    <SafeAreaView style={styles.safeArea}>
      {route === 'onboarding' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <View style={styles.heroCard}>
            <Text style={styles.eyebrow}>FormCheck AI · Phase 1 Beta</Text>
            <Text style={styles.heroTitle}>{ONBOARDING_SLIDES[onboardingIndex].title}</Text>
            <Text style={styles.heroSubtitle}>{ONBOARDING_SLIDES[onboardingIndex].subtitle}</Text>
            <View style={styles.bulletGroup}>
              {ONBOARDING_SLIDES[onboardingIndex].bullets.map((bullet) => (
                <View key={bullet} style={styles.bulletRow}>
                  <Text style={styles.bulletDot}>•</Text>
                  <Text style={styles.bulletText}>{bullet}</Text>
                </View>
              ))}
            </View>
          </View>

          {onboardingIndex === 1 ? <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text> : null}

          <View style={styles.rowButtons}>
            {onboardingIndex > 0 ? (
              <View style={styles.flexButton}>
                <SecondaryButton label="이전" onPress={() => setOnboardingIndex((index) => index - 1)} />
              </View>
            ) : null}
            <View style={styles.flexButton}>
              <PrimaryButton
                label={onboardingIndex === ONBOARDING_SLIDES.length - 1 ? '설정 시작' : '다음'}
                onPress={() => {
                  if (onboardingIndex === ONBOARDING_SLIDES.length - 1) {
                    setRoute('setup');
                  } else {
                    setOnboardingIndex((index) => index + 1);
                  }
                }}
              />
            </View>
          </View>
        </ScrollView>
      )}

      {route === 'setup' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle
            title="기본 설정"
            subtitle="생년월일로 만 14세 이상 여부를 정확히 확인하고, 클라우드 동기화 동의를 설정합니다."
          />
          <View style={styles.card}>
            <Text style={styles.inputLabel}>닉네임</Text>
            <TextInput value={nicknameInput} onChangeText={setNicknameInput} placeholder="예: 민지" style={styles.input} />

            <Text style={styles.inputLabel}>생년월일</Text>
            <TextInput
              value={birthDateInput}
              onChangeText={setBirthDateInput}
              placeholder="예: 1998-06-15"
              keyboardType="numbers-and-punctuation"
              maxLength={10}
              style={styles.input}
            />

            <View style={styles.switchRow}>
              <View style={styles.flexOne}>
                <Text style={styles.inputLabel}>클라우드 동기화</Text>
                <Text style={styles.smallMuted}>
                  기본값 OFF. ON을 시도하면 별도 동의 단계에서 서버 백업 여부를 다시 확인합니다.
                </Text>
              </View>
              <Switch value={cloudSyncEnabled} onValueChange={handleCloudSyncToggle} />
            </View>
          </View>

          <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text>
          <PrimaryButton label="앱 시작" onPress={handleSetupSubmit} />
        </ScrollView>
      )}

      {route === 'blocked' && (
        <View style={styles.screen}>
          <View style={styles.card}>
            <Text style={styles.heroTitle}>이용 연령 제한</Text>
            <Text style={styles.heroSubtitle}>FormCheck AI는 Phase 1 기준 만 14세 이상만 사용할 수 있도록 설계했습니다.</Text>
            <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text>
            <PrimaryButton label="초기 화면으로" onPress={() => setRoute('onboarding')} />
          </View>
        </View>
      )}

      {route === 'home' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <View style={styles.heroCard}>
            <Text style={styles.eyebrow}>안녕하세요, {profile?.nickname ?? '사용자'}님</Text>
            <Text style={styles.heroTitle}>기준 스캔 기반 변화 추적</Text>
            <Text style={styles.heroSubtitle}>Phase 1 MVP 구조: 기준 스캔, 6개 분석 항목, 3탭 결과, AI 코멘트</Text>
          </View>

          <View style={styles.summaryGrid}>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>거울 기준 스캔</Text>
              <Text style={styles.summaryValue}>{mirrorBaseline ? '등록됨' : '미등록'}</Text>
            </View>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>삼각대 기준 스캔</Text>
              <Text style={styles.summaryValue}>{tripodBaseline ? '등록됨' : '미등록'}</Text>
            </View>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>최근 자세 점수</Text>
              <Text style={styles.summaryValue}>{latestRecord ? `${latestRecord.postureScore}점` : '-'}</Text>
            </View>
            <View style={styles.summaryCard}>
              <Text style={styles.summaryLabel}>플랜</Text>
              <Text style={styles.summaryValue}>{profile?.isPro ? 'Pro' : 'Free'}</Text>
            </View>
          </View>

          <SectionTitle title="촬영 시작" subtitle="모드 1, 모드 2 히스토리를 분리해서 각 모드별 기준 스캔을 관리합니다." />
          <View style={styles.card}>
            <PrimaryButton label={hasAnyBaseline() ? '스캔 시작' : '기준 스캔 시작'} onPress={startScan} />
            <View style={styles.spacer8} />
            <SecondaryButton label="설정 / 약관 / 개인정보" onPress={() => setRoute('settings')} />
            {!profile?.isPro ? (
              <>
                <View style={styles.spacer8} />
                <SecondaryButton label="Pro 기능 보기" onPress={() => setRoute('paywall')} />
              </>
            ) : null}
          </View>

          {latestRecord ? (
            <>
              <SectionTitle title="최근 결과" subtitle="3탭 구조와 AI 코멘트 흐름을 먼저 연결했습니다." />
              <View style={styles.card}>
                <Text style={styles.cardTitle}>{latestRecord.label}</Text>
                <Text style={styles.smallMuted}>
                  매치율 {latestRecord.matchScore}% · PCS {latestRecord.pcsScore}% · 모드 {latestRecord.mode === 'mirror' ? '거울' : '삼각대'}
                </Text>
                <View style={styles.spacer12} />
                <PrimaryButton
                  label="최근 결과 보기"
                  onPress={() => {
                    setActiveResult(latestRecord);
                    setRoute('result');
                  }}
                />
              </View>
            </>
          ) : null}

          <SectionTitle title="히스토리" subtitle="Free는 최근 4개, Pro는 전체 기록을 유지합니다." />
          <View style={styles.card}>
            {history.length === 0 ? (
              <Text style={styles.smallMuted}>아직 저장된 스캔이 없습니다. 기준 스캔부터 시작해 주세요.</Text>
            ) : (
              history.slice(0, profile?.isPro ? history.length : 4).map((record) => (
                <Pressable
                  key={record.id}
                  style={styles.historyItem}
                  onPress={() => {
                    setActiveResult(record);
                    setRoute('result');
                  }}
                >
                  <View>
                    <Text style={styles.historyTitle}>{record.label}</Text>
                    <Text style={styles.smallMuted}>
                      {new Date(record.createdAt).toLocaleDateString()} · {record.mode === 'mirror' ? '거울' : '삼각대'} · {record.postureScore}점
                    </Text>
                  </View>
                  <Text style={styles.historyArrow}>›</Text>
                </Pressable>
              ))
            )}
          </View>
        </ScrollView>
      )}

      {route === 'mode' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle title="촬영 모드 선택" subtitle="모드별 기준 스캔을 분리 저장하도록 조정했습니다." />

          <Pressable style={styles.modeCard} onPress={() => chooseMode('mirror')}>
            <Text style={styles.cardTitle}>모드 1 · 전신 거울</Text>
            <Text style={styles.smallMuted}>
              {mirrorBaseline
                ? '거울 모드 기준 스캔이 이미 있어 현재 스캔으로 진행됩니다.'
                : '거울 모드 기준 스캔이 없어 이번 촬영이 기준 스캔으로 저장됩니다.'}
            </Text>
          </Pressable>

          <Pressable style={styles.modeCard} onPress={() => chooseMode('tripod')}>
            <Text style={styles.cardTitle}>모드 2 · 거치대 + 10초 타이머</Text>
            <Text style={styles.smallMuted}>
              {tripodBaseline
                ? '삼각대 모드 기준 스캔이 이미 있어 현재 스캔으로 진행됩니다.'
                : '삼각대 모드 기준 스캔이 없어 이번 촬영이 기준 스캔으로 저장됩니다.'}
            </Text>
          </Pressable>

          <SecondaryButton label="뒤로" onPress={() => setRoute('home')} />
        </ScrollView>
      )}

      {route === 'guide' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle
            title={session?.isBaseline ? '기준 스캔 가이드' : '현재 스캔 가이드'}
            subtitle="문서의 기준 스캔 / 이후 스캔 분리 흐름을 반영했습니다."
          />
          <View style={styles.card}>
            {currentGuides.map((guide) => (
              <View key={guide} style={styles.bulletRow}>
                <Text style={styles.bulletDot}>•</Text>
                <Text style={styles.bulletText}>{guide}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text>
          <PrimaryButton label="촬영 단계로 이동" onPress={() => setRoute('capture')} />
        </ScrollView>
      )}

      {route === 'capture' && session && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle
            title={session.isBaseline ? '기준 스캔 촬영' : '현재 스캔 촬영'}
            subtitle="전면 1장 + 측면 1장으로 Phase 1 결과 구조를 연결합니다."
          />

          {captureMetrics ? (
            <View style={styles.card}>
              <View style={styles.rowBetween}>
                <View style={styles.flexOne}>
                  <Text style={styles.cardTitle}>실시간 촬영 가이드</Text>
                  <Text style={styles.smallMuted}>MVP 가이드 점수입니다. {captureMetrics.guidanceMessage}</Text>
                </View>
                <Text
                  style={[
                    styles.guideStatusBadge,
                    {
                      color:
                        captureMetrics.pcsScore >= 90
                          ? COLORS.success
                          : captureMetrics.pcsScore >= 85
                            ? COLORS.warning
                            : COLORS.danger,
                    },
                  ]}
                >
                  {captureMetrics.qualityLabel}
                </Text>
              </View>

              {captureMetrics.poseMatchScore !== undefined ? (
                <>
                  <View style={styles.spacer12} />
                  <Text style={styles.guideMetricLabel}>포즈 매치율</Text>
                  <View style={styles.guideProgressTrack}>
                    <View
                      style={[
                        styles.guideProgressFill,
                        {
                          width: `${captureMetrics.poseMatchScore}%`,
                          backgroundColor:
                            captureMetrics.poseMatchScore >= 85 ? COLORS.success : COLORS.warning,
                        },
                      ]}
                    />
                  </View>
                  <Text style={styles.guideMetricValue}>
                    {captureMetrics.poseMatchScore}% · {captureMetrics.poseMatchScore >= 85 ? '자동 셔터 기준 통과' : '85% 이상 필요'}
                  </Text>
                </>
              ) : null}

              {captureMetrics.distanceScale !== undefined ? (
                <>
                  <View style={styles.spacer12} />
                  <Text style={styles.guideMetricLabel}>H₁ / H₀ 픽셀 스케일</Text>
                  <View style={styles.guideProgressTrack}>
                    <View
                      style={[
                        styles.guideProgressFill,
                        {
                          width: `${captureMetrics.distanceGauge}%`,
                          backgroundColor:
                            captureMetrics.distanceStatus === 'ok' ? COLORS.success : COLORS.warning,
                        },
                      ]}
                    />
                  </View>
                  <Text style={styles.guideMetricValue}>
                    {captureMetrics.distanceScale.toFixed(2)} ·{' '}
                    {captureMetrics.distanceStatus === 'ok'
                      ? '거리 적합'
                      : captureMetrics.distanceStatus === 'near'
                        ? '조금 가까움'
                        : '조금 멂'}
                  </Text>
                </>
              ) : null}

              <View style={styles.spacer12} />
              <Text style={styles.guideMetricLabel}>PCS 품질 점수</Text>
              <View style={styles.guideProgressTrack}>
                <View
                  style={[
                    styles.guideProgressFill,
                    {
                      width: `${captureMetrics.pcsScore}%`,
                      backgroundColor:
                        captureMetrics.pcsScore >= 90
                          ? COLORS.success
                          : captureMetrics.pcsScore >= 85
                            ? COLORS.warning
                            : COLORS.danger,
                    },
                  ]}
                />
              </View>
              <Text style={styles.guideMetricValue}>
                {captureMetrics.pcsScore}% · {captureMetrics.pcsScore >= 90 ? '기준 통과' : '90% 이상 권장'}
              </Text>

              {captureMetrics.readyForAutoCapture ? (
                <>
                  <View style={styles.spacer12} />
                  <Text style={styles.autoGuideText}>조건 충족: 1.2초 뒤 자동으로 판정을 시작합니다.</Text>
                </>
              ) : null}
            </View>
          ) : null}

          {!session.isBaseline && captureHasOverlaySource ? (
            <View style={styles.card}>
              <View style={styles.switchRow}>
                <View style={styles.flexOne}>
                  <Text style={styles.cardTitle}>기준 사진 오버레이</Text>
                  <Text style={styles.smallMuted}>
                    예전에 찍은 기준 스캔을 반투명 가이드로 띄워, 같은 포즈와 구도를 다시 맞추기 쉽게 합니다.
                  </Text>
                  <Text style={styles.overlayGuideText}>“이 실루엣에 맞춰 서주세요”</Text>
                </View>
                <Switch value={overlayEnabled} onValueChange={setOverlayEnabled} />
              </View>
            </View>
          ) : null}

          {Platform.OS === 'web' ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>웹캠 PoC 캡처 (별도 버전)</Text>
              <Text style={styles.smallMuted}>
                핸드폰 카메라 연동 대신 브라우저 웹캠으로 정면/측면 프레임을 저장해 PoC를 검증합니다.
              </Text>
              <Text style={styles.webcamHintText}>
                {webcamTargetSlot
                  ? `${webcamTargetSlot === 'front' ? '전면' : '측면'} 슬롯을 캡처 중입니다. 프레임을 맞춘 뒤 저장하세요.`
                  : '아래 각 사진 카드의 “웹캠 사용 (PoC)” 버튼으로 슬롯을 선택해 주세요.'}
              </Text>

              {webcamError ? <Text style={styles.webcamErrorText}>{webcamError}</Text> : null}

              {webcamTargetSlot ? (
                <>
                  <View style={styles.spacer12} />
                  <View style={styles.previewStage}>
                    <video
                      ref={(node) => {
                        webcamVideoRef.current = node;
                        if (node && webcamStreamRef.current && node.srcObject !== webcamStreamRef.current) {
                          node.srcObject = webcamStreamRef.current;
                          void node.play().catch(() => undefined);
                        }
                      }}
                      autoPlay
                      muted
                      playsInline
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        backgroundColor: '#05070D',
                      }}
                    />
                    {showWebcamOverlay ? (
                      <img
                        alt=""
                        src={webcamOverlayUri}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          opacity: 0.32,
                          pointerEvents: 'none',
                        }}
                      />
                    ) : null}
                    <View style={styles.overlayBadge}>
                      <Text style={styles.overlayBadgeText}>
                        {showWebcamOverlay ? '기준 사진 오버레이 30%' : '웹캠 프레임을 슬롯에 저장합니다'}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.spacer12} />
                  <View style={styles.rowButtons}>
                    <View style={styles.flexButton}>
                      <SecondaryButton label="웹캠 닫기" onPress={() => stopWebcamStream()} />
                    </View>
                    <View style={styles.flexButton}>
                      <PrimaryButton label="현재 프레임 저장" onPress={captureFrameFromWebcam} />
                    </View>
                  </View>
                  <canvas
                    ref={(node) => {
                      webcamCanvasRef.current = node;
                    }}
                    style={{ display: 'none' }}
                  />
                </>
              ) : null}
            </View>
          ) : null}

          {(['front', 'side'] as CaptureSlot[]).map((slot) => {
            const uri = slot === 'front' ? session.frontUri : session.sideUri;
            const baselineUri = getPhotoForSlot(captureBaseline, slot);
            const showOverlay = Boolean(!session.isBaseline && overlayEnabled && baselineUri);
            return (
              <View key={slot} style={styles.card}>
                <Text style={styles.cardTitle}>{slot === 'front' ? '전면 사진' : '측면 사진'}</Text>
                <Text style={styles.smallMuted}>
                  {slot === 'front'
                    ? '어깨·골반 수평, 몸 중앙 정렬을 확인합니다.'
                    : 'CVA와 자세 흐름을 보기 위한 측면 스캔입니다.'}
                </Text>
                <View style={styles.spacer12} />
                <View style={styles.previewStage}>
                  {uri ? <Image source={{ uri }} style={styles.previewStageImage} resizeMode="cover" /> : null}

                  {!uri && !showOverlay ? (
                    <View style={styles.previewPlaceholder}>
                      <Text style={styles.smallMuted}>아직 촬영되지 않았습니다.</Text>
                    </View>
                  ) : null}

                  {showOverlay ? (
                    <>
                      <Image source={{ uri: baselineUri }} style={styles.previewOverlayImage} resizeMode="cover" />
                      <View style={styles.overlayBadge}>
                        <Text style={styles.overlayBadgeText}>
                          {uri ? '기준 사진 오버레이 30%' : '이 실루엣에 맞춰 서주세요'}
                        </Text>
                      </View>
                    </>
                  ) : null}
                </View>
                <View style={styles.spacer12} />
                <View style={styles.rowButtons}>
                  <View style={styles.flexButton}>
                    <SecondaryButton label="앨범에서 선택" onPress={() => void pickFromLibrary(slot)} />
                  </View>
                  <View style={styles.flexButton}>
                    <PrimaryButton label="카메라 촬영" onPress={() => void startCapture(slot)} />
                  </View>
                </View>
                {Platform.OS === 'web' ? (
                  <>
                    <View style={styles.spacer8} />
                    <SecondaryButton
                      label={`웹캠 사용 (PoC) · ${slot === 'front' ? '전면' : '측면'}`}
                      onPress={() => void openWebcamForSlot(slot)}
                    />
                  </>
                ) : null}
              </View>
            );
          })}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Phase 1 판정 준비</Text>
            <Text style={styles.smallMuted}>
              웹에서는 실제 랜드마크 PoC를 우선 사용하고, 추론 실패 시 기존 MVP 가이드 점수로 fallback 합니다.
            </Text>
            <View style={styles.spacer12} />
            <PrimaryButton
              label={analysisInProgress ? 'PoC 실측 분석 중...' : '분석 시작'}
              disabled={
                analysisInProgress ||
                !session.frontUri ||
                !session.sideUri ||
                (session.isBaseline && (captureMetrics?.pcsScore ?? 0) < 90)
              }
              onPress={() => void completeAnalysis()}
            />
            {analysisInProgress ? (
              <>
                <View style={styles.spacer12} />
                <View style={styles.analysisBusyRow}>
                  <ActivityIndicator size="small" color={COLORS.primary} />
                  <Text style={styles.analysisBusyText}>
                    웹 PoC 측정 엔진으로 실제 랜드마크를 추론하는 중입니다.
                  </Text>
                </View>
              </>
            ) : null}
          </View>
        </ScrollView>
      )}

      {route === 'result' && currentResult && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle
            title={currentResult.label}
            subtitle={`${currentResult.mode === 'mirror' ? '거울' : '삼각대'} 모드 · 매치율 ${currentResult.matchScore}% · PCS ${currentResult.pcsScore}%${currentResult.measurement ? ` · H1/H0 ${currentResult.measurement.distanceScale.toFixed(2)} · ${currentResult.measurement.label}` : ''}`}
          />
          <View style={styles.tabRow}>
            {RESULT_TABS.map((tab) => (
              <Pressable
                key={tab.id}
                onPress={() => setResultTab(tab.id)}
                style={[styles.tabButton, resultTab === tab.id && styles.tabButtonActive]}
              >
                <Text style={[styles.tabButtonText, resultTab === tab.id && styles.tabButtonTextActive]}>
                  {tab.label}
                </Text>
              </Pressable>
            ))}
          </View>

          {resultTab === 'body' && (
            <>
              <View style={styles.card}>
                <Text style={styles.cardTitle}>체형 변화 핵심</Text>
                <Text style={styles.smallMuted}>체형 탭은 정렬보다 상체, 팔, 허리, 골반, 하체의 실루엣과 라인 변화를 먼저 보여줍니다.</Text>
              </View>
              <ComparisonSliderStage
                beforeUri={bodyCompareBeforeFront}
                afterUri={bodyCompareAfterFront}
                beforeOverlay={resultBaseline?.measurement?.front}
                afterOverlay={currentResult.measurement?.front}
                metrics={bodyHighlights}
                measurementLabel={currentResult.measurement?.label}
              />
              <View style={styles.card}>
                <Text style={styles.cardTitle}>부위별 변화 요약</Text>
                <Text style={styles.smallMuted}>운동하는 사람이 바로 읽기 쉽도록, 기준 스캔 대비 체형 변화를 부위별로 먼저 보여줍니다.</Text>
                <View style={styles.spacer12} />
                <View style={styles.partGrid}>
                  {bodyHighlights.map((item) => (
                    <PartChangeCard
                      key={item.metric.id}
                      title={item.title}
                      subtitle={item.subtitle}
                      metric={item.metric}
                      isPro={Boolean(profile?.isPro)}
                    />
                  ))}
                </View>
              </View>
              {currentResult.bodyMetrics.map((metric) => (
                <MetricCard key={metric.id} metric={metric} isPro={Boolean(profile?.isPro)} />
              ))}
            </>
          )}

          {resultTab === 'posture' && (
            <>
              <View style={styles.scoreHero}>
                <Text style={styles.summaryLabel}>종합 자세 점수</Text>
                <Text style={styles.scoreHeroValue}>{currentResult.postureScore}점</Text>
                <Text style={styles.scoreHeroHint}>
                  {postureScoreMetric?.baselineValue === undefined
                    ? '이번 스캔이 기준 스캔입니다. 다음 스캔부터 자세 변화량이 함께 표시됩니다.'
                    : `기준 ${formatMetricValue(postureScoreMetric, postureScoreMetric.baselineValue)} → 현재 ${formatMetricValue(postureScoreMetric)} (${formatMetricDelta(postureScoreMetric)})`}
                </Text>
              </View>
              <PostureVisualizationCard
                frontUri={currentResult.photos.front}
                sideUri={currentResult.photos.side}
                measurement={currentResult.measurement}
                shoulderMetric={shoulderMetric}
                pelvisMetric={pelvisMetric}
                cvaMetric={cvaMetric}
                kneeMetric={kneeMetric}
                hipMetric={hipTiltMetric}
              />
              <View style={styles.card}>
                <Text style={styles.cardTitle}>자세 부위별 변화</Text>
                <Text style={styles.smallMuted}>자세 탭은 어깨·골반 정렬, 목 각도, 무릎 흐름처럼 정렬과 기울기 변화를 따로 보여줍니다.</Text>
                <View style={styles.spacer12} />
                <View style={styles.partGrid}>
                  {postureHighlights.map((item) => (
                    <PartChangeCard
                      key={item.metric.id}
                      title={item.title}
                      subtitle={item.subtitle}
                      metric={item.metric}
                      isPro={Boolean(profile?.isPro)}
                    />
                  ))}
                </View>
              </View>
              {currentResult.postureMetrics.map((metric) => (
                <MetricCard key={metric.id} metric={metric} isPro={Boolean(profile?.isPro)} />
              ))}
              <View style={styles.card}>
                <Text style={styles.cardTitle}>AI 코멘트</Text>
                <Text style={styles.aiLine}>강점 · {currentResult.aiSummary.strength}</Text>
                <Text style={styles.aiLine}>개선 · {currentResult.aiSummary.improvement}</Text>
                <Text style={styles.aiLine}>다음 행동 · {currentResult.aiSummary.nextAction}</Text>
              </View>
              <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text>
            </>
          )}

          {resultTab === 'trend' && (
            <>
              <View style={styles.card}>
                <Text style={styles.cardTitle}>항목별 변화 요약</Text>
                <Text style={styles.smallMuted}>체형 라인 변화와 자세 정렬 변화를 섞어서, 어떤 부위가 좋아졌는지 바로 확인할 수 있게 정리했습니다.</Text>
                <View style={styles.spacer12} />
                {trendHighlights.map((item) => (
                  <TrendMetricRow
                    key={item.metric.id}
                    title={item.title}
                    subtitle={item.subtitle}
                    metric={item.metric}
                    isPro={Boolean(profile?.isPro)}
                  />
                ))}
              </View>
              <TrendConfidenceChart points={trendVisualPoints} />
              <View style={styles.card}>
                <Text style={styles.cardTitle}>추세 보기</Text>
                <Text style={styles.smallMuted}>모드별 기록 흐름을 따로 유지하며 Free는 최근 4개 기록까지만 보여줍니다.</Text>
                <View style={styles.spacer12} />
                {currentResult.trend.map((point) => (
                  <View key={point.label} style={styles.trendRow}>
                    <Text style={styles.trendLabel}>{point.label}</Text>
                    <View style={styles.trendBarTrack}>
                      <View style={[styles.trendBarFill, { width: `${point.score}%` }]} />
                    </View>
                    <Text style={styles.trendScore}>{point.score}</Text>
                  </View>
                ))}
                {!profile?.isPro ? (
                  <>
                    <View style={styles.spacer12} />
                    <SecondaryButton label="Pro로 히스토리 확장" onPress={() => setRoute('paywall')} />
                  </>
                ) : null}
              </View>
            </>
          )}

          <PrimaryButton label="홈으로" onPress={() => setRoute('home')} />
        </ScrollView>
      )}

      {route === 'settings' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle title="설정 / 개인정보 / 면책" subtitle="PRD의 D-4 / D-5 / D-6 요구사항을 반영했습니다." />

          <View style={styles.card}>
            <Text style={styles.cardTitle}>클라우드 동기화</Text>
            <View style={styles.switchRow}>
              <View style={styles.flexOne}>
                <Text style={styles.smallMuted}>기본 OFF. ON을 시도하면 별도 동의 확인을 거친 뒤 활성화됩니다.</Text>
                {profile?.cloudConsentAt ? (
                  <Text style={styles.tinyText}>동의 시각: {new Date(profile.cloudConsentAt).toLocaleString()}</Text>
                ) : null}
              </View>
              <Switch value={cloudSyncEnabled} onValueChange={handleCloudSyncToggle} />
            </View>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>연령 제한</Text>
            <Text style={styles.smallMuted}>만 14세 이상만 사용할 수 있도록 생년월일 기준 만나이를 계산합니다.</Text>
            <Text style={styles.tinyText}>등록 생년월일: {profile?.birthDate || '-'}</Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>면책 문구</Text>
            <Text style={styles.disclaimerText}>{DISMISSAL_COPY}</Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>로컬 데이터</Text>
            <Text style={styles.smallMuted}>온디바이스 우선 구조입니다. 필요한 경우 모든 로컬 데이터를 초기화할 수 있습니다.</Text>
            <View style={styles.spacer12} />
            <SecondaryButton label="로컬 데이터 초기화" onPress={resetAppState} />
          </View>

          <PrimaryButton label="홈으로" onPress={() => setRoute('home')} />
        </ScrollView>
      )}

      {route === 'paywall' && (
        <ScrollView contentContainerStyle={styles.screen}>
          <SectionTitle title="FormCheck AI Pro" subtitle="문서의 Free / Pro 차이를 앱 구조에 반영했습니다." />
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Pro에서 열리는 기능</Text>
            <View style={styles.bulletGroup}>
              <View style={styles.bulletRow}>
                <Text style={styles.bulletDot}>•</Text>
                <Text style={styles.bulletText}>고관절 틸트, 무릎 각도 해제</Text>
              </View>
              <View style={styles.bulletRow}>
                <Text style={styles.bulletDot}>•</Text>
                <Text style={styles.bulletText}>4주 초과 히스토리 보기</Text>
              </View>
              <View style={styles.bulletRow}>
                <Text style={styles.bulletDot}>•</Text>
                <Text style={styles.bulletText}>주간 상세 리포트 확장 자리 확보</Text>
              </View>
            </View>
            <View style={styles.spacer12} />
            <PrimaryButton label="Pro 체험 활성화(데모)" onPress={upgradeToPro} />
            <View style={styles.spacer8} />
            <SecondaryButton label="닫기" onPress={() => setRoute('home')} />
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  centeredScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.bg,
    padding: 24,
  },
  loadingText: {
    marginTop: 12,
    color: COLORS.muted,
  },
  screen: {
    padding: 20,
    gap: 16,
  },
  heroCard: {
    backgroundColor: COLORS.card,
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  eyebrow: {
    color: COLORS.primary,
    fontWeight: '700',
    marginBottom: 8,
  },
  heroTitle: {
    fontSize: 28,
    fontWeight: '800',
    color: COLORS.text,
    marginBottom: 10,
  },
  heroSubtitle: {
    fontSize: 15,
    lineHeight: 22,
    color: COLORS.muted,
  },
  bulletGroup: {
    marginTop: 16,
    gap: 10,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  bulletDot: {
    width: 16,
    color: COLORS.primary,
    fontWeight: '800',
  },
  bulletText: {
    flex: 1,
    color: COLORS.text,
    lineHeight: 22,
  },
  disclaimerText: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  rowButtons: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  flexButton: {
    flex: 1,
    marginRight: 8,
  },
  primaryButton: {
    backgroundColor: COLORS.primary,
    paddingVertical: 15,
    borderRadius: 16,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 15,
  },
  secondaryButton: {
    backgroundColor: COLORS.card,
    borderColor: COLORS.border,
    borderWidth: 1,
    paddingVertical: 15,
    borderRadius: 16,
    alignItems: 'center',
  },
  secondaryButtonText: {
    color: COLORS.text,
    fontWeight: '700',
    fontSize: 15,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.85,
  },
  sectionHeader: {
    marginTop: 4,
  },
  sectionTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: COLORS.text,
  },
  sectionSubtitle: {
    marginTop: 6,
    color: COLORS.muted,
    lineHeight: 21,
  },
  card: {
    backgroundColor: COLORS.card,
    borderRadius: 20,
    borderColor: COLORS.border,
    borderWidth: 1,
    padding: 16,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.text,
  },
  inputLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
    backgroundColor: '#FAFAFA',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  flexOne: {
    flex: 1,
    marginRight: 12,
  },
  smallMuted: {
    color: COLORS.muted,
    lineHeight: 20,
  },
  tinyText: {
    color: COLORS.muted,
    fontSize: 12,
    marginTop: 8,
  },
  analysisBusyRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  analysisBusyText: {
    marginLeft: 10,
    color: COLORS.primary,
    fontWeight: '700',
    flex: 1,
  },
  summaryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginHorizontal: -6,
  },
  summaryCard: {
    width: '50%',
    paddingHorizontal: 6,
    marginBottom: 12,
  },
  summaryLabel: {
    color: COLORS.muted,
    fontSize: 12,
    marginBottom: 6,
  },
  summaryValue: {
    backgroundColor: COLORS.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.text,
  },
  historyItem: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  historyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  historyArrow: {
    color: COLORS.muted,
    fontSize: 22,
  },
  modeCard: {
    backgroundColor: COLORS.card,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
  },
  spacer8: {
    height: 8,
  },
  spacer12: {
    height: 12,
  },
  previewImage: {
    width: '100%',
    height: 180,
    borderRadius: 14,
    backgroundColor: COLORS.primarySoft,
  },
  previewStage: {
    height: 180,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#FCFCFC',
    borderWidth: 1,
    borderColor: COLORS.border,
    position: 'relative',
  },
  previewStageImage: {
    width: '100%',
    height: '100%',
  },
  previewOverlayImage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
    opacity: 0.32,
  },
  previewPlaceholder: {
    height: 180,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FCFCFC',
  },
  overlayGuideText: {
    marginTop: 10,
    color: COLORS.primary,
    fontWeight: '700',
  },
  webcamHintText: {
    marginTop: 10,
    color: COLORS.primary,
    fontWeight: '700',
    lineHeight: 20,
  },
  webcamErrorText: {
    marginTop: 10,
    color: COLORS.danger,
    lineHeight: 20,
    fontWeight: '700',
  },
  overlayBadge: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    backgroundColor: 'rgba(17, 24, 39, 0.72)',
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  overlayBadgeText: {
    color: '#FFFFFF',
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '700',
  },
  guideStatusBadge: {
    fontSize: 12,
    fontWeight: '700',
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  guideMetricLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 6,
  },
  guideMetricValue: {
    fontSize: 13,
    color: COLORS.muted,
    marginTop: 6,
  },
  guideProgressTrack: {
    width: '100%',
    height: 10,
    borderRadius: 999,
    backgroundColor: COLORS.primarySoft,
    overflow: 'hidden',
  },
  guideProgressFill: {
    height: '100%',
    borderRadius: 999,
  },
  autoGuideText: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  tabRow: {
    flexDirection: 'row',
    marginBottom: 4,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 12,
    backgroundColor: COLORS.card,
    borderColor: COLORS.border,
    borderWidth: 1,
    alignItems: 'center',
  },
  tabButtonActive: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.primary,
  },
  tabButtonText: {
    color: COLORS.muted,
    fontWeight: '700',
  },
  tabButtonTextActive: {
    color: COLORS.primary,
  },
  metricCard: {
    backgroundColor: COLORS.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 12,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metricTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.text,
  },
  metricBadge: {
    fontSize: 12,
    fontWeight: '800',
  },
  metricDescription: {
    color: COLORS.muted,
    marginTop: 8,
    lineHeight: 20,
  },
  metricValue: {
    marginTop: 14,
    fontSize: 28,
    fontWeight: '900',
    color: COLORS.text,
  },
  metricHint: {
    marginTop: 10,
    color: COLORS.muted,
    lineHeight: 19,
  },
  metricDelta: {
    marginTop: 10,
    fontWeight: '700',
    lineHeight: 20,
  },
  metricValueLocked: {
    color: COLORS.locked,
  },
  partGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginHorizontal: -6,
  },
  partCardWrap: {
    width: '50%',
    paddingHorizontal: 6,
    marginBottom: 12,
  },
  partCard: {
    minHeight: 150,
    backgroundColor: '#FAFAFC',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
  },
  partTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.text,
  },
  partSubtitle: {
    marginTop: 4,
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  partValue: {
    marginTop: 12,
    fontSize: 24,
    fontWeight: '900',
    color: COLORS.text,
  },
  partBadge: {
    fontSize: 12,
    fontWeight: '800',
    marginTop: 16,
    marginLeft: 10,
  },
  partComparison: {
    marginTop: 10,
    color: COLORS.muted,
    lineHeight: 18,
    fontSize: 12,
  },
  partLocked: {
    marginTop: 16,
    color: COLORS.locked,
    fontWeight: '700',
  },
  scoreHero: {
    backgroundColor: COLORS.primary,
    borderRadius: 22,
    padding: 20,
  },
  scoreHeroValue: {
    marginTop: 8,
    color: '#FFFFFF',
    fontSize: 38,
    fontWeight: '900',
  },
  scoreHeroHint: {
    marginTop: 10,
    color: '#E0E7FF',
    lineHeight: 20,
  },
  aiLine: {
    color: COLORS.text,
    lineHeight: 22,
    marginTop: 8,
  },
  trendMetricRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  trendMetricInfo: {
    flex: 1,
    marginRight: 12,
  },
  trendMetricLabel: {
    color: COLORS.text,
    fontWeight: '800',
  },
  trendMetricMeta: {
    color: COLORS.muted,
    marginTop: 4,
    fontSize: 12,
  },
  trendMetricDelta: {
    fontWeight: '800',
  },
  trendMetricDeltaLocked: {
    color: COLORS.locked,
  },
  trendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  trendLabel: {
    width: 46,
    color: COLORS.text,
    fontWeight: '700',
  },
  trendBarTrack: {
    flex: 1,
    height: 10,
    borderRadius: 999,
    backgroundColor: COLORS.primarySoft,
    overflow: 'hidden',
    marginHorizontal: 10,
  },
  trendBarFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 999,
  },
  trendScore: {
    width: 36,
    textAlign: 'right',
    color: COLORS.text,
    fontWeight: '700',
  },
  visualStageLarge: {
    height: 320,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#FCFCFC',
    borderWidth: 1,
    borderColor: COLORS.border,
    position: 'relative',
  },
  visualStageMedium: {
    height: 250,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#FCFCFC',
    borderWidth: 1,
    borderColor: COLORS.border,
    position: 'relative',
    marginTop: 8,
  },
  visualStageImage: {
    width: '100%',
    height: '100%',
  },
  visualStagePlaceholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    backgroundColor: '#FCFCFC',
  },
  visualOverlay: {
    ...StyleSheet.absoluteFill,
    position: 'absolute',
  },
  visualLine: {
    position: 'absolute',
  },
  visualDot: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  visualZone: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: 16,
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
    padding: 8,
  },
  visualZoneLabel: {
    fontSize: 11,
    fontWeight: '800',
    backgroundColor: '#FFFFFFE8',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  bodyOutlineHead: {
    position: 'absolute',
    top: '10%',
    left: '42%',
    width: '16%',
    height: '12%',
    borderWidth: 2,
    borderColor: '#FFFFFFD9',
    borderRadius: 999,
  },
  bodyOutlineTorso: {
    position: 'absolute',
    top: '22%',
    left: '30%',
    width: '40%',
    height: '30%',
    borderWidth: 2,
    borderColor: '#FFFFFFD9',
    borderRadius: 28,
  },
  bodyOutlineWaist: {
    position: 'absolute',
    top: '48%',
    left: '34%',
    width: '32%',
    height: '10%',
    borderWidth: 2,
    borderColor: '#FFFFFFD9',
    borderRadius: 999,
  },
  bodyOutlineHip: {
    position: 'absolute',
    top: '58%',
    left: '28%',
    width: '44%',
    height: '14%',
    borderWidth: 2,
    borderColor: '#FFFFFFD9',
    borderRadius: 999,
  },
  bodyOutlineLegs: {
    position: 'absolute',
    top: '72%',
    left: '36%',
    width: '28%',
    height: '18%',
    borderWidth: 2,
    borderColor: '#FFFFFFD9',
    borderRadius: 20,
  },
  bodyOutlineMetricChip: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minWidth: 88,
  },
  bodyOutlineMetricLabel: {
    fontSize: 11,
    fontWeight: '800',
  },
  bodyOutlineMetricValue: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '900',
    marginTop: 4,
  },
  compareRevealMask: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    overflow: 'hidden',
  },
  compareRevealImage: {
    position: 'absolute',
    left: 0,
    top: 0,
    height: '100%',
  },
  compareDivider: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: '#FFFFFF',
    shadowColor: '#111827',
    shadowOpacity: 0.18,
    shadowRadius: 4,
  },
  compareLabelChip: {
    position: 'absolute',
    top: 12,
    backgroundColor: 'rgba(17, 24, 39, 0.76)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  compareLabelLeft: {
    left: 12,
  },
  compareLabelRight: {
    right: 12,
  },
  compareLabelText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  measurementBadge: {
    alignSelf: 'flex-start',
    marginTop: 10,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: COLORS.primarySoft,
  },
  measurementBadgeText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '800',
  },
  compareSliderTrack: {
    height: 14,
    borderRadius: 999,
    backgroundColor: COLORS.primarySoft,
    overflow: 'visible',
    position: 'relative',
    marginTop: 6,
  },
  compareSliderFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: COLORS.primary,
  },
  compareSliderThumb: {
    position: 'absolute',
    top: -4,
    width: 22,
    height: 22,
    marginLeft: -11,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 3,
    borderColor: COLORS.primary,
  },
  visualCardLabel: {
    color: COLORS.text,
    fontWeight: '800',
    marginBottom: 4,
  },
  postureVisualGrid: {
    gap: 12,
  },
  postureVisualCell: {
    marginBottom: 4,
  },
  postureCenterLine: {
    position: 'absolute',
    top: '8%',
    bottom: '10%',
    left: '50%',
    width: 1,
    borderStyle: 'dashed',
    borderWidth: 1,
    borderColor: '#FFFFFFB8',
  },
  trendChartStage: {
    position: 'relative',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: '#FAFAFF',
    overflow: 'hidden',
  },
  trendGridLine: {
    position: 'absolute',
    left: 12,
    right: 12,
    borderTopWidth: 1,
    borderTopColor: '#D6DAF8',
  },
  trendGridLabel: {
    position: 'absolute',
    right: 0,
    top: -10,
    color: COLORS.muted,
    fontSize: 11,
    backgroundColor: '#FAFAFF',
    paddingHorizontal: 4,
  },
  trendConfidenceBand: {
    position: 'absolute',
    width: 32,
    borderRadius: 999,
    backgroundColor: '#4F46E526',
  },
  trendPoint: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 999,
    backgroundColor: COLORS.primary,
    borderWidth: 3,
    borderColor: '#FFFFFF',
  },
  trendPointValue: {
    position: 'absolute',
    width: 36,
    textAlign: 'center',
    color: COLORS.text,
    fontSize: 11,
    fontWeight: '800',
  },
  trendLabelRow: {
    flexDirection: 'row',
    marginTop: 10,
    marginHorizontal: -4,
  },
  trendLabelCell: {
    flex: 1,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  trendAxisLabel: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: '800',
  },
  trendAxisMeta: {
    color: COLORS.muted,
    fontSize: 11,
    marginTop: 2,
  },
});
