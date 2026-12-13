import { useCallback, useEffect, useMemo, useState } from 'react';
import { buildStoryStages } from './app/storyStages';
import { AlgoRaceView } from './components/AlgoRaceView';
import { AppHeader } from './components/AppHeader';
import { ArenaToolbar, type ViewportMode } from './components/ArenaToolbar';
import { BrainCanvas } from './components/BrainCanvas';
import { CompareView } from './components/CompareView';
import { ControlPanel } from './components/ControlPanel';
import { CreatorBar } from './components/CreatorBar';
import { SimCanvas } from './components/SimCanvas';
import { TelemetryChart } from './components/TelemetryChart';
import { useLiveArena } from './hooks/useLiveArena';
import { useToast } from './hooks/useToast';
import { useTrainerSession } from './hooks/useTrainerSession';
import { TRAINED_PRESETS, exportBrainJson } from './ml';
import { TASK_METADATA, type CreatorStudioConfig, type Genome } from './types/sim';

const DEFAULT_CREATOR_CONFIG: CreatorStudioConfig = {
  aspect: 'studio',
  showGhosts: true,
  ghostCount: 3,
  showBrain: true,
  showForces: true,
  showTrajectory: true,
  showHud: true,
  watermark: '@xayn0',
  cameraMode: 'champion',
};

/**
 * Top-level layout. Training state lives in {@link useTrainerSession} (Web Worker), the animated
 * arena in {@link useLiveArena} (main thread); this component holds view state and wires them up.
 */
