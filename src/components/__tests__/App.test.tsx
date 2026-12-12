import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../App';

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
    cb(new Blob(['png'], { type: 'image/png' }));
  });
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: () => 'blob:mock-evobot-png',
    });
  } else {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-evobot-png');
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: () => {},
    });
  } else {
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  }
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('EvoBot Studio UI', () => {
  it('renders evobot-app, sim-canvas, brain-canvas, and initializes Generation 1 immediately', async () => {
    render(<App />);

    expect(screen.getByTestId('evobot-app')).toBeInTheDocument();
    expect(screen.getByTestId('sim-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('brain-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('best-distance-stat')).toBeInTheDocument();
    expect(screen.getByTestId('best-fitness-stat')).toBeInTheDocument();
    expect(screen.getByTestId('btn-export-brain')).toBeInTheDocument();
    expect(screen.getByTestId('btn-import-brain')).toBeInTheDocument();

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(30);
      },
      { timeout: 8000 },
    );

    const bootDist = Number.parseFloat(
      (screen.getByTestId('best-distance-stat').textContent ?? '').replace(/[^0-9.-]/g, ''),
    );
    expect(bootDist).toBeGreaterThanOrEqual(7);
    expect(screen.getByTestId('milestone-pill-1')).toBeInTheDocument();
  });

  it('switches tasks cleanly to Cargo Carrier and Quadruped with updated task metadata', async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(1);
      },
      { timeout: 8000 },
    );

    const carrierTab = screen.getByTestId('task-tab-carrier');
    fireEvent.click(carrierTab);

    await waitFor(
      () => {
        expect(carrierTab).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText(/balancing & hauling an independent rigid crate/i)).toBeInTheDocument();
        expect(screen.getByText(/28→12→8→8/)).toBeInTheDocument();
      },
      { timeout: 8000 },
    );

    const quadrupedTab = screen.getByTestId('task-tab-quadruped');
    fireEvent.click(quadrupedTab);

    await waitFor(
      () => {
        expect(quadrupedTab).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText(/4-leg agile robot mastering hills/i)).toBeInTheDocument();
        expect(screen.getByText(/24→12→8→8/)).toBeInTheDocument();
      },
      { timeout: 8000 },
    );
  }, 15000);

  it('advances generations and creates milestones when clicking +10 Gens Turbo', async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(1);
      },
      { timeout: 8000 },
    );

    const initialGen = Number(screen.getByTestId('gen-counter').textContent);
    fireEvent.click(screen.getByTestId('btn-turbo-burst'));

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(
          initialGen + 10,
        );
      },
      { timeout: 20000 },
    );

    expect(screen.getByTestId('milestone-pill-1')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-pill-50')).toBeInTheDocument();
  }, 25000);

  it('handles Poke Bot, 9:16 Reels framing, Compare Mode, Montage Mode, and selectors without errors', async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(1);
      },
      { timeout: 8000 },
    );

    // Poke Bot button
    fireEvent.click(screen.getByTestId('btn-poke'));
    expect(screen.getByTestId('sim-canvas')).toBeInTheDocument();

    // Aspect ratio 9:16 Reels toggle
    const reelsBtn = screen.getByTestId('aspect-btn-reels-9-16');
    fireEvent.click(reelsBtn);
    expect(reelsBtn).toHaveAttribute('aria-pressed', 'true');

    // Creator Studio drawer toggle
    const creatorToggle = screen.getByTestId('btn-creator-studio');
    fireEvent.click(creatorToggle);
    expect(creatorToggle).toHaveAttribute('aria-expanded', 'true');

    // Selectors
    const terrainSelect = screen.getByTestId('terrain-select') as HTMLSelectElement;
    fireEvent.change(terrainSelect, { target: { value: 'hills' } });
    await waitFor(() => expect(terrainSelect.value).toBe('hills'));

    const algorithmSelect = screen.getByTestId('algorithm-select') as HTMLSelectElement;
    fireEvent.change(algorithmSelect, { target: { value: 'hybrid-adaptive' } });
    await waitFor(() => expect(algorithmSelect.value).toBe('hybrid-adaptive'));

    const gravitySelect = screen.getByTestId('gravity-select') as HTMLSelectElement;
    fireEvent.change(gravitySelect, { target: { value: 'moon' } });
    await waitFor(() => expect(gravitySelect.value).toBe('moon'));

    const speedSelect = screen.getByTestId('speed-select') as HTMLSelectElement;
    fireEvent.change(speedSelect, { target: { value: '2' } });
    expect(speedSelect.value).toBe('2');

    // Compare Mode toggle on -> Montage Mode -> back to Live
    const compareBtn = screen.getByTestId('btn-compare-mode');
    fireEvent.click(compareBtn);
    expect(compareBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('compare-view')).toBeInTheDocument();

    const montageBtn = screen.getByTestId('btn-montage-mode');
    fireEvent.click(montageBtn);
    expect(montageBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('montage-view')).toBeInTheDocument();

    fireEvent.click(montageBtn);
    expect(montageBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('sim-canvas')).toBeInTheDocument();
  }, 15000);

  it('switches to Pogo Hopper (11→12→8→2), loads Trained Champion preset, toggles SFX, and exports PNG cleanly', async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(1);
      },
      { timeout: 8000 },
    );

    // Switch to 4th task tab: Pogo Hopper
    const hopperTab = screen.getByTestId('task-tab-hopper');
    fireEvent.click(hopperTab);

    await waitFor(
      () => {
        expect(hopperTab).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText(/1-leg spring-footed parkour jumper/i)).toBeInTheDocument();
        expect(screen.getByText(/11→12→8→2/)).toBeInTheDocument();
      },
      { timeout: 8000 },
    );

    // 1-tap Trained Champion preset loader
    fireEvent.click(screen.getByTestId('btn-load-preset'));

    await waitFor(
      () => {
        const gen = Number(screen.getByTestId('gen-counter').textContent);
        const distText = screen.getByTestId('best-distance-stat').textContent ?? '';
        const dist = Number.parseFloat(distText.replace(/[^0-9.-]/g, ''));
        expect(gen).toBeGreaterThanOrEqual(30);
        expect(dist).toBeGreaterThanOrEqual(7);
      },
      { timeout: 8000 },
    );

    // Optional synthesized SFX header toggle (muted by default)
    const soundBtn = screen.getByTestId('btn-sound-toggle');
    expect(soundBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(soundBtn);
    expect(soundBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(soundBtn);
    expect(soundBtn).toHaveAttribute('aria-pressed', 'false');

    // PNG Thumbnail export button handles click cleanly
    const pngBtn = screen.getByTestId('btn-snapshot-png');
    expect(pngBtn).toBeInTheDocument();
    fireEvent.click(pngBtn);
    await waitFor(() => {
      expect(screen.getByText(/Saved PNG thumbnail/i)).toBeInTheDocument();
    });
    expect(screen.getByTestId('sim-canvas')).toBeInTheDocument();
  }, 15000);

  it('supports Evolution Story mode, 3-Algorithm Race mode, Ghost pills, Slingshot drag, and v2.0 terrain/gravity/speed controls', async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(Number(screen.getByTestId('gen-counter').textContent)).toBeGreaterThanOrEqual(30);
      },
      { timeout: 8000 },
    );

    // Ghost count pill selector defaults to 3 and switches cleanly between Off / 3 / 8
    expect(screen.getByTestId('ghost-count-3')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('ghost-count-0'));
    expect(screen.getByTestId('ghost-count-0')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('ghost-count-8'));
    expect(screen.getByTestId('ghost-count-8')).toHaveAttribute('aria-pressed', 'true');

    // Drag-to-slingshot on sim-canvas executes cleanly without errors
    const simCanvas = screen.getByTestId('sim-canvas');
    fireEvent.pointerDown(simCanvas, { pointerId: 1, clientX: 120, clientY: 160 });
    fireEvent.pointerMove(simCanvas, { pointerId: 1, clientX: 210, clientY: 110 });
    fireEvent.pointerUp(simCanvas, { pointerId: 1, clientX: 210, clientY: 110 });
    expect(simCanvas).toBeInTheDocument();

    // New terrains (ramps, gaps), 0.25x Ultra Slow-Mo, and quick Gravity preset pills
    const terrainSelect = screen.getByTestId('terrain-select') as HTMLSelectElement;
    fireEvent.change(terrainSelect, { target: { value: 'ramps' } });
    await waitFor(() => expect(terrainSelect.value).toBe('ramps'));
    fireEvent.change(terrainSelect, { target: { value: 'gaps' } });
    await waitFor(() => expect(terrainSelect.value).toBe('gaps'));

    const speedSelect = screen.getByTestId('speed-select') as HTMLSelectElement;
    fireEvent.change(speedSelect, { target: { value: '0.25' } });
    expect(speedSelect.value).toBe('0.25');

    fireEvent.click(screen.getByTestId('gravity-pill-mars'));
    await waitFor(() => {
      expect(screen.getByTestId('gravity-pill-mars')).toHaveAttribute('aria-pressed', 'true');
    });
    fireEvent.click(screen.getByTestId('gravity-pill-earth'));
    await waitFor(() => {
      expect(screen.getByTestId('gravity-pill-earth')).toHaveAttribute('aria-pressed', 'true');
    });

    // 1-Click Evolution Story mode
    const storyBtn = screen.getByTestId('btn-evolution-story');
    fireEvent.click(storyBtn);
    expect(storyBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(storyBtn);
    expect(storyBtn).toHaveAttribute('aria-pressed', 'false');

    // 3-Algorithm Live Comparison Race mode
    const raceBtn = screen.getByTestId('mode-algo-race');
    fireEvent.click(raceBtn);
    expect(raceBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('algo-race-view')).toBeInTheDocument();
    expect(screen.getByTestId('algo-race-canvas')).toBeInTheDocument();
    const leaderboard = screen.getByTestId('algo-race-leaderboard');
    expect(leaderboard).toBeInTheDocument();
    expect(within(leaderboard).getByText('OpenAI ES')).toBeInTheDocument();
    expect(within(leaderboard).getByText('Elitist GA')).toBeInTheDocument();
    expect(within(leaderboard).getByText('Hybrid ES+GA')).toBeInTheDocument();

    fireEvent.click(raceBtn);
    expect(raceBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('sim-canvas')).toBeInTheDocument();
  }, 15000);
});
