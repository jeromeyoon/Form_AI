import type { PoseOverlayData, PoseOverlayKeypoint } from './types';

export interface PoseMeasurementAngles {
  shoulderAngle: number;
  pelvicAngle: number;
  cvaAngle: number;
  hipTiltAngle: number;
  kneeAngle: number;
}

export interface PoseMeasurementScores {
  upperBody: number;
  armLine: number;
  waistAb: number;
  hipGlute: number;
  lowerBody: number;
  shoulder: number;
  pelvis: number;
  cva: number;
  hipTilt: number;
  knee: number;
  posture: number;
}

export interface PoseMeasurementResult {
  source: 'poc_web';
  label: string;
  poseMatchScore: number;
  pcsScore: number;
  distanceScale: number;
  front?: PoseOverlayData;
  side?: PoseOverlayData;
  angles: PoseMeasurementAngles;
  scores: PoseMeasurementScores;
}

interface MeasurePoseInput {
  frontUri: string;
  sideUri: string;
  baselineFrontUri?: string;
  baselineSideUri?: string;
}

interface RawKeypoint {
  x: number;
  y: number;
  score?: number | null;
  name?: string;
}

interface PoseEstimate {
  width: number;
  height: number;
  keypoints: PoseOverlayKeypoint[];
}

type TfRuntime = {
  ready(): Promise<void>;
  getBackend(): string;
  setBackend(name: string): Promise<boolean>;
};

type PoseDetector = {
  estimatePoses(
    image: HTMLImageElement,
    estimationConfig?: Record<string, unknown>,
  ): Promise<Array<{ keypoints: RawKeypoint[] }>>;
};

type PoseDetectionRuntime = {
  SupportedModels: { MoveNet: unknown };
  movenet: { modelType: { SINGLEPOSE_LIGHTNING: string } };
  createDetector(model: unknown, config: Record<string, unknown>): Promise<PoseDetector>;
};

let runtimePromise: Promise<{ tf: TfRuntime; poseDetection: PoseDetectionRuntime }> | null = null;
let detectorPromise: Promise<PoseDetector> | null = null;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function average(values: number[]) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function getKeypoint(points: PoseOverlayKeypoint[], name: string) {
  return points.find((point) => point.name === name);
}

function midpoint(a?: PoseOverlayKeypoint, b?: PoseOverlayKeypoint, name = 'midpoint') {
  if (!a || !b) return undefined;
  return {
    name,
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    score: (a.score + b.score) / 2,
  };
}