export function App() {
  const { toast, notify } = useToast();
  const [isPaused, setIsPaused] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('live');
  const [milestonePreviewGen, setMilestonePreviewGen] = useState<number | null>(null);
  const [storyModeActive, setStoryModeActive] = useState(false);
  const [storyStageIdx, setStoryStageIdx] = useState(0);
  const [creatorConfig, setCreatorConfig] = useState<CreatorStudioConfig>(DEFAULT_CREATOR_CONFIG);
  const [isRecording, setIsRecording] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  /** Bumped whenever a trained preset or story stage replaces the run, forcing an immediate arena rebuild. */
  const [presetLoadSeq, setPresetLoadSeq] = useState(0);

  const handleTakeover = useCallback((kind: 'replace' | 'burst') => {
    setMilestonePreviewGen(null);
    setStoryModeActive(false);
    if (kind === 'replace') setViewportMode('live');
  }, []);
  const handlePresetLoaded = useCallback(() => setPresetLoadSeq((n) => n + 1), []);

  const {
    config,
    snapshot,
    isTrainingLive,
    setIsTrainingLive,
    burstProgress,
    sfxRef,
    selectTask,
    resetTraining,
    updateConfig,
    updateRewardWeights,
    turboBurst,
    loadPreset,
    importBrainFile,
  } = useTrainerSession({ notify, onTakeover: handleTakeover, onPresetLoaded: handlePresetLoaded });

  const storyStages = useMemo(() => buildStoryStages(config.task), [config.task]);
  const activeStoryStage = storyModeActive ? storyStages[Math.min(storyStageIdx, storyStages.length - 1)] : null;
  const effectiveGhostCount = creatorConfig.showGhosts ? (creatorConfig.ghostCount ?? 3) : 0;

  // Champion on screen: Evolution Story stage > inspected milestone > live generation champion.
  const displayedChampion: Genome | null = useMemo(() => {
    if (activeStoryStage) return activeStoryStage.genome;
    if (!snapshot) return null;
    if (milestonePreviewGen !== null) {
      const found = snapshot.milestones.find((m) => m.generation === milestonePreviewGen);
      if (found) return found.genome;
    }
    return snapshot.champion;
  }, [activeStoryStage, snapshot, milestonePreviewGen]);

  const displayedGeneration = useMemo(() => {
    if (activeStoryStage) return activeStoryStage.generation;
    if (milestonePreviewGen !== null) return milestonePreviewGen;
    return snapshot?.generation ?? 0;
  }, [activeStoryStage, snapshot, milestonePreviewGen]);

  const bestDistance = useMemo(() => {
    if (!snapshot) return 0;
    const latest = snapshot.latestStats?.bestDistance ?? snapshot.champion.distance;
    const peakHistory = snapshot.history.reduce((max, h) => Math.max(max, h.bestDistance), 0);
    return Math.max(latest, peakHistory, snapshot.champion.distance);
  }, [snapshot]);

  const bestFitness = useMemo(() => {
    if (!snapshot) return 0;
    return snapshot.latestStats?.bestFitness ?? snapshot.champion.fitness;
  }, [snapshot]);

  const { simCanvasRef, brainCanvasRef, poke } = useLiveArena({
    snapshot,
    config,
    displayedChampion,
    displayedGeneration,
    bestDistance,
    bestFitness,
    creatorConfig,
    effectiveGhostCount,
    isRecording,
    isPaused,
    isTrainingLive,
    playbackSpeed,
    isLiveViewport: viewportMode === 'live',
    milestonePreviewGen,
    storyModeActive,
    storyStageIdx,
    storyStages,
    activeStoryStage,
    setStoryStageIdx,
    presetLoadSeq,
    sfxRef,
  });

  // Non-live views stop background evolution and the story replay.
  useEffect(() => {
    if (viewportMode !== 'live') {
      setIsTrainingLive(false);
      setStoryModeActive(false);
    }
  }, [viewportMode, setIsTrainingLive]);

  const handleToggleEvolutionStory = () => {
    if (storyModeActive) {
      setStoryModeActive(false);
      notify('Exited Evolution Story reel');
      return;
    }
    setIsTrainingLive(false);
    setMilestonePreviewGen(null);
    setViewportMode('live');
    setIsPaused(false);
    setStoryStageIdx(0);
    setStoryModeActive(true);
    setPresetLoadSeq((n) => n + 1);
    notify(`Evolution Story · ${TASK_METADATA[config.task].name} (Fall → Learn → Sprint)`);
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      sfxRef.current?.setEnabled(next);
      return next;
    });
  };

  const handleExportBrain = () => {
    if (!snapshot || !displayedChampion) {
      notify('No trained brain available to export yet.');
      return;
    }
    const json = exportBrainJson(displayedChampion, snapshot.config);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `evobot-${snapshot.config.task}-gen${displayedGeneration}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    notify(`Exported ${TASK_METADATA[snapshot.config.task].name} Gen ${displayedGeneration} brain`);
  };

  return (
    <div data-testid="evobot-app" className="evo-bg-grid min-h-screen w-full text-slate-100 flex flex-col overflow-x-hidden">
      <AppHeader
        task={config.task}
        generation={snapshot ? snapshot.generation : 0}
        bestDistance={bestDistance}
        bestFitness={bestFitness}
        soundEnabled={soundEnabled}
        onSelectTask={selectTask}
        onToggleSound={handleToggleSound}
      />

      {/* Main Responsive Workspace */}
      <main className="mx-auto w-full max-w-[1600px] flex-1 p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-start">
        {/* Left/Primary Stage Column */}
        <div className="lg:col-span-8 flex flex-col gap-3 min-w-0">
          <ArenaToolbar
            isPaused={isPaused}
            isTrainingLive={isTrainingLive}
            burstProgress={burstProgress}
            storyModeActive={storyModeActive}
            viewportMode={viewportMode}
            isRecording={isRecording}
            presetLabel={TRAINED_PRESETS[config.task].label}
            onTogglePause={() => setIsPaused((p) => !p)}
            onToggleTrainLive={() => {
              setStoryModeActive(false);
              setIsTrainingLive((live) => !live);
            }}
            onTurboBurst={() => void turboBurst()}
            onLoadPreset={() => void loadPreset()}
            onToggleStory={handleToggleEvolutionStory}
            onPoke={() => poke(-150, 55)}
            onToggleViewport={(mode) => setViewportMode((m) => (m === mode ? 'live' : mode))}
            onResetTraining={resetTraining}
          />

          {/* Primary Physics Viewport OR Algo Race / Compare / Montage Mode */}
          {viewportMode === 'live' || !snapshot || !displayedChampion ? (
            <SimCanvas
              ref={simCanvasRef}
              creatorConfig={creatorConfig}
              isRecording={isRecording}
              isPaused={isPaused}
              isTrainingLive={isTrainingLive}
              burstProgress={burstProgress}
              milestonePreviewGen={milestonePreviewGen}
              isStoryMode={storyModeActive}
              onExitMilestonePreview={() => setMilestonePreviewGen(null)}
              onExitStoryMode={() => setStoryModeActive(false)}
              onCanvasPoke={poke}
            />
          ) : viewportMode === 'algo-race' ? (
            <AlgoRaceView
              config={snapshot.config}
              playbackSpeed={playbackSpeed}
              creatorConfig={creatorConfig}
              onClose={() => setViewportMode('live')}
            />
          ) : (
            <CompareView
              mode={viewportMode}
              config={snapshot.config}
              curriculumLevel={snapshot.curriculumLevel}
              milestones={snapshot.milestones}
              champion={displayedChampion}
              generation={displayedGeneration}
              creatorConfig={creatorConfig}
              onClose={() => setViewportMode('live')}
            />
          )}

          {/* Creator Studio Framing & 60fps Video Recorder */}
          <CreatorBar
            creatorConfig={creatorConfig}
            onChange={(patch) => setCreatorConfig((prev) => ({ ...prev, ...patch }))}
            getCanvas={() => simCanvasRef.current?.getCanvas() ?? null}
            task={config.task}
            generation={displayedGeneration}
            isRecording={isRecording}
            onRecordingChange={setIsRecording}
            onNotify={notify}
            isLiveViewport={viewportMode === 'live'}
          />

          {/* Live Evolution Telemetry Chart + Clickable Milestones */}
          <TelemetryChart
            history={snapshot?.history ?? []}
            milestones={snapshot?.milestones ?? []}
            activeMilestoneGen={milestonePreviewGen}
            onSelectMilestone={(gen) => {
              setStoryModeActive(false);
              setMilestonePreviewGen(gen);
              if (gen !== null) {
                setViewportMode('live');
                notify(`Previewing Gen ${gen} milestone champion`);
              }
            }}
          />
        </div>

        {/* Right Sidebar: Live Neural Network Brain + Lab Control Panel */}
        <aside className="lg:col-span-4 flex flex-col gap-3 min-w-0">
          <BrainCanvas
            ref={brainCanvasRef}
            task={config.task}
            champion={displayedChampion}
            generation={displayedGeneration}
          />

          <ControlPanel
            config={config}
            playbackSpeed={playbackSpeed}
            onUpdateConfig={(patch) => void updateConfig(patch)}
            onUpdateRewardWeights={updateRewardWeights}
            onChangeSpeed={setPlaybackSpeed}
            onExportBrain={handleExportBrain}
            onImportBrainFile={(file) => void importBrainFile(file)}
            isBusy={burstProgress !== null}
          />
        </aside>
      </main>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl bg-slate-900/95 border border-cyan-400/45 px-3.5 py-2.5 text-xs font-medium text-cyan-100 shadow-[0_8px_30px_rgba(0,0,0,0.55)] backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
