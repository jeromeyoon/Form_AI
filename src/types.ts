export type AppRoute =
  | 'onboarding'
  | 'setup'
  | 'blocked'
  | 'home'
  | 'mode'
  | 'guide'
  | 'capture'
  | 'result'
  | 'settings'
  | 'paywall';

export type ScanMode = 'mirror' | 'tripod';
export type ResultTab = 'body' | 'posture' | 'trend';
export type MetricStatus = 'good' | 'watch' | 'improve' | 'locked';
export type MetricCategory = 'body' | 'posture';

export interface OnboardingSlide {
  title: string;
  subtitle: string;
  bullets: string[];
}

export interface UserProfile {
  nickname: string;
  birthDate: string;
  birthYear?: string;
  isAgeEligible: boolean;
  cloudSyncEnabled: boolean;
  cloudConsentAt?: string;
  isPro: boolean;
  baselineScanIds?: Partial<Record<ScanMode, string>>;
  baselineScanId?: string;
}

export interface ScanMetric {
  id: string;
  title: string;
  category: MetricCategory;
  description: string;
  value: number;
  unit: string;
  status: MetricStatus;
  baselineValue?: number;
  trendDelta?: number;
  lockedForFree?: boolean;
}

export interface TrendPoint {
  label: string;
  score: number;
}

export interface AiSummary {
  strength: string;
  improvement: string;
  nextAction: string;
}

export interface PoseOverlayKeypoint {
  name: string;
  x: number;
  y: number;
  score: number;
}

export interface PoseOverlayData {
  width: number;
  height: number;
  keypoints: PoseOverlayKeypoint[];
}

export interface PoseMeasurementSnapshot {
  source: 'poc_web';
  label: string;
  distanceScale: number;
  angles: {
    shoulderAngle: number;
    pelvicAngle: number;
    cvaAngle: number;
    hipTiltAngle: number;
    kneeAngle: number;
  };
  front?: PoseOverlayData;
  side?: PoseOverlayData;
}

export interface ScanRecord {
  id: string;
  createdAt: string;
  label: string;
  mode: ScanMode;
  isBaseline: boolean;
  matchScore: number;
  pcsScore: number;
  postureScore: number;
  bodyMetrics: ScanMetric[];
  postureMetrics: ScanMetric[];
  trend: TrendPoint[];
  aiSummary: AiSummary;
  measurement?: PoseMeasurementSnapshot;
  photos: {
    front?: string;
    side?: string;
  };
}

export interface ScanSession {
  isBaseline: boolean;
  mode?: ScanMode;
  frontUri?: string;
  sideUri?: string;
}