function distance(a?: { x: number; y: number }, b?: { x: number; y: number }) {
  if (!a || !b) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function horizontalTiltDegrees(a?: { x: number; y: number }, b?: { x: number; y: number }) {
  if (!a || !b) return 0;
  const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const normalized = Math.abs(angle);
  return normalized > 90 ? 180 - normalized : normalized;
}

function verticalDeviationDegrees(a?: { x: number; y: number }, b?: { x: number; y: number }) {
  if (!a || !b) return 0;
  return Math.abs((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI);
}

function jointAngleDegrees(a?: { x: number; y: number }, b?: { x: number; y: number }, c?: { x: number; y: number }) {
  if (!a || !b || !c) return 180;
  const ab = { x: a.x - b.x, y: a.y - b.y };
  const cb = { x: c.x - b.x, y: c.y - b.y };
  const dot = ab.x * cb.x + ab.y * cb.y;
  const mag = Math.hypot(ab.x, ab.y) * Math.hypot(cb.x, cb.y);
  if (!mag) return 180;
  const cosine = clamp(dot / mag, -1, 1);
  return (Math.acos(cosine) * 180) / Math.PI;
}

function chooseVisibleSide(points: PoseOverlayKeypoint[]) {
  const leftNames = ['left_ear', 'left_shoulder', 'left_hip', 'left_knee', 'left_ankle'];
  const rightNames = ['right_ear', 'right_shoulder', 'right_hip', 'right_knee', 'right_ankle'];
  const leftScore = average(leftNames.map((name) => getKeypoint(points, name)?.score ?? 0));
  const rightScore = average(rightNames.map((name) => getKeypoint(points, name)?.score ?? 0));
  return leftScore >= rightScore ? 'left' : 'right';
}

function computePoseHeight(points: PoseOverlayKeypoint[]) {
  const leftAnkle = getKeypoint(points, 'left_ankle');
  const rightAnkle = getKeypoint(points, 'right_ankle');
  const ankles = midpoint(leftAnkle, rightAnkle, 'ankles');
  const leftShoulder = getKeypoint(points, 'left_shoulder');
  const rightShoulder = getKeypoint(points, 'right_shoulder');
  const shoulders = midpoint(leftShoulder, rightShoulder, 'shoulders');
  const leftEar = getKeypoint(points, 'left_ear');
  const rightEar = getKeypoint(points, 'right_ear');
  const ears = midpoint(leftEar, rightEar, 'ears');

  if (!ankles || !shoulders) return 0;

  const c7Y = shoulders.y + (shoulders.y - (ears?.y ?? shoulders.y)) * 0.2;
  return Math.max(0, ankles.y - c7Y);
}

function buildPoseOverlayEstimate(width: number, height: number, keypoints: RawKeypoint[]): PoseEstimate {
  return {
    width,
    height,
    keypoints: keypoints
      .filter((point): point is Required<Pick<RawKeypoint, 'x' | 'y'>> & RawKeypoint => point.name !== undefined)
      .map((point) => ({
        name: point.name ?? 'unknown',
        x: point.x,
        y: point.y,
        score: point.score ?? 0,
      })),
  };
}

function computeVisibilityScore(points: PoseOverlayKeypoint[]) {
  return clamp(Math.round(average(points.map((point) => point.score)) * 100), 0, 100);
}

function computeFramingScore(estimate?: PoseEstimate) {
  if (!estimate) return 72;
  const poseHeight = computePoseHeight(estimate.keypoints);
  if (!poseHeight || !estimate.height) return 72;
  const ratio = poseHeight / estimate.height;
  return clamp(Math.round(100 - Math.abs(ratio - 0.58) * 240), 58, 100);
}

function computePoseMatchScore(current?: PoseEstimate, baseline?: PoseEstimate) {
  if (!current || !baseline) return 100;

  const names = [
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
  ];

  const currentCenter = midpoint(getKeypoint(current.keypoints, 'left_hip'), getKeypoint(current.keypoints, 'right_hip'));
  const baselineCenter = midpoint(getKeypoint(baseline.keypoints, 'left_hip'), getKeypoint(baseline.keypoints, 'right_hip'));
  const currentHeight = computePoseHeight(current.keypoints) || current.height;
  const baselineHeight = computePoseHeight(baseline.keypoints) || baseline.height;

  if (!currentCenter || !baselineCenter || !currentHeight || !baselineHeight) return 84;

  const distances = names.flatMap((name) => {
    const currentPoint = getKeypoint(current.keypoints, name);
    const baselinePoint = getKeypoint(baseline.keypoints, name);
    if (!currentPoint || !baselinePoint) return [];

    const currentNorm = {
      x: (currentPoint.x - currentCenter.x) / currentHeight,
      y: (currentPoint.y - currentCenter.y) / currentHeight,
    };
    const baselineNorm = {
      x: (baselinePoint.x - baselineCenter.x) / baselineHeight,
      y: (baselinePoint.y - baselineCenter.y) / baselineHeight,
    };

    return [Math.hypot(currentNorm.x - baselineNorm.x, currentNorm.y - baselineNorm.y)];
  });

  if (!distances.length) return 84;
  const meanDistance = average(distances);
  return clamp(Math.round(100 - meanDistance * 170), 48, 100);
}

function computeFrontAngles(front?: PoseEstimate) {
  if (!front) {
    return {
      shoulderAngle: 0,
      pelvicAngle: 0,
      shoulderWidth: 0,
      hipWidth: 0,
      torsoOffset: 0,
      armSymmetry: 0,
      lowerSymmetry: 0,
    };
  }

  const leftShoulder = getKeypoint(front.keypoints, 'left_shoulder');
  const rightShoulder = getKeypoint(front.keypoints, 'right_shoulder');
  const leftHip = getKeypoint(front.keypoints, 'left_hip');
  const rightHip = getKeypoint(front.keypoints, 'right_hip');
  const leftElbow = getKeypoint(front.keypoints, 'left_elbow');
  const rightElbow = getKeypoint(front.keypoints, 'right_elbow');
  const leftWrist = getKeypoint(front.keypoints, 'left_wrist');
  const rightWrist = getKeypoint(front.keypoints, 'right_wrist');
  const leftKnee = getKeypoint(front.keypoints, 'left_knee');
  const rightKnee = getKeypoint(front.keypoints, 'right_knee');
  const leftAnkle = getKeypoint(front.keypoints, 'left_ankle');
  const rightAnkle = getKeypoint(front.keypoints, 'right_ankle');

  const shoulders = midpoint(leftShoulder, rightShoulder);
  const hips = midpoint(leftHip, rightHip);
  const shoulderWidth = distance(leftShoulder, rightShoulder);
  const hipWidth = distance(leftHip, rightHip);
  const frontHeight = computePoseHeight(front.keypoints) || front.height;
  const armLeft = distance(leftShoulder, leftElbow) + distance(leftElbow, leftWrist);
  const armRight = distance(rightShoulder, rightElbow) + distance(rightElbow, rightWrist);
  const lowerLeft = distance(leftHip, leftKnee) + distance(leftKnee, leftAnkle);
  const lowerRight = distance(rightHip, rightKnee) + distance(rightKnee, rightAnkle);

  return {
    shoulderAngle: round(horizontalTiltDegrees(leftShoulder, rightShoulder)),
    pelvicAngle: round(horizontalTiltDegrees(leftHip, rightHip)),
    shoulderWidth: shoulderWidth && frontHeight ? shoulderWidth / frontHeight : 0,
    hipWidth: hipWidth && frontHeight ? hipWidth / frontHeight : 0,
    torsoOffset:
      shoulders && hips && shoulderWidth ? Math.abs(shoulders.x - hips.x) / Math.max(shoulderWidth, 1) : 0,
    armSymmetry:
      armLeft && armRight ? Math.abs(armLeft - armRight) / Math.max((armLeft + armRight) / 2, 1) : 0,
    lowerSymmetry:
      lowerLeft && lowerRight ? Math.abs(lowerLeft - lowerRight) / Math.max((lowerLeft + lowerRight) / 2, 1) : 0,
  };
}

function computeSideAngles(side?: PoseEstimate) {
  if (!side) {
    return { cvaAngle: 12, hipTiltAngle: 9, kneeAngle: 175 };
  }

  const visibleSide = chooseVisibleSide(side.keypoints);
  const shoulder = getKeypoint(side.keypoints, `${visibleSide}_shoulder`);
  const hip = getKeypoint(side.keypoints, `${visibleSide}_hip`);
  const knee = getKeypoint(side.keypoints, `${visibleSide}_knee`);
  const ankle = getKeypoint(side.keypoints, `${visibleSide}_ankle`);
  const ear = getKeypoint(side.keypoints, `${visibleSide}_ear`) ?? getKeypoint(side.keypoints, 'nose');
  const c7 = shoulder && ear
    ? {
        x: shoulder.x + (shoulder.x - ear.x) * 0.2,
        y: shoulder.y + (shoulder.y - ear.y) * 0.2,
      }
    : undefined;

  return {
    cvaAngle: round(verticalDeviationDegrees(c7, ear)),
    hipTiltAngle: round(verticalDeviationDegrees(shoulder, hip)),
    kneeAngle: round(jointAngleDegrees(hip, knee, ankle)),
  };
}

function computeBodyScores(
  frontCurrent: ReturnType<typeof computeFrontAngles>,
  frontBaseline: ReturnType<typeof computeFrontAngles> | null,
  sideCurrent: ReturnType<typeof computeSideAngles>,
) {
  const shoulderWidthDelta = frontBaseline ? Math.abs(frontCurrent.shoulderWidth - frontBaseline.shoulderWidth) : 0;
  const hipWidthDelta = frontBaseline ? Math.abs(frontCurrent.hipWidth - frontBaseline.hipWidth) : 0;

  const upperBody = clamp(Math.round(100 - frontCurrent.shoulderAngle * 2.4 - shoulderWidthDelta * 220), 45, 100);
  const armLine = clamp(Math.round(100 - frontCurrent.armSymmetry * 220), 45, 100);
  const waistAb = clamp(Math.round(100 - frontCurrent.torsoOffset * 170 - sideCurrent.hipTiltAngle * 1.4), 45, 100);
  const hipGlute = clamp(Math.round(100 - frontCurrent.pelvicAngle * 2.2 - hipWidthDelta * 220), 45, 100);
  const lowerBody = clamp(
    Math.round(100 - frontCurrent.lowerSymmetry * 180 - Math.abs(180 - sideCurrent.kneeAngle) * 0.8),
    45,
    100,
  );

  return { upperBody, armLine, waistAb, hipGlute, lowerBody };
}

function computePostureScores(
  frontCurrent: ReturnType<typeof computeFrontAngles>,
  sideCurrent: ReturnType<typeof computeSideAngles>,
) {
  const shoulder = clamp(Math.round(100 - frontCurrent.shoulderAngle * 3), 40, 100);
  const pelvis = clamp(Math.round(100 - frontCurrent.pelvicAngle * 3), 40, 100);
  const cva = clamp(Math.round(100 - sideCurrent.cvaAngle * 3.6), 40, 100);
  const hipTilt = clamp(Math.round(100 - sideCurrent.hipTiltAngle * 3.3), 40, 100);
  const knee = clamp(Math.round(100 - Math.abs(180 - sideCurrent.kneeAngle) * 1.8), 40, 100);
  const posture = Math.round((shoulder + pelvis + cva + hipTilt + knee) / 5);
  return { shoulder, pelvis, cva, hipTilt, knee, posture };
}

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[data-formcheck-src="${src}"]`) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`failed to load script: ${src}`)), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.formcheckSrc = src;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = () => reject(new Error(`failed to load script: ${src}`));
    document.head.appendChild(script);
  });
}

async function ensureRuntime() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('runtime unavailable');
  }

  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    const runtimeWindow = window as typeof window & { tf?: TfRuntime; poseDetection?: PoseDetectionRuntime };

    if (!runtimeWindow.tf) {
      await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
    }
    if (!runtimeWindow.poseDetection) {
      await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/pose-detection@2.1.3/dist/pose-detection.min.js');
    }

    if (!runtimeWindow.tf || !runtimeWindow.poseDetection) {
      throw new Error('pose runtime globals missing');
    }

    return {
      tf: runtimeWindow.tf,
      poseDetection: runtimeWindow.poseDetection,
    };
  })();

  return runtimePromise;
}

async function ensureDetector() {
  if (detectorPromise) return detectorPromise;

  detectorPromise = (async () => {
    const { tf, poseDetection } = await ensureRuntime();

    await tf.ready();
    const backendOrder = ['webgl', 'cpu'];
    if (!backendOrder.includes(tf.getBackend())) {
      for (const backendName of backendOrder) {
        try {
          const selected = await tf.setBackend(backendName);
          if (selected) break;
        } catch {
          // Try the next backend.
        }
      }
    }

    return poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, {
      modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
      enableSmoothing: false,
      minPoseScore: 0.2,
    });
  })();

  return detectorPromise;
}

async function loadImageElement(uri: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`failed to load image: ${uri}`));
    image.src = uri;
  });
}

async function estimatePoseFromUri(uri?: string): Promise<PoseEstimate | null> {
  if (!uri || typeof window === 'undefined' || typeof Image === 'undefined') return null;

  const detector = await ensureDetector();
  const image = await loadImageElement(uri);
  const poses = await detector.estimatePoses(image, { maxPoses: 1, flipHorizontal: false });
  const pose = poses[0];
  if (!pose?.keypoints?.length) return null;

  return buildPoseOverlayEstimate(image.naturalWidth || image.width, image.naturalHeight || image.height, pose.keypoints);
}

export async function measurePosePoC(input: MeasurePoseInput): Promise<PoseMeasurementResult | null> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;

  try {
    const [frontCurrent, sideCurrent, frontBaseline, sideBaseline] = await Promise.all([
      estimatePoseFromUri(input.frontUri),
      estimatePoseFromUri(input.sideUri),
      estimatePoseFromUri(input.baselineFrontUri),
      estimatePoseFromUri(input.baselineSideUri),
    ]);

    if (!frontCurrent && !sideCurrent) return null;

    const currentFrontMetrics = computeFrontAngles(frontCurrent ?? undefined);
    const baselineFrontMetrics = frontBaseline ? computeFrontAngles(frontBaseline) : null;
    const currentSideMetrics = computeSideAngles(sideCurrent ?? undefined);
    const bodyScores = computeBodyScores(currentFrontMetrics, baselineFrontMetrics, currentSideMetrics);
    const postureScores = computePostureScores(currentFrontMetrics, currentSideMetrics);

    const currentHeight = frontCurrent ? computePoseHeight(frontCurrent.keypoints) : 0;
    const baselineHeight = frontBaseline ? computePoseHeight(frontBaseline.keypoints) : 0;
    const distanceScale = baselineHeight > 0 && currentHeight > 0 ? round(currentHeight / baselineHeight, 2) : 1;
    const visibilityScore = clamp(
      Math.round(
        average([
          frontCurrent ? computeVisibilityScore(frontCurrent.keypoints) : 72,
          sideCurrent ? computeVisibilityScore(sideCurrent.keypoints) : 72,
        ]),
      ),
      0,
      100,
    );
    const framingScore = clamp(
      Math.round(
        average([computeFramingScore(frontCurrent ?? undefined), computeFramingScore(sideCurrent ?? undefined)]),
      ),
      0,
      100,
    );

    const poseMatchScore = clamp(
      Math.round(
        average([
          computePoseMatchScore(frontCurrent ?? undefined, frontBaseline ?? undefined),
          computePoseMatchScore(sideCurrent ?? undefined, sideBaseline ?? undefined),
        ]),
      ),
      48,
      100,
    );
    const scaleScore = clamp(Math.round(100 - Math.abs(distanceScale - 1) * 220), 40, 100);
    const stabilityScore = clamp(
      Math.round(100 - currentFrontMetrics.shoulderAngle * 1.5 - currentFrontMetrics.pelvicAngle * 1.5),
      40,
      100,
    );
    const pcsScore = clamp(
      Math.round(
        poseMatchScore * 0.35 +
          scaleScore * 0.25 +
          visibilityScore * 0.25 +
          ((framingScore + stabilityScore) / 2) * 0.15,
      ),
      58,
      99,
    );

    return {
      source: 'poc_web',
      label: 'PoC 실측',
      poseMatchScore,
      pcsScore,
      distanceScale,
      front: frontCurrent ?? undefined,
      side: sideCurrent ?? undefined,
      angles: {
        shoulderAngle: currentFrontMetrics.shoulderAngle,
        pelvicAngle: currentFrontMetrics.pelvicAngle,
        cvaAngle: currentSideMetrics.cvaAngle,
        hipTiltAngle: currentSideMetrics.hipTiltAngle,
        kneeAngle: currentSideMetrics.kneeAngle,
      },
      scores: {
        upperBody: bodyScores.upperBody,
        armLine: bodyScores.armLine,
        waistAb: bodyScores.waistAb,
        hipGlute: bodyScores.hipGlute,
        lowerBody: bodyScores.lowerBody,
        shoulder: postureScores.shoulder,
        pelvis: postureScores.pelvis,
        cva: postureScores.cva,
        hipTilt: postureScores.hipTilt,
        knee: postureScores.knee,
        posture: postureScores.posture,
      },
    };
  } catch (error) {
    console.warn('measurePosePoC failed', error);
    return null;
  }
}
